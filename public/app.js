(() => {
  const voidEl = document.getElementById("void");
  const form = document.getElementById("form");
  const input = document.getElementById("input");
  const statusEl = document.getElementById("status");
  const countEl = document.getElementById("count");

  const MAX_ON_SCREEN = 30;
  const HISTORY_SHOWN = 8;
  const MAX_SEEN = 1000;
  const TOP_MARGIN = 70;      // keep clear of the header
  const BOTTOM_MARGIN = 130;  // keep clear of the input
  const SIDE_MARGIN = 24;

  // Messages already shown. Keyed by server boot + id, because ids restart
  // at 1 whenever the server restarts.
  const seen = new Set();
  const keyOf = (msg) => `${msg.boot}:${msg.id}`;

  function remember(key) {
    seen.add(key);
    if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
  }

  // How long a message stays visible: longer messages linger longer.
  const lifetime = (text) => Math.min(30000, 9000 + text.length * 120);

  function bounds(el) {
    const W = window.innerWidth;
    const H = window.innerHeight;
    return {
      minX: SIDE_MARGIN,
      maxX: Math.max(SIDE_MARGIN, W - el.offsetWidth - SIDE_MARGIN),
      minY: TOP_MARGIN,
      maxY: Math.max(TOP_MARGIN, H - BOTTOM_MARGIN - el.offsetHeight),
    };
  }

  // Find a spot that doesn't overlap the messages already on screen.
  function place(el) {
    const b = bounds(el);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const others = [...voidEl.querySelectorAll(".msg")]
      .filter((o) => o !== el)
      .map((o) => ({ x: o.offsetLeft, y: o.offsetTop, w: o.offsetWidth, h: o.offsetHeight }));

    let best = { x: b.minX, y: b.minY };
    let bestOverlap = Infinity;
    for (let i = 0; i < 40; i++) {
      const x = b.minX + Math.random() * (b.maxX - b.minX);
      const y = b.minY + Math.random() * (b.maxY - b.minY);
      let overlap = 0;
      for (const r of others) {
        const ox = Math.max(0, Math.min(x + w, r.x + r.w) - Math.max(x, r.x));
        const oy = Math.max(0, Math.min(y + h, r.y + r.h) - Math.max(y, r.y));
        overlap += ox * oy;
      }
      if (overlap < bestOverlap) {
        best = { x, y };
        bestOverlap = overlap;
        if (overlap === 0) break;
      }
    }
    el.style.left = `${best.x}px`;
    el.style.top = `${best.y}px`;
  }

  // After a resize or rotation, pull messages back inside the screen.
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      for (const el of voidEl.querySelectorAll(".msg")) {
        const b = bounds(el);
        el.style.left = `${Math.min(Math.max(el.offsetLeft, b.minX), b.maxX)}px`;
        el.style.top = `${Math.min(Math.max(el.offsetTop, b.minY), b.maxY)}px`;
      }
    }, 150);
  });

  function fadeOut(el) {
    if (el.classList.contains("out")) return;
    el.classList.remove("in");
    el.classList.add("out");
    setTimeout(() => el.remove(), 3200);
  }

  function show(msg) {
    const key = keyOf(msg);
    if (seen.has(key)) return;
    remember(key);

    const live = voidEl.querySelectorAll(".msg:not(.out)");
    if (live.length >= MAX_ON_SCREEN) fadeOut(live[0]);

    const el = document.createElement("p");
    el.className = "msg";
    el.textContent = msg.text; // textContent: never interpreted as HTML
    voidEl.appendChild(el);
    place(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("in")));
    setTimeout(() => fadeOut(el), lifetime(msg.text));
  }

  // Live stream from the server. EventSource retries network drops by itself,
  // but gives up for good if the server answers with an error (as Render does
  // while waking up), so reconnect manually when that happens.
  let stream;
  let retryDelay = 3000;

  function connect() {
    stream = new EventSource("/stream");

    stream.onopen = () => { retryDelay = 3000; };

    stream.addEventListener("history", (e) => {
      // On a reconnect this is resent, so show only what we missed.
      const missed = JSON.parse(e.data).filter((m) => !seen.has(keyOf(m))).slice(-HISTORY_SHOWN);
      missed.forEach((msg, i) => setTimeout(() => show(msg), i * 700));
    });

    stream.onmessage = (e) => show(JSON.parse(e.data));

    stream.addEventListener("count", (e) => {
      const n = Number(e.data);
      countEl.textContent = n === 1 ? "just you" : `${n} in the void`;
    });

    stream.onerror = () => {
      countEl.textContent = "reconnecting…";
      if (stream.readyState === EventSource.CLOSED) {
        setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
      }
    };
  }

  connect();

  // Sending.
  let statusTimer;
  function flash(text) {
    statusEl.textContent = text;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => (statusEl.textContent = ""), 2500);
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.disabled = true;
    try {
      const res = await fetch("/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        input.value = "";
        flash("released");
      } else {
        flash(data.error || "Something went wrong.");
      }
    } catch {
      flash("Could not reach the void.");
    } finally {
      input.disabled = false;
      input.focus();
    }
  });

  input.focus();
})();
