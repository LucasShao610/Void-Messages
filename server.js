// =============================================================================
// Void Messages: server
// =============================================================================
//
// This file is the whole back end. It does three jobs:
//
//   1. Serves the web page itself (the files in the public/ folder).
//   2. Receives messages: the page sends each one with a POST to /send.
//   3. Broadcasts them: every open page keeps a connection to /stream, and
//      the server pushes each new message down all of those connections.
//
// The live connection uses Server-Sent Events (SSE): a normal HTTP request
// that the server never finishes, writing a new chunk of text whenever there
// is news. The browser's built-in EventSource reads it (see public/app.js).
//
// Everything is kept in memory. Nothing is saved to disk, so restarting the
// server (or Render putting it to sleep) starts the void empty.
//
// It uses only Node's built-in modules, so there is nothing to install.

const http = require("http"); // the web server
const fs = require("fs");     // reading files from disk
const path = require("path"); // building file paths safely
const { filterMessage } = require("./wordfilter"); // the profanity filter

// -----------------------------------------------------------------------------
// Settings
// -----------------------------------------------------------------------------

// Render tells the server which port to use through the PORT variable.
// When running on your own computer it falls back to 3000.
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

// -----------------------------------------------------------------------------
// State (all in memory)
// -----------------------------------------------------------------------------

// A random tag that changes every time the server starts. Message ids start
// again at 1 after a restart, so each message carries this tag as well; that
// lets a browser tell "message 5 from this run" apart from "message 5 from
// the last run" and not skip it as already shown.
const BOOT = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const clients = new Map();           // every open stream (one per tab) -> its visitor's IP
const clientsPerIp = new Map();      // IP -> how many streams that visitor has open
const history = [];                  // the last few messages, replayed to newcomers
const lastSent = new Map();          // IP -> that visitor's latest slot ({ t: when })
let recentSends = [];                // slots claimed in the last second, site-wide
let nextId = 1;                      // id for the next message

// Tells the browser what kind of file it is getting, by file extension.
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// Security rules sent with every response. In order, they tell the browser:
// - Content-Security-Policy: only load scripts, styles and other files from
//   this site, and don't let other sites show this page inside a frame.
// - X-Frame-Options: the same "no frames" rule, for older browsers.
// - X-Content-Type-Options: trust the declared file type; never guess.
// - Referrer-Policy: don't tell other sites a visitor came from here.
// - Strict-Transport-Security: once visited over https, always use https for
//   the next year (browsers ignore it on plain http, e.g. localhost).
const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
};

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

// Works out the visitor's IP address, which the rate limit is keyed on.
//
// On Render, requests pass through Render's proxy (and Cloudflare) first, so
// the direct connection always comes from the proxy, not the visitor. The
// proxy writes the real address into a header instead. Those headers are only
// trusted when TRUST_PROXY is "1" (render.yaml sets it): without a proxy in
// front, anyone could write a fake address into them.
function clientIp(req) {
  if (process.env.TRUST_PROXY === "1") {
    // Cloudflare (which sits in front of every Render site) sets
    // True-Client-IP itself and overwrites any fake one a visitor sends.
    // Checked on the live site: two requests with different fake values
    // still shared one rate limit.
    const tci = req.headers["true-client-ip"];
    if (tci) return String(tci).trim();
    // Fallback: X-Forwarded-For is a list that each proxy adds to the end
    // of. A visitor can write anything at the start, so only the last
    // entry, added by the proxy nearest this server, can be trusted.
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) return String(fwd).split(",").pop().trim();
  }
  return req.socket.remoteAddress || "unknown";
}

