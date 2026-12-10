// =============================================================================
// Void Messages: the page's script (runs in each visitor's browser)
// =============================================================================
//
// It does three things:
//
//   1. Listens: keeps a live connection to the server (/stream) and is told
//      about every new message, the recent history and the visitor count.
//   2. Shows: places each message at a random free spot, fades it in, and
//      fades it out again after a while.
//   3. Sends: when you press Enter, posts your text to the server (/send).
//      Your own message then arrives back through the live connection, just
//      like everyone else's.
//
// Everything is wrapped in (() => { ... })() so none of these names leak out
// into the rest of the page.

(() => {
  // The parts of the page this script works with (see index.html).
  const voidEl = document.getElementById("void");     // where messages appear
  const form = document.getElementById("form");       // the input area
  const input = document.getElementById("input");     // the text box
  const statusEl = document.getElementById("status"); // "released", errors
  const countEl = document.getElementById("count");   // "3 in the void"
  const header = document.querySelector("header");

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  const HISTORY_SHOWN = 8;    // how many recent messages a newcomer sees replayed
  const MAX_SEEN = 1000;      // how many message ids to remember (see `seen`)
  const SIDE_MARGIN = 24;     // space kept clear at the left and right edges, in pixels
  const GAP = 16;             // space kept clear around the header and input

  // How many messages may be on screen at once, based on screen area: about
  // one per phone-palm of space: about 9 on a typical phone (6 at the very
  // least) up to 30 on a large monitor. Past that, the oldest one fades out to make room.
  const maxOnScreen = () =>
    Math.max(6, Math.min(30, Math.floor((window.innerWidth * window.innerHeight) / 35000)));

  // How long a message stays before fading: 9 seconds plus a little per
  // character, so longer messages give you time to read them. At most 30 s.
  const lifetime = (text) => Math.min(30000, 9000 + text.length * 120);

  // ---------------------------------------------------------------------------
  // Remembering what's been shown
  // ---------------------------------------------------------------------------
  //
  // After a reconnect the server resends recent history, so the page keeps a
  // list of messages it has already shown and skips repeats. Each message is
  // identified by the server's boot tag plus its id, because ids start again
  // at 1 whenever the server restarts (see BOOT in server.js).

  const seen = new Set();
  const keyOf = (msg) => `${msg.boot}:${msg.id}`;

  function remember(key) {
    seen.add(key);
    // Forget the oldest once the list gets long, so it doesn't grow forever.
    if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
  }

  // ---------------------------------------------------------------------------
  // Layout: where messages may go
  // ---------------------------------------------------------------------------

  // Returns the range of positions where a message's top-left corner can go
  // so that the whole message fits between the header and the input box.
  // It's measured live each time, so it follows phone notches, toolbars and
  // an open keyboard.
  function bounds(el) {
    const W = window.innerWidth;
    const minY = header.getBoundingClientRect().bottom + GAP;
    const formTop = form.getBoundingClientRect().top;
    return {
      minX: SIDE_MARGIN,
      maxX: Math.max(SIDE_MARGIN, W - el.offsetWidth - SIDE_MARGIN),
      minY,
      maxY: Math.max(minY, formTop - GAP - el.offsetHeight),
    };
  }

  // Phone keyboards. Android shrinks the page when the keyboard opens, which
  // index.html asks for (interactive-widget=resizes-content). iPhones don't:
  // the keyboard just covers the bottom of the page, input box included.
  // So while typing, measure how much of the page is hidden (the visible part
  // is the "visual viewport") and store it in the CSS variable --kb, which
  // style.css uses to lift the input box above the keyboard.
  function updateKeyboard() {
    const vv = window.visualViewport;
    let kb = 0;
    if (vv && document.activeElement === input) {
      kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    }
    document.documentElement.style.setProperty("--kb", `${kb}px`);
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateKeyboard);
    window.visualViewport.addEventListener("scroll", updateKeyboard);
  }
  // The keyboard takes a moment to slide up, so measure a little after focus.
  input.addEventListener("focus", () => setTimeout(updateKeyboard, 300));
  input.addEventListener("blur", updateKeyboard);

  // Picks a spot for a new message that doesn't cover the others. It tries 40
  // random spots and keeps the first that overlaps nothing. If the screen is
  // too full for that, it uses the spot that overlaps least.
  function place(el) {
    const b = bounds(el);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    // The boxes of every other message on screen.
    const others = [...voidEl.querySelectorAll(".msg")]
      .filter((o) => o !== el)
      .map((o) => ({ x: o.offsetLeft, y: o.offsetTop, w: o.offsetWidth, h: o.offsetHeight }));

    let best = { x: b.minX, y: b.minY };
    let bestOverlap = Infinity;
    for (let i = 0; i < 40; i++) {
      const x = b.minX + Math.random() * (b.maxX - b.minX);
      const y = b.minY + Math.random() * (b.maxY - b.minY);
      // Add up how much area this spot would share with each other message:
      // the width they share times the height they share.
      let overlap = 0;
      for (const r of others) {
        const ox = Math.max(0, Math.min(x + w, r.x + r.w) - Math.max(x, r.x));
        const oy = Math.max(0, Math.min(y + h, r.y + r.h) - Math.max(y, r.y));
        overlap += ox * oy;
      }
      if (overlap < bestOverlap) {
        best = { x, y };
        bestOverlap = overlap;
        if (overlap === 0) break; // a completely free spot: take it
      }
    }
    el.style.left = `${best.x}px`;
    el.style.top = `${best.y}px`;
  }

  // After a phone rotates or the window is resized, pull messages back inside
  // the screen. Height-only changes are skipped: on phones those are the
  // keyboard or the browser toolbar sliding in and out, and messages
  // shouldn't jump around when that happens. Waiting 150 ms means a drag-
  // resize is handled once at the end, not on every pixel.
  let resizeTimer;
  let lastWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      for (const el of voidEl.querySelectorAll(".msg")) {
        const b = bounds(el);
        el.style.left = `${Math.min(Math.max(el.offsetLeft, b.minX), b.maxX)}px`;
        el.style.top = `${Math.min(Math.max(el.offsetTop, b.minY), b.maxY)}px`;
      }
    }, 150);
  });

  // ---------------------------------------------------------------------------
  // Showing and hiding messages
  // ---------------------------------------------------------------------------
  //
  // The fading itself is done by CSS (style.css): a message starts invisible,
  // the "in" class fades it in, and the "out" class fades it out and lifts it
  // slightly. This script only switches the classes at the right moments.

  function fadeOut(el) {
    if (el.classList.contains("out")) return; // already on its way out
    el.classList.remove("in");
    el.classList.add("out");
    // Remove it from the page once the 3-second fade has finished.
    setTimeout(() => el.remove(), 3200);
  }

  function show(msg) {
    // Skip messages already shown (for example, resent after a reconnect).
    const key = keyOf(msg);
    if (seen.has(key)) return;
    remember(key);

    // If the screen is full, fade out the oldest messages to make room.
    const live = voidEl.querySelectorAll(".msg:not(.out)");
    for (let i = 0; i <= live.length - maxOnScreen(); i++) fadeOut(live[i]);

    const el = document.createElement("p");
    el.className = "msg";
    // textContent always shows text as plain text. If someone sends HTML or
    // a <script>, it appears as those characters and never runs.
    el.textContent = msg.text;
    voidEl.appendChild(el);
    place(el);
    // Wait two animation frames so the browser has drawn the message in its
    // invisible starting state; otherwise the fade-in would be skipped.
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("in")));
    setTimeout(() => fadeOut(el), lifetime(msg.text));
  }

  // ---------------------------------------------------------------------------
  // The live connection to the server
  // ---------------------------------------------------------------------------
  //
  // EventSource is the browser's built-in reader for the server's /stream.
  // It reconnects by itself if the network drops. But if the server answers a
  // reconnect with an error (Render does this for a few seconds while waking
  // up from sleep), EventSource gives up for good. So when that happens, start
  // a new connection ourselves, waiting a little longer each time: 3 s, 6 s,
  // 12 s... up to 30 s.

  let stream;
  let retryDelay = 3000;

  function connect() {
    stream = new EventSource("/stream");

    // Connected: reset the waiting time for next time.
    stream.onopen = () => { retryDelay = 3000; };

    // Recent messages, sent when we connect. Show only the ones we haven't
    // already shown, at most 8, one every 0.7 s so they drift in gently.
    stream.addEventListener("history", (e) => {
      const missed = JSON.parse(e.data).filter((m) => !seen.has(keyOf(m))).slice(-HISTORY_SHOWN);
      missed.forEach((msg, i) => setTimeout(() => show(msg), i * 700));
    });

    // A new message from someone (possibly you).
    stream.onmessage = (e) => show(JSON.parse(e.data));

    // How many people are connected.
    stream.addEventListener("count", (e) => {
      const n = Number(e.data);
      countEl.textContent = n === 1 ? "just you" : `${n} in the void`;
    });

    // Connection lost. The count message is replaced when we're back.
    stream.onerror = () => {
      countEl.textContent = "reconnecting…";
      if (stream.readyState === EventSource.CLOSED) {
        setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
      }
    };
  }

  connect();

  // ---------------------------------------------------------------------------
  // Sending a message
  // ---------------------------------------------------------------------------

  // Shows a short note under the input box ("released", or an error) and
  // clears it after 2.5 seconds.
  let statusTimer;
  function flash(text) {
    statusEl.textContent = text;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => (statusEl.textContent = ""), 2500);
  }

  // Runs when you press Enter in the text box.
  let sending = false; // true while a message is on its way
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); // stop the browser reloading the page, its default for forms
    const text = input.value.trim();
    if (!text) return;
    // No double-sending while this one is on its way. This uses "read-only"
    // rather than switching the box off, because switching it off would
    // close a phone's keyboard after every message.
    if (sending) return;
    sending = true;
    input.readOnly = true;
    try {
      const res = await fetch("/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        // Give up after 15 seconds (say, while Render is waking up) instead
        // of leaving the box stuck until the browser gives up by itself.
        // (Very old browsers lack this, so they just wait as before.)
        signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
      });
      // The server explains any problem in JSON, e.g. {"error": "..."}.
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        input.value = "";
        flash("released");
      } else {
        // Keep the text so you can edit it, and show the server's reason
        // (too fast, refused by the filter, too long...).
        flash(data.error || "Something went wrong.");
      }
    } catch {
      flash("Could not reach the void.");
    } finally {
      sending = false;
      input.readOnly = false;
    }
  });

  // Put the cursor in the text box, ready to type.
  input.focus();
})();
