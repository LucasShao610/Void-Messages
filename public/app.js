(() => {
  const voidEl = document.getElementById("void");
  const form = document.getElementById("form");
  const input = document.getElementById("input");
  const statusEl = document.getElementById("status");
  const countEl = document.getElementById("count");

  const MAX_ON_SCREEN = 30;
  const seen = new Set();

  // How long a message stays visible: longer messages linger longer.
  const lifetime = (text) => Math.min(30000, 9000 + text.length * 120);

  // Find a spot that doesn't overlap the messages already on screen.
  function place(el) {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const top = 70;             // keep clear of the header
    const bottom = H - 130;     // keep clear of the input
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const others = [...voidEl.querySelectorAll(".msg:not(.out)")]
      .filter((o) => o !== el)
      .map((o) => o.getBoundingClientRect());

    let best = null;
    let bestOverlap = Infinity;
    for (let i = 0; i < 40; i++) {
      const x = 24 + Math.random() * Math.max(0, W - w - 48);
      const y = top + Math.random() * Math.max(0, bottom - top - h);
      let overlap = 0;
      for (const r of others) {
        const ox = Math.max(0, Math.min(x + w, r.right) - Math.max(x, r.left));
        const oy = Math.max(0, Math.min(y + h, r.bottom) - Math.max(y, r.top));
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

  function fadeOut(el) {
    el.classList.remove("in");
    el.classList.add("out");
    setTimeout(() => el.remove(), 3200);
  }

  function show(msg) {
    if (seen.has(msg.id)) return;
    seen.add(msg.id);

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

  // Live stream from the server.
  const stream = new EventSource("/stream");

  stream.addEventListener("history", (e) => {
    const recent = JSON.parse(e.data).slice(-8);
    recent.forEach((msg, i) => setTimeout(() => show(msg), i * 700));
  });

  stream.onmessage = (e) => show(JSON.parse(e.data));

  stream.addEventListener("count", (e) => {
    const n = Number(e.data);
    countEl.textContent = n === 1 ? "just you" : `${n} in the void`;
  });

  stream.onerror = () => { countEl.textContent = "reconnecting…"; };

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