// Tidies up a message before anyone sees it: removes invisible or
// layout-breaking characters, squeezes all whitespace (including new lines)
// into single spaces, and cuts it to MAX_LENGTH characters.
function clean(text) {
  if (typeof text !== "string") return "";
  const cleaned = text
    // Combine letters and accents into single characters where possible.
    .normalize("NFC")
    // Remove control characters and invisible formatting characters
    // (zero-width spaces, text-direction overrides, soft hyphens, tags),
    // plus private-use and broken characters. Ones that are whitespace,
    // like tabs and new lines, become a space instead.
    // Two kinds are kept, because real text needs them:
    // - a zero-width joiner or non-joiner between two visible characters.
    //   Joiners build emoji like 👨‍👩‍👧 out of 👨 👩 👧, and Persian and
    //   Indian scripts use both to shape letters.
    // - the hidden "tag" letters that follow 🏴 in the England, Scotland and
    //   Wales flags. Anywhere else they could hide text, so they go.
    .replace(
      /(\u{1F3F4}[\u{E0061}-\u{E007A}]{2,6}\u{E007F}|(?<=[^\s\u200C\u200D])[\u200C\u200D](?=[^\s\u200C\u200D]))|[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu,
      // "keep" is filled in when one of the two kinds to keep matched.
      (c, keep) => keep || (/\s/.test(c) ? " " : "")
    )
    // Remove characters that show as blank but don't count as whitespace
    // (a Hangul filler, Braille blank, etc.), often used to post "empty" text.
    .replace(/[͏ᅟᅠㅤﾠ⠀]/g, "")
    // Allow at most 2 accent marks stacked on one letter. "Zalgo" text piles
    // up hundreds of them so the message spills over the rest of the page.
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
  // Cut to MAX_LENGTH characters. Count whole characters, so emoji aren't
  // split in half, and if the cut lands inside a joined-up emoji or a letter
  // with accents (what the screen shows as one character), drop that piece
  // rather than show a broken one.
  const chars = Array.from(cleaned);
  if (chars.length <= MAX_LENGTH) return cleaned;
  const cut = chars.slice(0, MAX_LENGTH).join("");
  const pieces = Array.from(graphemes.segment(cut), (s) => s.segment);
  const whole = Array.from(graphemes.segment(cleaned), (s) => s.segment);
  if (pieces[pieces.length - 1] !== whole[pieces.length - 1]) pieces.pop();
  return pieces.join("").trim();
}
// Splits text into what the screen shows as single characters.
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

// Sends a complete reply, always including the security headers.
function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

// Sends a reply in JSON, the format the page's script reads.
function sendJson(res, status, obj, extra = {}) {
  send(res, status, { "Content-Type": "application/json", ...extra }, JSON.stringify(obj));
}

// Writes one chunk to one open stream.
function writeTo(res, payload) {
  if (res.destroyed || res.writableEnded) return;
  // If a visitor's connection stops reading (on purpose or because it's
  // broken), Node keeps queueing everything we write to it in memory.
  // Once that queue passes 64 KB, cut the connection rather than let it grow.
  if (res.writableLength > MAX_BUFFERED_BYTES) {
    res.destroy();
    return;
  }
  res.write(payload);
}

// Writes one chunk to every open stream.
function broadcast(payload) {
  for (const res of clients.keys()) writeTo(res, payload);
}

// Sends everyone the visitor count. When lots of people arrive or leave at
// once (say, after a restart), this waits a second and sends one update
// instead of one per person.
let countTimer = null;
function scheduleCount() {
  if (countTimer) return;
  countTimer = setTimeout(() => {
    countTimer = null;
    broadcast(`event: count\ndata: ${clients.size}\n\n`);
  }, 1000);
}

// -----------------------------------------------------------------------------
// GET /stream: the live connection each open page keeps
// -----------------------------------------------------------------------------
//
// SSE messages are plain text. Each one is a few "field: value" lines ending
// with a blank line, for example:
//
//   event: count        <- the kind of message (no "event:" line = a chat message)
//   data: 3             <- its contents
//                       <- a blank line ends it
//
function handleStream(req, res) {
  // Refuse new connections if the server is full, or if one visitor already
  // has too many open (a cheap way to try to exhaust the server).
  const ip = clientIp(req);
  const perIp = clientsPerIp.get(ip) || 0;
  if (clients.size >= MAX_CLIENTS || perIp >= MAX_CLIENTS_PER_IP) {
    return send(res, 503, { "Content-Type": "text/plain", "Retry-After": "30" }, "The void is full.");
  }

  // Start the stream. "text/event-stream" is what marks this as SSE; the
  // other headers stop proxies from holding chunks back or caching them.
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  // Greet the newcomer with:
  // - how long to wait before reconnecting if the connection drops (3 s)
  // - recent messages (up to 30 minutes old), so the void isn't empty
  // - the visitor count, including them
  const cutoff = Date.now() - HISTORY_MAX_AGE_MS;
  const recent = history.filter((m) => m.t >= cutoff);
  res.write("retry: 3000\n\n");
  res.write(`event: history\ndata: ${JSON.stringify(recent)}\n\n`);
  res.write(`event: count\ndata: ${clients.size + 1}\n\n`);

  // Add them to the list of people who receive broadcasts, and tell
  // everyone else the count went up.
  clients.set(res, ip);
  clientsPerIp.set(ip, perIp + 1);
  scheduleCount();

  // When they close the tab or lose connection, take them off the list.
  res.on("close", () => {
    if (!clients.delete(res)) return;
    const n = (clientsPerIp.get(ip) || 1) - 1;
    if (n > 0) clientsPerIp.set(ip, n);
    else clientsPerIp.delete(ip);
    scheduleCount();
  });
}

// -----------------------------------------------------------------------------
// POST /send: someone sends a message
// -----------------------------------------------------------------------------

// Checks the request came from this site's own page. Browsers add an Origin
// header saying which site a request came from; if it's another site, refuse.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // not from a browser on another site
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function handleSend(req, res) {
  // Step 1: refuse requests from other websites.
  // Requiring JSON also helps: a browser won't send a JSON request to another
  // site without first asking it for permission, which this server never gives.
  const type = (req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json" || !sameOrigin(req)) {
    return sendJson(res, 403, { error: "Not allowed." });
  }

  // Step 2: rate limits. One message per visitor every 3 seconds, and at most
  // 20 messages a second across the whole site (a backstop against spam).
  const ip = clientIp(req);
  const now = Date.now();
  if (now - (lastSent.get(ip)?.t || 0) < RATE_LIMIT_MS) {
    return sendJson(res, 429, { error: "The void needs a moment. Try again shortly." });
  }
  recentSends = recentSends.filter((s) => now - s.t < 1000);
  if (recentSends.length >= GLOBAL_MAX_PER_SEC) {
    return sendJson(res, 429, { error: "The void is busy. Try again shortly." });
  }
  // Claim the slot straight away, before reading the message. If we waited
  // until the end, several requests sent at the same moment would all pass
  // the checks above. Each request gets its own slot object, so a later
  // step can tell whether the slot on record is still this request's.
  const slot = { t: now };
  lastSent.set(ip, slot);
  recentSends.push(slot);

  // Step 3: read the message. It arrives in pieces ("chunks"), so collect
  // them, giving up if the total gets too big.
  const chunks = [];
  let size = 0;
  let done = false; // set once we've replied, so we never reply twice

  // Hands this request's place in the site-wide count back, for requests
  // that never became a message. Otherwise one visitor sending a stream of
  // broken requests could fill the count and lock everyone else out.
  const releaseGlobal = () => {
    const i = recentSends.indexOf(slot);
    if (i !== -1) recentSends.splice(i, 1);
  };

  // Replies with an error. The visitor waits 1 second instead of 3, so a
  // typo is quick to fix but a flood of broken requests is still slowed.
  // If a newer request from them has claimed a slot since, leave it alone.
  const reject = (status, error) => {
    if (done) return;
    done = true;
    releaseGlobal();
    if (lastSent.get(ip) === slot) slot.t = Date.now() - RATE_LIMIT_MS + 1000;
    sendJson(res, status, { error });
  };

  // If the connection drops before the message arrives, free the
  // site-wide place too. (Their own 3 seconds still count.)
  res.on("close", () => {
    if (!done) {
      done = true;
      releaseGlobal();
    }
  });

  req.on("data", (chunk) => {
    if (done) return;
    size += chunk.length;
    chunks.push(chunk);
    if (size > MAX_BODY_BYTES) {
      done = true;
      releaseGlobal();
      res.on("finish", () => req.destroy()); // stop reading once the reply is out
      sendJson(res, 413, { error: "That message is too large." }, { Connection: "close" });
    }
  });
  // A broken upload is handled by the "close" step above.
  req.on("error", () => {});

  // Step 4: once it has all arrived, check it and pass it on.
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

    // Step 5: the profanity filter (see wordfilter.js). Swear words come back
    // starred out; messages with slurs are refused outright.
    const filtered = filterMessage(text);
    if (filtered.blocked) {
      // The slot stays used, so trying variations one after another is slow.
      return sendJson(res, 422, { error: "That message won't reach the void." });
    }
    text = filtered.text;

    // Step 6: remember it for newcomers (keeping only the last few) and
    // broadcast it. A message with no "event:" line is a chat message.
    const msg = { boot: BOOT, id: nextId++, text, t: Date.now() };
    history.push(msg);
    if (history.length > HISTORY_SIZE) history.shift();
    broadcast(`data: ${JSON.stringify(msg)}\n\n`);

    // Tell the sender it worked. They'll see their own message arrive
    // through the stream, the same way everyone else does.
    sendJson(res, 200, { ok: true });
  });
}

