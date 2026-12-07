// betaXiv on any web page: select text to highlight it, leave a note, or translate it into a note.
// Notes are kept by your local betaXiv (per URL) and come back when you open the page again.
// A highlight is found again by its text plus a little text before and after it, so it survives
// layout changes. Notes stay hidden until you click their highlight.
(() => {
  if (window.top !== window || window.__betaxivAnnotate || !window.CSS?.highlights) return;
  window.__betaxivAnnotate = true;

  const COLORS = { yellow: "#f7d64a", green: "#7ed99b", blue: "#7cb8f5", pink: "#f59ac0" };
  let items = [], marks = [], openId = null, enabled = true;

  const pageUrl = () => {
    const u = new URL(location.href); u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_)/.test(k)) u.searchParams.delete(k);
    return u.href;
  };
  const call = (op, extra = {}) => new Promise((res) => {
    try {
      chrome.runtime.sendMessage({ type: "bx", op, ...extra }, (r) => res(r || { ok: false, error: chrome.runtime.lastError?.message || "no answer" }));
    } catch (e) { res({ ok: false, error: "The betaXiv extension was reloaded: refresh this page" }); }
  });

  // ---------------------------------------------------------------- finding text again
  const normT = (s) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
  let index = null;
  const buildIndex = () => {
    if (index) return index;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => n.parentElement?.closest("style,script,noscript,template,textarea") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    let s = ""; const map = [];
    while (w.nextNode()) {
      const n = w.currentNode, t = n.nodeValue;
      for (let i = 0; i < t.length; i++) for (const ch of normT(t[i])) { s += ch; map.push([n, i]); }
    }
    return (index = { s, map });
  };
  const common = (a, b, fromEnd) => {
    let k = 0;
    while (k < a.length && k < b.length && (fromEnd ? a[a.length - 1 - k] === b[b.length - 1 - k] : a[k] === b[k])) k++;
    return k;
  };
  const rangeFor = (it) => {
    if (!document.body) return null;
    const ix = buildIndex(), t = normT(it.text);
    if (t.length < 1) return null;
    const pre = normT(it.prefix || ""), suf = normT(it.suffix || "");
    let best = -1, bestScore = -1;
    for (let at = ix.s.indexOf(t); at >= 0; at = ix.s.indexOf(t, at + 1)) {
      const score = common(ix.s.slice(Math.max(0, at - pre.length), at), pre, true) + common(ix.s.slice(at + t.length, at + t.length + suf.length), suf, false);
      if (score > bestScore) { best = at; bestScore = score; }
      if (bestScore === pre.length + suf.length) break;
    }
    if (best < 0) return null;
    const [n0, o0] = ix.map[best], [n1, o1] = ix.map[best + t.length - 1];
    const r = document.createRange(); r.setStart(n0, o0); r.setEnd(n1, o1 + 1);
    return r;
  };
  // up to `k` characters of page text before / after a range, to tell repeated phrases apart
  const around = (r, k = 48) => {
    const a = document.createRange(); a.selectNodeContents(document.body); a.setEnd(r.startContainer, r.startOffset);
    const b = document.createRange(); b.selectNodeContents(document.body); b.setStart(r.endContainer, r.endOffset);
    return { prefix: a.toString().slice(-k), suffix: b.toString().slice(0, k) };
  };
  // the sentence-sized neighbourhood of a selection, so a word is translated in its sense here
  const contextOf = (r, text) => {
    let el = r.commonAncestorContainer; if (el.nodeType !== 1) el = el.parentElement;
    el = el.closest("p,li,td,th,dd,blockquote,h1,h2,h3,h4,h5,h6,figcaption,article,section,div") || el;
    while (el.parentElement && el !== document.body && el.textContent.trim().length < 80) el = el.parentElement;
    const all = el.textContent.replace(/\s+/g, " "), k = all.indexOf(text.replace(/\s+/g, " "));
    return k < 0 ? all.slice(0, 900) : all.slice(Math.max(0, k - 400), k + text.length + 400);
  };

  // ---------------------------------------------------------------- drawing
  // the ::highlight colours are in annotate.css (added by the manifest, so pages' CSP cannot block them)

  const host = document.createElement("betaxiv-annotate");
  host.style.cssText = "all:initial;position:absolute;top:0;left:0;width:0;height:0;z-index:2147483646;";
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();  // a constructed sheet, which pages' CSP does not block
  sheet.replaceSync(`
    :host { all: initial; }
    * { box-sizing: border-box; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .pop { position: fixed; display: flex; align-items: center; gap: 4px; padding: 5px 6px; background: #fff; color: #27272a;
      border: 1px solid #e4e4e7; border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.14); z-index: 2; }
    .pop[hidden], .ed[hidden], .toast[hidden] { display: none; }
    .dot { width: 18px; height: 18px; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 0 1px #d4d4d8; cursor: pointer; padding: 0; }
    .dot.on { box-shadow: 0 0 0 2px #27272a; }
    .sep { width: 1px; height: 18px; background: #e4e4e7; margin: 0 2px; }
    .btn { border: 0; background: none; padding: 4px 8px; border-radius: 6px; cursor: pointer; color: #27272a; white-space: nowrap; }
    .btn:hover { background: #f4f4f5; }
    .btn.del { color: #b91c1c; }
    .note { position: absolute; width: max-content; max-width: min(420px, 90vw); padding: 6px 9px; background: #fffdf4; color: #3f3f46; font-size: 12.5px;
      border: 1px solid #e7e2cf; border-left-width: 3px; border-radius: 7px; box-shadow: 0 2px 8px rgba(0,0,0,.1);
      white-space: pre-wrap; cursor: pointer; transform: translateY(-100%); overflow-wrap: anywhere; }
    .ed { position: fixed; width: 300px; padding: 8px; background: #fff; border: 1px solid #e4e4e7; border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,.16); z-index: 3; }
    .ed textarea { width: 100%; min-height: 80px; resize: vertical; border: 1px solid #d4d4d8; border-radius: 6px; padding: 6px; color: #27272a; background: #fff; outline: none; }
    .ed textarea:focus { border-color: #1670a6; }
    .ed .row { display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px; }
    .ed .save { background: #1670a6; color: #fff; }
    .ed .save:hover { background: #125d8a; }
    .toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); padding: 8px 14px; border-radius: 8px;
      background: #27272a; color: #fff; box-shadow: 0 6px 20px rgba(0,0,0,.2); z-index: 4; }
`);
  root.adoptedStyleSheets = [sheet];
  root.innerHTML = `<div class="pop" hidden></div>
  <div class="notes"></div>
  <div class="ed" hidden><textarea placeholder="Write a note…"></textarea>
    <div class="row"><button class="btn cancel">Cancel</button><button class="btn save">Save</button></div></div>
  <div class="toast" hidden></div>`;
  const $ = (s) => root.querySelector(s);
  const pop = $(".pop"), notesBox = $(".notes"), ed = $(".ed"), ta = ed.querySelector("textarea"), toastEl = $(".toast");
  document.documentElement.appendChild(host);

  let toastT;
  const toast = (msg, ms = 2600) => { toastEl.textContent = msg; toastEl.hidden = false; clearTimeout(toastT); if (ms) toastT = setTimeout(() => (toastEl.hidden = true), ms); };

  const draw = () => {
    index = null; marks = [];
    const by = {};
    for (const it of items) {
      const r = rangeFor(it); if (!r) continue;
      marks.push([it, r]); (by[it.color] ||= []).push(r);
      if (it.note?.trim()) (by.noted ||= []).push(r);
    }
    for (const c of [...Object.keys(COLORS), "noted"]) CSS.highlights.set("betaxiv-" + c, new Highlight(...(by[c] || [])));
    drawNote();
  };
  // only the note you clicked is shown, as a card just above its highlight
  const drawNote = () => {
    notesBox.textContent = "";
    const m = marks.find(([it]) => it.id === openId);
    if (!m || !m[0].note?.trim()) return;
    const rs = [...m[1].getClientRects()].filter((x) => x.width > 1); if (!rs.length) return;
    const d = document.createElement("div");
    d.className = "note"; d.textContent = m[0].note; d.title = "Click to edit the note";
    d.style.borderLeftColor = COLORS[m[0].color] || COLORS.yellow;
    d.style.left = rs[0].left + scrollX + "px";
    d.style.top = Math.min(...rs.map((x) => x.top)) + scrollY - 4 + "px";
    d.onclick = () => openEditor(m[0], m[1].getBoundingClientRect());
    notesBox.appendChild(d);
    const over = rs[0].left + d.offsetWidth - (innerWidth - 8);
    if (over > 0) d.style.left = Math.max(8, rs[0].left - over) + scrollX + "px";
  };

  // ---------------------------------------------------------------- saving
  const edit = async (body) => {
    const r = await call("edit", { body: { url: pageUrl(), title: document.title, ...body } });
    if (!r.ok) { toast(r.error); return null; }
    items = r.data.items || []; draw();
    return r.data;
  };
  const add = async (sel, color, note = "") => {
    const d = await edit({ action: "add", text: sel.text, ...sel.around, color, note });
    if (d) { openId = d.items[d.items.length - 1]?.id; drawNote(); }
    getSelection()?.removeAllRanges();
    return d;
  };

  // ---------------------------------------------------------------- popover and editor
  const hidePop = () => { pop.hidden = true; };
  const place = (el, rect, below = false) => {
    el.hidden = false;
    const w = el.offsetWidth, h = el.offsetHeight;
    let top = below || rect.top - h - 8 < 4 ? rect.bottom + 8 : rect.top - h - 8;
    top = Math.min(top, innerHeight - h - 4);
    const left = Math.max(4, Math.min(innerWidth - w - 4, rect.left + rect.width / 2 - w / 2));
    el.style.top = top + "px"; el.style.left = left + "px";
  };
  const button = (label, fn, cls = "btn") => {
    const b = document.createElement("button"); b.className = cls; b.textContent = label; b.onclick = fn; return b;
  };
  const dots = (cur, fn) => Object.entries(COLORS).map(([c, v]) => {
    const b = button("", () => fn(c), "dot" + (c === cur ? " on" : "")); b.style.background = v; b.title = c[0].toUpperCase() + c.slice(1); return b;
  });

  // Translate / Explain: ask betaXiv, then keep the answer as the note of a yellow highlight
  const toNote = async (sel, op, busy, done) => {
    hidePop(); toast(busy, 0);
    const r = await call(op, { text: sel.text, context: sel.context, title: document.title });
    if (!r.ok || !r.data?.text) return toast(r.error || r.data?.error || "That did not work");
    if (await add(sel, "yellow", r.data.text)) toast(done);
  };
  const showSelPop = (sel) => {
    pop.replaceChildren(...dots(null, (c) => { hidePop(); add(sel, c); }), Object.assign(document.createElement("span"), { className: "sep" }),
      button("Note", () => { hidePop(); openEditor(null, sel.rect, sel); }),
      button("Translate", () => toNote(sel, "translate", "Translating…", "Translation saved as a note")),
      button("Explain", () => {
        hidePop();
        // the side panel explains it and takes follow-up questions; it can save the answer as a note
        call("panel", { req: { quote: sel.text, context: sel.context, ...sel.around, url: pageUrl(), title: document.title, pageText: pageText() } })
          .then((r) => r.ok || toast(r.error || "Could not open the side panel"));
      }));
    pop.children[pop.children.length - 2].title = "Translate and keep the translation as a note";
    pop.lastChild.title = "Explain it in the side panel, and ask more about this page";
    place(pop, sel.rect);
  };
  const showHlPop = (it, rect) => {
    pop.replaceChildren(...dots(it.color, (c) => { hidePop(); edit({ action: "update", id: it.id, color: c }); }),
      Object.assign(document.createElement("span"), { className: "sep" }),
      button(it.note?.trim() ? "Edit note" : "Note", () => { hidePop(); openEditor(it, rect); }),
      button("Delete", () => { hidePop(); openId = null; edit({ action: "delete", id: it.id }); }, "btn del"));
    place(pop, rect, !!it.note?.trim());  // below, so it does not cover the note above
  };

  let editing = null;
  const openEditor = (it, rect, sel = null) => {
    editing = { it, sel }; ta.value = it?.note || "";
    place(ed, rect, true); ta.focus();
  };
  const closeEditor = () => { ed.hidden = true; editing = null; };
  ed.querySelector(".cancel").onclick = closeEditor;
  ed.querySelector(".save").onclick = async () => {
    const { it, sel } = editing || {}; const note = ta.value.trim(); closeEditor();
    if (it) { openId = it.id; await edit({ action: "update", id: it.id, note }); }
    else if (sel) await add(sel, "yellow", note);
  };
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) ed.querySelector(".save").click();
    if (e.key === "Escape") closeEditor();
    e.stopPropagation();
  });
  // clicks inside our UI must not clear the page selection or reach the page
  for (const t of ["mousedown", "mouseup", "click", "keydown", "keyup"]) host.addEventListener(t, (e) => e.stopPropagation());
  pop.addEventListener("mousedown", (e) => e.preventDefault());

  const pageText = () => (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").slice(0, 40000);
  // the side panel asks what this page is, and tells it to show a note it just saved
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m?.type === "bx-page") reply({ url: pageUrl(), title: document.title, pageText: pageText() });
    if (m?.type === "bx-reload") load();
  });

  // ---------------------------------------------------------------- page events
  const inEditable = (n) => { const el = n?.nodeType === 1 ? n : n?.parentElement; return !!el?.closest("input,textarea,select,[contenteditable=''],[contenteditable=true]"); };
  document.addEventListener("mouseup", (e) => {
    if (!enabled || e.button !== 0 || e.composedPath().includes(host)) return;
    setTimeout(() => {
      const s = getSelection(), text = s?.rangeCount ? s.toString().trim() : "";
      if (text && !inEditable(s.anchorNode)) {
        const r = s.getRangeAt(0);
        return showSelPop({ text: text.slice(0, 3000), rect: r.getBoundingClientRect(), around: around(r), context: contextOf(r, text) });
      }
      hidePop();
      const at = document.caretRangeFromPoint?.(e.clientX, e.clientY);
      const hit = at && marks.find(([, r]) => { try { return r.comparePoint(at.startContainer, at.startOffset) === 0; } catch (_) { return false; } });
      const was = openId; openId = hit ? hit[0].id : null;
      if (was !== openId) drawNote();
      if (hit) showHlPop(hit[0], hit[1].getBoundingClientRect());
    }, 10);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { hidePop(); closeEditor(); } });
  addEventListener("scroll", hidePop, { passive: true, capture: true });
  let t1; addEventListener("resize", () => { clearTimeout(t1); t1 = setTimeout(draw, 200); });
  // pages that build or change their content with scripts: find the highlights again
  let t2; new MutationObserver((ms) => {
    if (!items.length || ms.every((m) => host.contains(m.target))) return;
    clearTimeout(t2); t2 = setTimeout(draw, 700);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  let loadedFor = null;
  const load = async () => {
    loadedFor = pageUrl();
    const r = await call("load", { url: loadedFor });
    items = r.ok ? r.data.items || [] : []; openId = null; draw();
  };
  setInterval(() => { if (pageUrl() !== loadedFor) load(); }, 1000);  // single-page sites change URL without reloading
  chrome.storage.sync.get({ annotate: true }, (c) => { enabled = c.annotate; });
  chrome.storage.onChanged.addListener((ch) => { if (ch.annotate) { enabled = ch.annotate.newValue; if (!enabled) hidePop(); } });
  load();
})();
