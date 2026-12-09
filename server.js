// Void Messages: a tiny server that broadcasts every message to everyone.
// No dependencies: plain Node http + Server-Sent Events.

const http = require("http");
const fs = require("fs");
const path = require("path");
const { filterMessage } = require("./wordfilter");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");

const MAX_LENGTH = 280;              // max characters per message
const MAX_BODY_BYTES = 4096;         // reject larger request bodies
const RATE_LIMIT_MS = 3000;          // one message per IP every 3 seconds
const GLOBAL_MAX_PER_SEC = 20;       // site-wide cap on messages per second
const HISTORY_SIZE = 20;             // recent messages kept for new visitors
const HISTORY_MAX_AGE_MS = 30 * 60 * 1000; // don't replay messages older than 30 min
const MAX_CLIENTS = 1000;            // total open streams
const MAX_CLIENTS_PER_IP = 20;       // open streams (tabs) per IP
const MAX_BUFFERED_BYTES = 64 * 1024; // drop clients that stop reading
const HEARTBEAT_MS = 25000;          // keep idle connections alive through proxies

// Changes on every restart, so browsers can tell a fresh server's messages
// apart from ones they already showed (message ids restart at 1).
const BOOT = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const clients = new Map();           // SSE response -> ip
const clientsPerIp = new Map();      // ip -> number of open streams
const history = [];                  // recent messages
const lastSent = new Map();          // ip -> timestamp of last message
let recentSends = [];                // timestamps of messages in the last second
let nextId = 1;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// Sent on every response.
const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function clientIp(req) {
  // Only trust proxy headers when running behind a proxy you control.
  // Render sits behind Cloudflare, which sets True-Client-IP itself.
  // X-Forwarded-For is a fallback: Render puts the real client first.
  if (process.env.TRUST_PROXY) {
    const tci = req.headers["true-client-ip"];
    if (tci) return String(tci).trim();
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) return String(fwd).split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
}

function clean(text) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .normalize("NFC")
    // controls, format chars (zero-width, bidi, soft hyphen, tags), private use
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, (c) => (/\s/.test(c) ? " " : ""))
    // characters that render as blank but aren't whitespace
    .replace(/[͏ᅟᅠㅤﾠ⠀]/g, "")
    // at most 2 stacked combining marks per character (stops "zalgo" text)
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
  // Cut by whole characters so emoji aren't split in half.
  return Array.from(cleaned).slice(0, MAX_LENGTH).join("").trim();
}

function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, obj, extra = {}) {
  send(res, status, { "Content-Type": "application/json", ...extra }, JSON.stringify(obj));
}

function writeTo(res, payload) {
  if (res.destroyed || res.writableEnded) return;
  // A client that stops reading makes Node buffer every message in memory.
  if (res.writableLength > MAX_BUFFERED_BYTES) {
    res.destroy();
    return;
  }
  res.write(payload);
}

function broadcast(payload) {
  for (const res of clients.keys()) writeTo(res, payload);
}

// Visitor count, sent at most once a second however many people come and go.
let countTimer = null;
function scheduleCount() {
  if (countTimer) return;
  countTimer = setTimeout(() => {
    countTimer = null;
    broadcast(`event: count\ndata: ${clients.size}\n\n`);
  }, 1000);
}

function handleStream(req, res) {
  const ip = clientIp(req);
  const perIp = clientsPerIp.get(ip) || 0;
  if (clients.size >= MAX_CLIENTS || perIp >= MAX_CLIENTS_PER_IP) {
    return send(res, 503, { "Content-Type": "text/plain", "Retry-After": "30" }, "The void is full.");
  }

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
  const recent = history.filter((m) => m.t >= cutoff);
  res.write("retry: 3000\n\n");
  res.write(`event: history\ndata: ${JSON.stringify(recent)}\n\n`);
  res.write(`event: count\ndata: ${clients.size + 1}\n\n`);

  clients.set(res, ip);
  clientsPerIp.set(ip, perIp + 1);
  scheduleCount();

  res.on("close", () => {
    if (!clients.delete(res)) return;
    const n = (clientsPerIp.get(ip) || 1) - 1;
    if (n > 0) clientsPerIp.set(ip, n);
    else clientsPerIp.delete(ip);
    scheduleCount();
  });
}

