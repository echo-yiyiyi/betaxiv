/* betaXiv web-view bridge. Injected into a saved web page that is shown live (scripts running) on
   its own origin. It talks to the reader only through postMessage, and only with the reader's origin:
   it reports text selections and clicks on highlights, and on request finds, scrolls to and marks
   quoted text. It never reads anything from the reader. */
(() => {
  const PARENTS = __BX_PARENTS__;  // reader origins allowed to talk to this page
  if (window.top === window) return;
  let parentOrigin = null;
  const send = (m) => { if (parentOrigin) parent.postMessage({ bx: 1, ...m }, parentOrigin); };

  const normT = (s) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
  const needles = (q) => {
    const n = normT(q); if (n.length < 4) return [];
    const out = [n];
    if (n.length >= 24) { const k = Math.max(14, Math.floor(n.length * 0.6)); out.push(n.slice(0, k), n.slice(-k)); }
    return out;
  };
  let index = null, indexAt = 0;
  const buildIndex = () => {
    if (index && Date.now() - indexAt < 1500) return index;  // pages may change as scripts run
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => n.parentElement?.closest("style,script,noscript,template,.bx-note") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    let s = ""; const map = [];
    while (w.nextNode()) {
      const n = w.currentNode, t = n.nodeValue;
      for (let i = 0; i < t.length; i++) for (const ch of normT(t[i])) { s += ch; map.push([n, i]); }
    }
    index = { s, map }; indexAt = Date.now();
    return index;
  };
  const rangeFor = (q) => {
    if (!document.body || !q) return null;
    const ix = buildIndex();
    for (const nd of needles(q)) {
      const at = ix.s.indexOf(nd); if (at < 0) continue;
      const [n0, o0] = ix.map[at], [n1, o1] = ix.map[at + nd.length - 1];
      const r = document.createRange(); r.setStart(n0, o0); r.setEnd(n1, o1 + 1); return r;
    }
    return null;
  };

  const style = document.createElement("style");
  style.textContent = `::highlight(bx-hit){background:rgba(22,112,166,.3)} ::highlight(bx-yellow){background:rgba(247,214,74,.55)}
    ::highlight(bx-green){background:rgba(126,217,155,.55)} ::highlight(bx-blue){background:rgba(124,184,245,.55)} ::highlight(bx-pink){background:rgba(245,154,192,.55)}`;
  (document.head || document.documentElement).appendChild(style);

  let marks = [], wanted = [];
  const NOTE_C = { yellow: "#f7d64a", green: "#7ed99b", blue: "#7cb8f5", pink: "#f59ac0" };
  // a note with text: a small card right under the end of its highlight, in page coordinates
  const drawNote = (it, r) => {
    const rs = [...r.getClientRects()].filter((x) => x.width > 1); if (!rs.length) return;
    const last = rs.reduce((m, x) => (x.bottom > m.bottom ? x : m)), first = rs[0];
    const d = document.createElement("div");
    d.className = "bx-note"; d.textContent = it.note; d.title = "Click to edit the note";
    d.style.cssText = `position:absolute;z-index:2147483000;left:${first.left + scrollX}px;top:${last.bottom + scrollY + 4}px;max-width:min(420px,90vw);` +
      `box-sizing:border-box;padding:6px 9px;background:#fffdf4;color:#3f3f46;font:12.5px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;` +
      `border:1px solid #e7e2cf;border-left:3px solid ${NOTE_C[it.color] || NOTE_C.yellow};border-radius:7px;box-shadow:0 2px 8px rgba(0,0,0,.1);` +
      `white-space:pre-wrap;cursor:pointer;text-align:left;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;`;
    d.addEventListener("mousedown", (e) => e.stopPropagation(), true);
    d.addEventListener("mouseup", (e) => e.stopPropagation(), true);
    d.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      const b = d.getBoundingClientRect();
      send({ type: "noteclick", id: it.id, rect: { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width } });
    });
    document.body.appendChild(d);
  };
  // a hidden note: a small pen at the end of its highlight; click it (or the highlight) to show the note
  const drawPen = (it, r) => {
    const rs = [...r.getClientRects()].filter((x) => x.width > 1); if (!rs.length) return;
    const last = rs.reduce((m, x) => (x.bottom > m.bottom ? x : m));
    const d = document.createElement("div");
    d.className = "bx-note"; d.textContent = "✎"; d.title = "Show the note";
    d.style.cssText = `position:absolute;z-index:2147483000;left:${last.right + scrollX + 2}px;top:${last.top + scrollY - 4}px;width:16px;height:16px;` +
      `box-sizing:border-box;display:grid;place-items:center;border-radius:50%;background:#fff;color:#3f3f46;font:10px/1 sans-serif;` +
      `border:1.5px solid ${NOTE_C[it.color] || NOTE_C.yellow};box-shadow:0 1px 3px rgba(0,0,0,.2);cursor:pointer;`;
    d.addEventListener("mousedown", (e) => e.stopPropagation(), true);
    d.addEventListener("mouseup", (e) => e.stopPropagation(), true);
    d.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); send({ type: "hlclick", id: it.id, x: e.clientX, y: e.clientY }); });
    document.body.appendChild(d);
  };
  const drawMarks = () => {
    if (!window.CSS?.highlights || !document.body) return;
    index = null; marks = [];
    document.querySelectorAll(".bx-note").forEach((n) => n.remove());
    const by = {};
    for (const it of wanted) {
      const r = rangeFor(it.text); if (!r) continue;
      marks.push([it.id, r]); (by[it.color] ||= []).push(r);
      if (it.note && it.note.trim()) (it.open ? drawNote : drawPen)(it, r);
    }
    for (const c of ["yellow", "green", "blue", "pink"]) CSS.highlights.set("bx-" + c, new Highlight(...(by[c] || [])));
  };
  let resizeT; addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(drawMarks, 200); });

  let hitTimer;
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== parent || !m || m.bx !== 1 || !PARENTS.includes(e.origin)) return;
    parentOrigin = e.origin;
    if (m.type === "hello") send({ type: "ready" });
    if (m.type === "find") {
      index = null;
      const r = rangeFor(m.q);
      if (r) {
        const top = r.getBoundingClientRect().top + scrollY - innerHeight / 3;
        scrollTo({ top, behavior: "smooth" });
        if (window.CSS?.highlights) {
          CSS.highlights.set("bx-hit", new Highlight(r));
          clearTimeout(hitTimer); hitTimer = setTimeout(() => CSS.highlights.delete("bx-hit"), 6000);
        }
      }
      send({ type: "found", id: m.id, ok: !!r });
    }
    if (m.type === "marks") { wanted = m.items || []; drawMarks(); setTimeout(drawMarks, 1500); setTimeout(drawMarks, 5000); }
    if (m.type === "clearsel") getSelection()?.removeAllRanges();
  });

  // in-page anchors scroll here; other links open in a new tab instead of replacing the page
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href]"); if (!a || e.defaultPrevented) return;
    const u = new URL(a.href, document.baseURI), here = new URL(document.baseURI);
    if (u.origin === here.origin && u.pathname === here.pathname && u.hash) {
      const t = document.getElementById(decodeURIComponent(u.hash.slice(1))) || document.querySelector(`[name="${CSS.escape(decodeURIComponent(u.hash.slice(1)))}"]`);
      if (t) { e.preventDefault(); t.scrollIntoView({ behavior: "smooth" }); }
      return;
    }
    if (/^https?:$/.test(u.protocol)) { e.preventDefault(); window.open(u.href, "_blank", "noopener"); }
  }, true);

  for (const o of PARENTS) { try { parent.postMessage({ bx: 1, type: "ready" }, o); } catch (_) { /* not that origin */ } }
  document.addEventListener("mousedown", () => send({ type: "down" }));
  let lastScroll = 0, selFrame = 0;
  addEventListener("scroll", () => {
    const t = Date.now(); if (t - lastScroll > 250) { lastScroll = t; send({ type: "scroll" }); }
    const sel = getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed && !selFrame) selFrame = requestAnimationFrame(() => {
      selFrame = 0;
      const r = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
      send({ type: "selmove", rect: r && { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width } });
    });
  }, { passive: true, capture: true });
  document.addEventListener("mouseup", (e) => setTimeout(() => {
    const sel = getSelection(), text = sel ? sel.toString().trim() : "";
    if (text) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      return send({ type: "sel", text: text.slice(0, 3000), rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width } });
    }
    const at = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const hit = at && marks.find(([, r]) => { try { return r.comparePoint(at.startContainer, at.startOffset) === 0; } catch (_) { return false; } });
    send(hit ? { type: "hlclick", id: hit[0], x: e.clientX, y: e.clientY } : { type: "nosel" });
  }, 10));
})();
