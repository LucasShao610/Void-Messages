// Void Messages — a tiny server that broadcasts every message to everyone.
// No dependencies: plain Node http + Server-Sent Events.

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");

const MAX_LENGTH = 280;          // max characters per message
const MAX_BODY_BYTES = 4096;     // reject larger request bodies
const RATE_LIMIT_MS = 3000;      // one message per IP every 3 seconds
const HISTORY_SIZE = 20;         // recent messages shown to new visitors
const HEARTBEAT_MS = 25000;      // keep idle connections alive through proxies

const clients = new Set();       // open SSE responses
const history = [];              // recent messages
const lastSent = new Map();      // ip -> timestamp of last message
let nextId = 1;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function clientIp(req) {
  // Trust X-Forwarded-For only when running behind a proxy you control.
  if (process.env.TRUST_PROXY) {
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) return fwd.split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
}

function clean(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "") // control & bidi chars
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LENGTH);
}

function broadcast(msg) {
  const payload = `id: ${msg.id}\ndata: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(payload);
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

function handleStream(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n\n");
  res.write(`event: history\ndata: ${JSON.stringify(history)}\n\n`);
  clients.add(res);
  broadcastCount();
  req.on("close", () => {
    clients.delete(res);
    broadcastCount();
  });
}

function broadcastCount() {
  const payload = `event: count\ndata: ${clients.size}\n\n`;
  for (const res of clients) res.write(payload);
}

function handleSend(req, res) {
  const ip = clientIp(req);
  const now = Date.now();
  if (now - (lastSent.get(ip) || 0) < RATE_LIMIT_MS) {
    return sendJson(res, 429, { error: "The void needs a moment. Try again shortly." });
  }

  let body = "";
  let tooBig = false;
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > MAX_BODY_BYTES) {
      tooBig = true;
      req.destroy();
    }
  });
  req.on("end", () => {
    if (tooBig) return;
    let text;
    try {
      text = clean(JSON.parse(body).text);
    } catch {
      return sendJson(res, 400, { error: "Invalid request." });
    }
    if (!text) return sendJson(res, 400, { error: "Say something." });

    lastSent.set(ip, now);
    const msg = { id: nextId++, text, t: now };
    history.push(msg);
    if (history.length > HISTORY_SIZE) history.shift();
    broadcast(msg);
    sendJson(res, 200, { ok: true });
  });
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath === "/" ? "index.html" : urlPath));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("Not found");
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'",
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/stream") return handleStream(req, res);
  if (req.method === "POST" && req.url === "/send") return handleSend(req, res);
  if (req.method === "GET") return serveStatic(req, res);
  res.writeHead(405);
  res.end();
});

// Heartbeat and cleanup of old rate-limit entries.
setInterval(() => {
  for (const res of clients) res.write(": ping\n\n");
  const cutoff = Date.now() - RATE_LIMIT_MS;
  for (const [ip, t] of lastSent) if (t < cutoff) lastSent.delete(ip);
}, HEARTBEAT_MS);

server.listen(PORT, () => {
  console.log(`Void Messages listening on http://localhost:${PORT}`);
});