function sameOrigin(req) {
  // Browsers send Origin on cross-site POSTs; refuse ones from other sites.
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function handleSend(req, res) {
  // Requiring JSON forces browsers into a CORS preflight for cross-site
  // requests, which this server never approves.
  const type = (req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json" || !sameOrigin(req)) {
    return sendJson(res, 403, { error: "Not allowed." });
  }

  const ip = clientIp(req);
  const now = Date.now();
  if (now - (lastSent.get(ip) || 0) < RATE_LIMIT_MS) {
    return sendJson(res, 429, { error: "The void needs a moment. Try again shortly." });
  }
  recentSends = recentSends.filter((t) => now - t < 1000);
  if (recentSends.length >= GLOBAL_MAX_PER_SEC) {
    return sendJson(res, 429, { error: "The void is busy. Try again shortly." });
  }
  // Claim the slot now, so parallel requests from the same IP can't all pass.
  lastSent.set(ip, now);
  recentSends.push(now);

  const chunks = [];
  let size = 0;
  let done = false;
  const reject = (status, error) => {
    if (done) return;
    done = true;
    lastSent.delete(ip); // a rejected request doesn't use up the slot
    sendJson(res, status, { error });
  };

  req.on("data", (chunk) => {
    if (done) return;
    size += chunk.length;
    chunks.push(chunk);
    if (size > MAX_BODY_BYTES) {
      done = true;
      res.on("finish", () => req.destroy()); // stop reading once the reply is out
      sendJson(res, 413, { error: "That message is too large." }, { Connection: "close" });
    }
  });
  req.on("error", () => { done = true; });
  req.on("end", () => {
    if (done) return;
    let text;
    try {
      text = clean(JSON.parse(Buffer.concat(chunks).toString("utf8")).text);
    } catch {
      return reject(400, "Invalid request.");
    }
    if (!text) return reject(400, "Say something.");

    done = true;
    const filtered = filterMessage(text);
    if (filtered.blocked) {
      // Keeps the rate-limit slot used, so retrying variations is slow.
      return sendJson(res, 422, { error: "That message won't reach the void." });
    }
    text = filtered.text;
    const msg = { boot: BOOT, id: nextId++, text, t: now };
    history.push(msg);
    if (history.length > HISTORY_SIZE) history.shift();
    broadcast(`data: ${JSON.stringify(msg)}\n\n`);
    sendJson(res, 200, { ok: true });
  });
}

function serveStatic(pathname, res) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, { "Content-Type": "text/plain" }, "Bad request");
  }
  if (decoded.includes("\0")) {
    return send(res, 400, { "Content-Type": "text/plain" }, "Bad request");
  }
  const file = path.normalize(path.join(PUBLIC_DIR, decoded === "/" ? "index.html" : decoded));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    return send(res, 403, { "Content-Type": "text/plain" }, "Forbidden");
  }
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { "Content-Type": "text/plain" }, "Not found");
    send(res, 200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    }, data);
  });
}

const server = http.createServer((req, res) => {
  try {
    let pathname;
    try {
      pathname = new URL(req.url, "http://x").pathname;
    } catch {
      return send(res, 400, { "Content-Type": "text/plain" }, "Bad request");
    }
    if (req.method === "GET" && pathname === "/stream") return handleStream(req, res);
    if (req.method === "POST" && pathname === "/send") return handleSend(req, res);
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(pathname, res);
    send(res, 405, { "Content-Type": "text/plain", Allow: "GET, HEAD, POST" }, "Method not allowed");
  } catch (err) {
    console.error("Request failed:", err);
    if (!res.headersSent) send(res, 500, { "Content-Type": "text/plain" }, "Server error");
    else res.destroy();
  }
});

// Give slow uploads 10 seconds, not Node's default 5 minutes.
// This limits receiving the request only; open streams are unaffected.
server.requestTimeout = 10000;
server.headersTimeout = 10000;

// Last resort: log unexpected errors instead of taking the whole site down.
process.on("uncaughtException", (err) => console.error("Uncaught error:", err));

// Heartbeat and cleanup of old rate-limit entries.
setInterval(() => {
  broadcast(": ping\n\n");
  const cutoff = Date.now() - RATE_LIMIT_MS;
  for (const [ip, t] of lastSent) if (t < cutoff) lastSent.delete(ip);
}, HEARTBEAT_MS);

server.listen(PORT, () => {
  console.log(`Void Messages listening on http://localhost:${PORT}`);
});