// -----------------------------------------------------------------------------
// Everything else: the page's files (index.html, style.css, app.js)
// -----------------------------------------------------------------------------

function serveStatic(pathname, res) {
  // Web addresses encode some characters ("%20" is a space); decode them.
  // A broken code like "/%" can't be decoded, so refuse it rather than crash.
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, { "Content-Type": "text/plain" }, "Bad request");
  }
  // A "null" character in a file name would also crash the file reader.
  if (decoded.includes("\0")) {
    return send(res, 400, { "Content-Type": "text/plain" }, "Bad request");
  }
  // Turn the address into a file path inside public/. "/" means index.html.
  const file = path.normalize(path.join(PUBLIC_DIR, decoded === "/" ? "index.html" : decoded));
  // Refuse anything that ends up outside public/: a request like
  // "/../server.js" must never reveal the server's own files.
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    return send(res, 403, { "Content-Type": "text/plain" }, "Forbidden");
  }
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { "Content-Type": "text/plain" }, "Not found");
    send(res, 200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      // Browsers check for a newer version each visit, so updates show at once.
      "Cache-Control": "no-cache",
    }, data);
  });
}

// -----------------------------------------------------------------------------
// The server: sends each incoming request to the right handler
// -----------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  try {
    // Pull out just the path ("/stream"), ignoring anything after a "?".
    let pathname;
    try {
      // (Joined on as text, so "//file" stays a path instead of being read
      // as the name of another website.)
      pathname = new URL("http://x" + req.url).pathname;
    } catch {
      return send(res, 400, { "Content-Type": "text/plain" }, "Bad request");
    }
    if (req.method === "GET" && pathname === "/stream") return handleStream(req, res);
    if (req.method === "POST" && pathname === "/send") return handleSend(req, res);
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(pathname, res);
    send(res, 405, { "Content-Type": "text/plain", Allow: "GET, HEAD, POST" }, "Method not allowed");
  } catch (err) {
    // A mistake handling one request must not take the site down for everyone.
    console.error("Request failed:", err);
    if (!res.headersSent) send(res, 500, { "Content-Type": "text/plain" }, "Server error");
    else res.destroy();
  }
});

// Give slow uploads 10 seconds, not Node's default 5 minutes, so nobody can
// tie the server up by sending a message one byte at a time. This only limits
// receiving a request; the long-lived /stream connections are unaffected.
server.requestTimeout = 10000;
server.headersTimeout = 10000;
// Keep idle connections open for 65 seconds between requests. Node's default
// is 5, shorter than Render's and Cloudflare's proxies wait, so a proxy could
// reuse a connection just as Node closes it and the visitor would get an error.
server.keepAliveTimeout = 65000;

// Last resort: log unexpected errors instead of taking the whole site down.
process.on("uncaughtException", (err) => console.error("Uncaught error:", err));

// Every 25 seconds:
// - send a "ping" to every stream. Lines starting with ":" are comments that
//   browsers ignore, but they stop proxies closing connections that look idle.
// - forget rate-limit entries older than 3 seconds, so that map stays small.
setInterval(() => {
  broadcast(": ping\n\n");
  const cutoff = Date.now() - RATE_LIMIT_MS;
  for (const [ip, slot] of lastSent) if (slot.t < cutoff) lastSent.delete(ip);
}, HEARTBEAT_MS);

// Start listening for visitors.
server.listen(PORT, () => {
  console.log(`Void Messages listening on http://localhost:${PORT}`);
});
