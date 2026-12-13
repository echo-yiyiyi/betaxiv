// betaXiv on the phone. It talks to the same betaXiv server as the desktop reader (through Tailscale), so the
// library, highlights, notes and chats are the same ones: nothing is copied, so there is nothing to sync.
pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const api = {
  get: (u) => fetch(u, { cache: "no-store" }).then((r) => r.json()),
  post: (u, b) => fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b || {}) }).then((r) => r.json()),
};
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const authorsShort = (a = []) => (a.length > 3 ? a.slice(0, 2).join(", ") + `, +${a.length - 2}` : a.join(", "));
const HL = { yellow: "#f7d64a", green: "#7ed99b", blue: "#7cb8f5", pink: "#f59ac0" };
const STATUS = { "to-read": "To read", reading: "Reading", read: "Read" };
const ICON = {
  back: '<svg viewBox="0 0 24 24"><path d="M15.4 5.4 14 4l-8 8 8 8 1.4-1.4L8.8 12z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3.5 14.6 9l6 .6-4.5 4 1.3 5.9L12 16.4l-5.4 3.1 1.3-5.9-4.5-4 6-.6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  starOn: '<svg viewBox="0 0 24 24"><path d="M12 3.5 14.6 9l6 .6-4.5 4 1.3 5.9L12 16.4l-5.4 3.1 1.3-5.9-4.5-4 6-.6z"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M12 4l7 7-1.4 1.4L13 7.8V20h-2V7.8l-4.6 4.6L5 11z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><path d="M10.5 3a7.5 7.5 0 0 1 5.9 12.1l4.3 4.3-1.4 1.4-4.3-4.3A7.5 7.5 0 1 1 10.5 3Zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z"/></svg>',
};
const S = { papers: null, folders: [], rec: null, feed: localStorage.feed || "foryou", lib: { folder: "", status: "" },
  paper: null, tab: "abs", panes: {}, pdf: null, r: null, sel: null, quote: null, busy: false, ctl: null, editIdx: null };

let toastT;
function toast(msg, ms = 2400) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden"); t.onclick = null;
  clearTimeout(toastT); if (ms) toastT = setTimeout(() => t.classList.add("hidden"), ms);
}
const view = $("#view"), top_ = $("#top");

// keep the app from zooming as a whole (the PDF has its own pinch zoom) and from double-tap zooming
document.addEventListener("gesturestart", (e) => { if (!e.target.closest?.(".reader")) e.preventDefault(); });
document.addEventListener("dblclick", (e) => e.preventDefault(), { passive: false });

/* ================================================================ router */
async function route() {
  const h = location.hash || "#/";
  closeSheet();
  const m = h.match(/^#\/p\/([^/?]+)(?:\/(\w+))?/);
  if (m) return openPaper(decodeURIComponent(m[1]), m[2] || "abs");
  leavePaper(); S.fromList = true;
  const tab = h.startsWith("#/library") ? "library" : h.startsWith("#/search") ? "search" : "explore";
  $$("#tabbar a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  if (tab === "library") return renderLibrary();
  if (tab === "search") return renderSearch();
  return renderExplore();
}
window.addEventListener("hashchange", route);

async function loadLibrary(force) {
  if (!S.papers || force) [S.papers, S.folders] = await Promise.all([api.get("/api/papers"), api.get("/api/folders")]);
}

/* ================================================================ lists */
function card(p, { abs = true } = {}) {
  return `<a class="card" href="#/p/${encodeURIComponent(p.id)}">
    <div class="meta">${p.status ? `<span class="tag">${STATUS[p.status]}</span>` : ""}${p.primary ? `<span class="tag prim">${esc(p.primary)}</span>` : ""}<span>${fmtDate(p.published)}</span>${p.source === "discover" ? "<span>· New from arXiv</span>" : ""}</div>
    <h2>${esc(p.title)}</h2>
    <div class="au">${esc(authorsShort(p.authors))}</div>
    ${abs && p.abstract ? `<div class="abs">${esc(p.abstract)}</div>` : ""}
    ${p.rec?.because ? `<div class="why">✨ Similar to ${esc(p.rec.because.title)}</div>` : ""}
    <div class="row">${(p.folders || []).slice(0, 2).map((f) => `<span class="fchip">${esc(f)}</span>`).join("")}<span class="sp"></span>
      <button class="mini ${p.bookmarked ? "on" : ""}" data-bm="${esc(p.id)}">${p.bookmarked ? "★ Saved" : "☆ Save"}</button></div>
  </a>`;
}
// Save buttons inside cards (the card itself is a link)
view.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-bm]"); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const id = b.dataset.bm;
  const r = await api.post(`/api/paper/${encodeURIComponent(id)}/bookmark`);
  for (const list of [S.papers, S.rec?.items]) list?.filter((x) => x.id === id).forEach((x) => Object.assign(x, r));
  b.classList.toggle("on", !!r.bookmarked); b.textContent = r.bookmarked ? "★ Saved" : "☆ Save";
  S.papers = null;  // the library changed
  if (r.bookmarked) organize(r);
});

function listTop(title) {
  top_.innerHTML = `<div class="bar"><div class="brand"><span class="logo">β</span><b>${title}</b></div><span style="flex:1"></span>
    <a class="icon-btn" href="#/search" aria-label="Search">${ICON.search}</a></div>`;
}

async function renderExplore() {
  listTop("betaXiv");
  const f = S.feed;
  view.innerHTML = `<div class="chips">${[["foryou", "✨ For You"], ["hot", "🔥 Hot"], ["new", "New"]].map(([k, v]) => `<button class="chip ${f === k ? "on" : ""}" data-f="${k}">${v}</button>`).join("")}</div>
    <div class="list" id="list"><div class="empty">Loading…</div></div>`;
  $$("[data-f]").forEach((b) => (b.onclick = () => { S.feed = localStorage.feed = b.dataset.f; renderExplore(); }));
  await loadLibrary(true);
  let list;
  if (f === "foryou") {
    S.rec = await api.get("/api/recommend").catch(() => null);
    list = S.rec && !S.rec.cold ? S.rec.items : null;
    if (!list) $("#list").insertAdjacentHTML("beforebegin", `<div class="muted" style="padding:4px 16px;font-size:13px">Save or read a few papers and For You will learn what you like. Until then, here is what is hot.</div>`);
  }
  if (!list) list = [...S.papers].sort(f === "new" ? (a, b) => b.published.localeCompare(a.published) : (a, b) => (b.hot || 0) - (a.hot || 0));
  $("#list").innerHTML = list.length ? list.slice(0, 80).map((p) => card(p)).join("") : `<div class="empty">No papers yet. Add some on your Mac.</div>`;
}

async function renderLibrary() {
  listTop("Library");
  await loadLibrary(true);
  const { folder, status } = S.lib;
  const n = (fn) => S.papers.filter(fn).length;
  view.innerHTML = `<div class="chips">
      <button class="chip ${!folder && !status ? "on" : ""}" data-lf="">All ${S.papers.length}</button>
      ${Object.entries(STATUS).map(([k, v]) => `<button class="chip ${status === k ? "on" : ""}" data-ls="${k}">${v} ${n((p) => p.status === k)}</button>`).join("")}
    </div>
    <div class="chips" style="padding-top:2px">${S.folders.map((x) => `<button class="chip ${folder === x ? "on" : ""}" data-lf="${esc(x)}">📁 ${esc(x)} ${n((p) => (p.folders || []).includes(x))}</button>`).join("")}</div>
    <div class="list" id="list"></div>`;
  $$("[data-lf]").forEach((b) => (b.onclick = () => { S.lib = { folder: b.dataset.lf, status: "" }; renderLibrary(); }));
  $$("[data-ls]").forEach((b) => (b.onclick = () => { S.lib = { folder: "", status: status === b.dataset.ls ? "" : b.dataset.ls }; renderLibrary(); }));
  let list = S.papers;
  if (folder) list = list.filter((p) => (p.folders || []).includes(folder));
  if (status) list = list.filter((p) => p.status === status);
  list = [...list].sort((a, b) => (b.opened_at || b.added_at || 0) - (a.opened_at || a.added_at || 0));
  $("#list").innerHTML = list.length ? list.map((p) => card(p, { abs: false })).join("") : `<div class="empty">Nothing here yet.</div>`;
}

/* ================================================================ search */
// every word must appear (any order; accents, case and punctuation ignored; a prefix or one typo in a long title word
// is fine; words like "technical report" may be missing). Titles you do not have yet come from arXiv below.
const normQ = (s) => (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const GENERIC_Q = new Set("paper report technical tech survey study model models approach towards toward new novel using based method a an and the of for in on to with via".split(" "));
const near = (a, b) => {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
};
function matchScore(p, words, phrase) {
  const title = normQ(p.title), tw = title.split(" "), glued = title.replace(/ /g, "");
  const rest = normQ((p.abstract || "") + " " + (p.authors || []).join(" ") + " " + p.id + " " + (p.folders || []).join(" "));
  let score = 0;
  for (const w of words) {
    if (tw.some((x) => x.startsWith(w)) || (w.length >= 3 && glued.includes(w))) score += 3;
    else if (w.length >= 5 && tw.some((x) => near(x, w))) score += 2;
    else if (rest.includes(w)) score += 1;
    else if (!GENERIC_Q.has(w)) return 0;
  }
  return score && score + (title.includes(phrase) ? 3 : 0);
}
let searchT = 0, searchQ = "";
async function renderSearch() {
  top_.innerHTML = `<div class="bar"><h1>Search</h1></div>`;
  view.innerHTML = `<div class="search-box">${ICON.search}<input id="q" type="search" placeholder="Title, author, words, or an arXiv ID" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <div id="results"></div>`;
  const q = $("#q"); q.value = searchQ;
  await loadLibrary();
  const draw = () => {
    const raw = q.value.trim(); searchQ = q.value;
    const idm = raw.match(/(\d{4}\.\d{4,5})(v\d+)?/);
    if (!raw) { $("#results").innerHTML = `<div class="empty">Search your library, and arXiv by title.</div>`; return; }
    const phrase = normQ(raw), words = phrase.split(" ").filter(Boolean);
    const pool = [...S.papers, ...(S.rec?.items || []).filter((x) => !S.papers.some((y) => y.id === x.id))];
    const sc = new Map(pool.map((p) => [p, matchScore(p, words, phrase)]));
    const mine = pool.filter((p) => sc.get(p) > 0).sort((a, b) => sc.get(b) - sc.get(a)).slice(0, 40);
    $("#results").innerHTML = (idm ? `<div class="list"><a class="card" href="#/p/${idm[1]}"><h2>Open arXiv:${idm[1]}</h2></a></div>` : "")
      + `<div class="sec-h">Your papers</div><div class="list">${mine.map((p) => card(p, { abs: false })).join("") || `<div class="muted" style="font-size:14px">No match in your library.</div>`}</div>`
      + `<div class="sec-h">From arXiv</div><div style="padding:0 14px 30px" id="ax"><div class="muted" style="font-size:14px">${raw.length >= 4 && !idm ? "Searching…" : "Type a few words of a title."}</div></div>`;
    clearTimeout(searchT);
    if (raw.length >= 4 && !idm) searchT = setTimeout(async () => {
      const r = await api.get("/api/search?q=" + encodeURIComponent(raw)).catch(() => null);
      if (q.value.trim() !== raw || !$("#ax")) return;
      const items = Array.isArray(r) ? r.filter((x) => !mine.some((y) => y.id === x.id)) : [];
      $("#ax").innerHTML = !Array.isArray(r) ? `<div class="muted">arXiv did not answer.</div>`
        : items.length ? items.map((p) => `<a class="ax-item" href="#/p/${p.id}"><b>${esc(p.title)}</b><span>${esc(authorsShort(p.authors))} · ${fmtDate(p.published)} · ${p.id}</span></a>`).join("")
        : `<div class="muted" style="font-size:14px">No other arXiv titles match.</div>`;
    }, 600);
  };
  q.oninput = draw;
  q.onkeydown = (e) => { if (e.key === "Enter") q.blur(); };
  draw();
  if (!searchQ) setTimeout(() => q.focus(), 50);
}

/* ================================================================ organize: folders and reading status */
function openSheet(html) {
  $("#sheet").innerHTML = `<div class="grab"></div>` + html;
  $("#sheet").classList.remove("hidden"); $("#sheet-bg").classList.remove("hidden");
  return $("#sheet");
}
function closeSheet() { $("#sheet").classList.add("hidden"); $("#sheet-bg").classList.add("hidden"); }
$("#sheet-bg").onclick = closeSheet;

async function organize(p) {
  if (!S.folders.length) S.folders = await api.get("/api/folders");
  const draw = () => {
    const sh = openSheet(`<h3>${esc(p.title)}</h3>
      <div class="sec-h" style="padding:6px 0 2px">Reading status</div>
      ${Object.entries(STATUS).map(([k, v]) => `<button class="opt" data-st="${k}">${v}${p.status === k ? '<span class="ck">✓</span>' : ""}</button>`).join("")}
      <div class="sec-h" style="padding:14px 0 2px">Folders</div>
      ${S.folders.map((f) => `<button class="opt" data-fo="${esc(f)}">📁 ${esc(f)}${(p.folders || []).includes(f) ? '<span class="ck">✓</span>' : ""}</button>`).join("")}
      <button class="opt" data-new style="color:var(--accent)">＋ New folder</button>
      <div class="row"><button class="big ${p.bookmarked ? "" : "primary"}" data-bmt>${p.bookmarked ? "Remove from library" : "Save to library"}</button><button class="big" data-x>Done</button></div>`);
    const meta = async (patch) => { Object.assign(p, await api.post(`/api/paper/${encodeURIComponent(p.id)}/meta`, patch)); S.papers = null; draw(); syncPaperBar(); };
    $$("[data-st]", sh).forEach((b) => (b.onclick = () => meta({ status: p.status === b.dataset.st ? "" : b.dataset.st })));
    $$("[data-fo]", sh).forEach((b) => (b.onclick = () => {
      const f = b.dataset.fo, fs = new Set(p.folders || []);
      fs.has(f) ? fs.delete(f) : fs.add(f); meta({ folders: [...fs] });
    }));
    $("[data-new]", sh).onclick = async () => {
      const name = (prompt("New folder name") || "").trim(); if (!name) return;
      S.folders = await api.post("/api/folders", { action: "create", name });
      meta({ folders: [...new Set([...(p.folders || []), name])] });
    };
    $("[data-bmt]", sh).onclick = async () => { Object.assign(p, await api.post(`/api/paper/${encodeURIComponent(p.id)}/bookmark`)); S.papers = null; draw(); syncPaperBar(); };
    $("[data-x]", sh).onclick = closeSheet;
  };
  draw();
}

/* ================================================================ a paper */
const TABS = [["abs", "Abstract"], ["pdf", "Paper"], ["blog", "Overview"], ["chat", "Chat"], ["notes", "Notes"]];
function leavePaper() {
  if (!S.paper) return;
  document.body.classList.remove("paper");
  savePosition(true);
  S.paper = null; S.panes = {}; S.r?.io?.disconnect(); S.r = null; S.quote = null; S.editIdx = null; clearSel();
}
async function openPaper(id, tab) {
  document.body.classList.add("paper");
  if (S.paper?.id !== id) {
    leavePaper(); document.body.classList.add("paper");
    top_.innerHTML = `<div class="bar"><button class="icon-btn" id="back">${ICON.back}</button><h1>Loading…</h1></div>`;
    $("#back").onclick = goBack;
    view.innerHTML = `<div class="empty">Loading…</div>`;
    const p = await api.get(`/api/paper/${encodeURIComponent(id)}`).catch(() => null);
    if (!p || p.error) { view.innerHTML = `<div class="empty">Could not open this paper${p?.error ? `: ${esc(p.error)}` : ""}.</div>`; return; }
    S.paper = p; S.papers = null;
    top_.innerHTML = `<div class="bar"><button class="icon-btn" id="back" aria-label="Back">${ICON.back}</button><h1>${esc(p.title)}</h1>
        <button class="icon-btn" id="pbm" aria-label="Save"></button><button class="icon-btn" id="porg" aria-label="Folders">${ICON.more}</button></div>
      <div class="ptabs">${TABS.map(([k, v]) => `<button data-t="${k}">${v}<span class="badge" data-badge="${k}"></span></button>`).join("")}</div>`;
    $("#back").onclick = goBack;
    $("#porg").onclick = () => organize(S.paper);
    $("#pbm").onclick = async () => { Object.assign(S.paper, await api.post(`/api/paper/${encodeURIComponent(id)}/bookmark`)); syncPaperBar(); if (S.paper.bookmarked) organize(S.paper); };
    $$(".ptabs [data-t]").forEach((b) => (b.onclick = () => showTab(b.dataset.t)));
    view.innerHTML = "";
    syncPaperBar();
  }
  showTab(tab, true);
}
// back to the list you came from; opened straight into a paper (a link, the home screen), go to Explore
function goBack() { if (S.fromList) history.back(); else location.hash = "#/"; }
function syncPaperBar() {
  const p = S.paper; if (!p) return;
  const b = $("#pbm"); if (b) { b.innerHTML = p.bookmarked ? ICON.starOn : ICON.star; b.classList.toggle("on", !!p.bookmarked); }
  const nChat = (p.chat?.messages || []).filter((m) => m.role === "user").length, nNotes = (p.annotations || []).length;
  const set = (k, n) => { const el = $(`[data-badge="${k}"]`); if (el) el.textContent = n ? n : ""; };
  set("chat", nChat); set("notes", nNotes);
}
function showTab(tab, fromRoute) {
  if (!TABS.some(([k]) => k === tab)) tab = "abs";
  S.tab = tab;
  if (!fromRoute) history.replaceState(null, "", `#/p/${encodeURIComponent(S.paper.id)}/${tab}`);
  $$(".ptabs [data-t]").forEach((b) => b.classList.toggle("on", b.dataset.t === tab));
  $(".ptabs [data-t].on")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  if (tab !== "pdf") clearSel();
  for (const [k, el] of Object.entries(S.panes)) el.classList.toggle("hidden", k !== tab);
  if (!S.panes[tab]) {
    const el = document.createElement("div"); el.className = "pane"; view.appendChild(el); S.panes[tab] = el;
    ({ abs: paneAbs, pdf: paneReader, blog: paneBlog, chat: paneChat, notes: paneNotes })[tab](el);
  } else if (tab === "notes") paneNotes(S.panes.notes);
}

function paneAbs(el) {
  const p = S.paper;
  el.innerHTML = `<div class="abs-view">
    <h2>${esc(p.title)}</h2>
    <div class="au">${esc((p.authors || []).join(", "))}</div>
    <div class="meta">${p.primary ? `<span class="tag prim">${esc(p.primary)}</span>` : ""}<span>${fmtDate(p.published)}</span><span>· ${p.local ? "Your upload" : "arXiv:" + esc(p.id)}</span>${p.status ? `<span class="tag">${STATUS[p.status]}</span>` : ""}</div>
    <div class="acts"><button class="big primary" data-go="pdf">${resumable(p) ? `Continue · p.${p.position.page}` : "Read"}</button><button class="big" data-go="blog">Overview</button><button class="big" data-go="chat">Ask AI</button></div>
    <div class="abs">${esc(p.abstract || "")}</div>
    ${(p.folders || []).length ? `<div class="fchips">${p.folders.map((f) => `<span class="fchip">📁 ${esc(f)}</span>`).join("")}</div>` : ""}
    ${p.local ? "" : `<p style="margin-top:22px"><a href="https://arxiv.org/abs/${esc(p.id)}" target="_blank" rel="noopener">View on arXiv ↗</a></p>`}
  </div>`;
  $$("[data-go]", el).forEach((b) => (b.onclick = () => showTab(b.dataset.go)));
}

/* ================================================================ PDF reader */
async function pdfDoc() {
  const p = S.paper;
  if (S.pdf?.pid === p.id) return S.pdf.doc;
  // fetch only the parts of the file the pages on screen need (whole PDFs are slow over a relayed connection)
  const doc = await pdfjsLib.getDocument({ url: `/api/pdf/${encodeURIComponent(p.id)}`, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144 }).promise;
  if (S.paper !== p) throw new Error("left");
  S.pdf = { pid: p.id, doc, texts: null };
  return doc;
}
async function paneReader(el) {
  el.innerHTML = `<div class="reader"><div class="pages"><div class="empty">Opening the PDF…</div></div></div>
    <div class="rtools"><button data-z="-1" aria-label="Zoom out">−</button><button class="pg" id="pg">…</button><button data-z="1" aria-label="Zoom in">+</button></div>`;
  let doc;
  try { doc = await pdfDoc(); } catch (e) { if (e.message !== "left") $(".pages", el).innerHTML = `<div class="empty">Could not open the PDF.</div>`; return; }
  const unit = (await doc.getPage(1)).getViewport({ scale: 1 });
  const reader = $(".reader", el), pages = $(".pages", el);
  S.r = { el, reader, pages, doc, unit, zoom: 1, scale: 1, io: null };
  layout(1);
  reader.addEventListener("scroll", () => { requestAnimationFrame(updatePageNum); savePositionSoon(); }, { passive: true });
  $$("[data-z]", el).forEach((b) => (b.onclick = () => setZoom(S.r.zoom * (b.dataset.z > 0 ? 1.35 : 1 / 1.35))));
  // tap the page number to type one (with the number pad); Done or Return jumps there
  $("#pg").onclick = () => {
    const b = $("#pg"), i = document.createElement("input");
    Object.assign(i, { type: "number", inputMode: "numeric", pattern: "[0-9]*", min: 1, max: doc.numPages, value: curPage(), className: "pgin" });
    i.setAttribute("aria-label", `Go to page (1–${doc.numPages})`);
    const of = document.createElement("span"); of.className = "pgof"; of.textContent = `/ ${doc.numPages}`;
    b.hidden = true; b.after(i, of); i.focus(); i.select();
    let go = true;
    i.onkeydown = (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); go = e.key === "Enter"; i.blur(); } };
    i.onblur = () => {
      const n = parseInt(i.value, 10);
      i.remove(); of.remove(); b.hidden = false; updatePageNum();
      if (go && n >= 1 && n <= doc.numPages) scrollToPage(n);
    };
  };
  // pinch to zoom (iOS gesture events): scale the pages while pinching, then lay them out sharp at the new size
  let g = null;
  reader.addEventListener("gesturestart", (e) => { e.preventDefault(); g = { z: S.r.zoom, page: curPage() }; pages.style.transformOrigin = `${e.clientX ?? reader.clientWidth / 2}px ${reader.scrollTop + reader.clientHeight / 2}px`; });
  reader.addEventListener("gesturechange", (e) => { if (!g) return; e.preventDefault(); pages.style.transform = `scale(${Math.max(.5, Math.min(4, e.scale))})`; });
  reader.addEventListener("gestureend", (e) => { if (!g) return; e.preventDefault(); pages.style.transform = ""; setZoom(g.z * e.scale, g.page); g = null; });
  wireSelection(reader);
  if (S.pendingJump) { const j = S.pendingJump; S.pendingJump = null; jumpTo(j.page, j.q, j.aid); } else resumeReading();
}

/* Where you left off: kept on the server, so the phone and the Mac pick up from the same place. */
const resumable = (p) => !!p?.position && (p.position.page > 1 || p.position.frac > 0.05);
function readingPosition() {
  const r = S.r; if (!r) return null;
  const y = r.reader.scrollTop + 8; let at = null;
  for (const pg of r.pages.children) { if (pg.offsetTop <= y) at = pg; else break; }
  if (!at || !at.dataset.n) return null;
  return { page: +at.dataset.n, frac: Math.max(0, Math.min(1, (y - at.offsetTop) / at.offsetHeight)) };
}
let posT = null;
function savePosition(beacon) {
  clearTimeout(posT);
  const p = S.paper, pos = readingPosition(); if (!p || !pos || S.resuming) return;
  const last = p.position;
  if (last && last.page === pos.page && Math.abs(last.frac - pos.frac) < 0.02) return;
  p.position = pos;
  fetch(`/api/paper/${encodeURIComponent(p.id)}/position`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(pos), keepalive: !!beacon }).catch(() => {});
}
function savePositionSoon() { if (S.resuming) return; clearTimeout(posT); posT = setTimeout(savePosition, 1500); }
document.addEventListener("visibilitychange", () => { if (document.hidden) savePosition(true); });
addEventListener("pagehide", () => savePosition(true));
function resumeReading() {
  const r = S.r, pos = S.paper?.position; if (!r || !resumable(S.paper)) return;
  const pg = $(`.page[data-n="${pos.page}"]`, r.pages); if (!pg) return;
  S.resuming = true;  // the jump itself is not a new position
  r.reader.scrollTop = pg.offsetTop + pos.frac * pg.offsetHeight - 8;
  setTimeout(() => (S.resuming = false), 400);
  toast(`Resumed at page ${pos.page} · tap here to start over`, 5000);
  $("#toast").onclick = () => { $("#toast").classList.add("hidden"); scrollToPage(1, true); };
}
function layout(zoom, keepPage) {
  const r = S.r, { reader, pages, doc, unit } = r;
  const page = keepPage || (r.pages.children.length > 1 ? curPage() : 1);
  r.zoom = zoom; r.scale = ((reader.clientWidth - 16) * zoom) / unit.width;
  const w = unit.width * r.scale, h = unit.height * r.scale;
  r.io?.disconnect(); clearSel();
  pages.innerHTML = Array.from({ length: doc.numPages }, (_, i) => `<div class="page" data-n="${i + 1}" style="width:${w}px;height:${h}px"><div class="pnum">${i + 1}</div></div>`).join("");
  r.io = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) renderPage(en.target); }), { root: reader, rootMargin: "900px 0px" });
  $$(".page", pages).forEach((p) => r.io.observe(p));
  if (page > 1) scrollToPage(page, true);
  updatePageNum();
}
function setZoom(z, keepPage) {
  z = Math.max(1, Math.min(3.5, z));
  if (Math.abs(z - S.r.zoom) < 0.02) return;
  const page = keepPage || curPage();
  layout(z, page);
}
function curPage() {
  const r = S.r; if (!r) return 1;
  const y = r.reader.scrollTop + r.reader.clientHeight / 3;
  let n = 1;
  for (const p of r.pages.children) { if (p.offsetTop <= y) n = +p.dataset.n || n; else break; }
  return n;
}
function updatePageNum() { const r = S.r; if (r && $("#pg")) $("#pg").textContent = `${curPage()} / ${r.doc.numPages}`; }
function scrollToPage(n, instant) {
  const p = $(`.page[data-n="${n}"]`, S.r.pages); if (!p) return;
  // a long smooth scroll is cut short while pages render on the way, so far jumps are instant
  const far = Math.abs(n - curPage()) > 2;
  S.r.reader.scrollTo({ top: p.offsetTop - 8, behavior: instant || far ? "auto" : "smooth" });
}
async function renderPage(el) {
  const r = S.r; if (!r || el.dataset.st) return;
  el.dataset.st = "1";
  const scale = r.scale, n = +el.dataset.n;
  const page = await r.doc.getPage(n);
  // every page fits the width, also when its size differs from the first (a scanned cover, an appendix)
  const vp = page.getViewport({ scale: (scale * r.unit.width) / page.getViewport({ scale: 1 }).width });
  // keep each canvas within what iOS allows (and memory small): at most ~5 million pixels
  let ratio = Math.min(window.devicePixelRatio || 1, 3);
  if (vp.width * vp.height * ratio * ratio > 5e6) ratio = Math.sqrt(5e6 / (vp.width * vp.height));
  const c = document.createElement("canvas");
  c.width = Math.floor(vp.width * ratio); c.height = Math.floor(vp.height * ratio);
  c.style.width = vp.width + "px"; c.style.height = vp.height + "px";
  await page.render({ canvasContext: c.getContext("2d"), viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null }).promise;
  if (S.r !== r || r.scale !== scale || !el.isConnected) return;
  el.style.width = vp.width + "px"; el.style.height = vp.height + "px";
  if (S.tsel?.pageEl === el) clearSel();
  el.innerHTML = ""; el.appendChild(c);
  const tl = document.createElement("div"); tl.className = "textLayer";
  tl.style.width = vp.width + "px"; tl.style.height = vp.height + "px"; tl.style.setProperty("--scale-factor", vp.scale);
  el.appendChild(tl);
  await pdfjsLib.renderTextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp, textDivs: [] }).promise;
  tl.dataset.ready = "1";
  drawHighlights(el);
  freeFarPages(n);
}
// iOS reloads a page that keeps too many canvases: drop the ones far from where you are reading
function freeFarPages(n) {
  const done = $$(".page[data-st]", S.r.pages);
  if (done.length <= 12) return;
  for (const p of done) if (Math.abs(+p.dataset.n - n) > 6) { p.innerHTML = `<div class="pnum">${p.dataset.n}</div>`; delete p.dataset.st; S.r.io.unobserve(p); S.r.io.observe(p); }
}
function drawHighlights(el) {
  const n = +el.dataset.n;
  $$(".hl", el).forEach((h) => h.remove());
  for (const a of S.paper.annotations || []) {
    if (a.page !== n) continue;
    for (const [x, y, w, h] of a.rects || []) {
      const d = document.createElement("div");
      d.className = `hl ${a.color || "yellow"}${a.note?.trim() ? " noted" : ""}`; d.dataset.aid = a.id;
      d.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`;
      el.appendChild(d);
    }
  }
}
function redrawHighlights() { if (S.r) $$(".page[data-st]", S.r.pages).forEach(drawHighlights); }
async function jumpTo(page, q, aid) {
  if (S.tab !== "pdf") showTab("pdf");
  if (!S.r) { S.pendingJump = { page, q, aid }; return; }
  scrollToPage(page);
  if (aid) setTimeout(() => $$(`.hl[data-aid="${aid}"]`, S.r.pages).forEach((h) => { h.classList.remove("flash"); void h.offsetWidth; h.classList.add("flash"); }), 600);
  if (q) markQuote(page, q);
}
// find a cited quote in the page's text and mark it for a few seconds
async function markQuote(page, q) {
  const norm = (s) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
  for (let i = 0; i < 40; i++) {
    const tl = $(`.page[data-n="${page}"] .textLayer[data-ready]`, S.r?.pages || document);
    if (tl) {
      const spans = $$("span", tl); let s = ""; const owner = [];
      spans.forEach((sp, k) => { const t = norm(sp.textContent); s += t; for (let j = 0; j < t.length; j++) owner.push(k); });
      const n = norm(q); let at = -1, len = 0;
      for (const cand of [n, n.slice(0, 40), n.slice(-40)]) { if (cand.length >= 6 && (at = s.indexOf(cand)) >= 0) { len = cand.length; break; } }
      if (at < 0) return;
      const hit = spans.slice(owner[at], owner[at + len - 1] + 1);
      hit.forEach((x) => x.classList.add("flash"));
      const top = hit[0].getBoundingClientRect().top - S.r.reader.getBoundingClientRect().top + S.r.reader.scrollTop - S.r.reader.clientHeight / 3;
      S.r.reader.scrollTo({ top, behavior: "smooth" });
      setTimeout(() => hit.forEach((x) => x.classList.remove("flash")), 5000);
      return;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

/* ---------------- selecting text: our own selection, not iOS's (its menu covers the toolbar, and in a PDF text
   layer its long press often grabs a whole line or nothing). Tap a word to select it, drag the handles to change
   the selection, or long-press and drag. A position is {si, off}: a character in the page's text-layer spans. */
const WORDCH = /[\p{L}\p{N}_'’]/u;
const tlSpans = (pageEl) => $$(".textLayer span", pageEl).filter((s) => s.firstChild?.nodeType === 3 && s.firstChild.length);
const cmpPos = (p, q) => p.si - q.si || p.off - q.off;
function charBox(node, i) { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1); return r.getBoundingClientRect(); }
// the character under (x, y) on a page; loose: the nearest one, for dragging past the end of a line
function hitChar(pageEl, x, y, loose) {
  if (!$(".textLayer[data-ready]", pageEl)) return null;
  // a fingertip is larger than a line of small print (scanned books): take the nearest word within a finger's reach
  const spans = tlSpans(pageEl); let best = -1, bd = loose ? 1e9 : 30;
  spans.forEach((sp, si) => {
    if (!loose && !sp.textContent.trim()) return;  // OCR text has a span for each space
    const r = sp.getBoundingClientRect();
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0, dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const d = dy * 2 + dx;  // prefer the line you touched
    if (d < bd) { bd = d; best = si; }
  });
  if (best < 0) return null;
  const t = spans[best].firstChild; let off = 0, bdx = Infinity;
  for (let i = 0; i < t.length; i++) {
    if (!loose && /\s/.test(t.data[i])) continue;
    const r = charBox(t, i), dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    if (dx < bdx) { bdx = dx; off = i; if (!dx) break; }
  }
  return { si: best, off };
}
function wordAround(pageEl, h) {
  const t = tlSpans(pageEl)[h.si].textContent; let s = h.off, e = h.off;
  // a hyphen between letters joins a word (Mixture-of-Experts, 1M-token)
  const inWord = (i) => WORDCH.test(t[i] || "") || (/[-‐]/.test(t[i] || "") && WORDCH.test(t[i - 1] || "") && WORDCH.test(t[i + 1] || ""));
  for (let k = 1; k <= 3 && !inWord(s); k++) { if (inWord(h.off - k)) s = e = h.off - k; else if (inWord(h.off + k)) s = e = h.off + k; }  // on punctuation: the word next to it
  if (inWord(s)) { while (s > 0 && inWord(s - 1)) s--; while (e < t.length - 1 && inWord(e + 1)) e++; }
  return { a: { si: h.si, off: s }, b: { si: h.si, off: e } };
}
function selectionRects(pageEl, range) {
  const pr = pageEl.getBoundingClientRect();
  const rects = [...range.getClientRects()]
    .filter((r) => r.width > 1 && r.height > 1 && r.right > pr.left && r.left < pr.right && r.bottom > pr.top && r.top < pr.bottom)
    .map((r) => [(r.left - pr.left) / pr.width, (r.top - pr.top) / pr.height, r.width / pr.width, r.height / pr.height]);
  return rects.filter((a, i) => !rects.some((b, j) => j !== i && b[0] <= a[0] && b[1] <= a[1] && b[0] + b[2] >= a[0] + a[2] && b[1] + b[3] >= a[1] + a[3] && (j < i || b[2] * b[3] > a[2] * a[3])));
}
function setSel(pageEl, p, q) {
  const [a, b] = cmpPos(p, q) <= 0 ? [p, q] : [q, p];
  const spans = tlSpans(pageEl); if (!spans[a.si] || !spans[b.si]) return;
  const range = document.createRange();
  range.setStart(spans[a.si].firstChild, a.off); range.setEnd(spans[b.si].firstChild, b.off + 1);
  let text = "";
  for (let i = a.si; i <= b.si; i++) {
    const t = spans[i].textContent, piece = t.slice(i === a.si ? a.off : 0, i === b.si ? b.off + 1 : t.length);
    if (text && !/\s$/.test(text) && !/^\s/.test(piece)) text += " ";
    text += piece;
  }
  text = text.replace(/\s+/g, " ").trim(); if (!text) return;
  const rects = selectionRects(pageEl, range);
  S.tsel = { pageEl, a, b };
  $$(".tsel, .thandle", S.r?.pages || document).forEach((d) => d.remove());
  for (const [x, y, w, h] of rects) {
    const d = document.createElement("div"); d.className = "tsel";
    d.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`; pageEl.appendChild(d);
  }
  const first = rects.reduce((m, r) => (!m || r[1] < m[1] - 0.004 || (Math.abs(r[1] - m[1]) < 0.004 && r[0] < m[0]) ? r : m), null);
  const last = rects.reduce((m, r) => (!m || r[1] > m[1] + 0.004 || (Math.abs(r[1] - m[1]) < 0.004 && r[0] + r[2] > m[0] + m[2]) ? r : m), null);
  if (first) for (const [end, r] of [["a", first], ["b", last]]) {
    const hd = document.createElement("div"); hd.className = "thandle " + end; hd.dataset.end = end;
    hd.style.cssText = `left:${(end === "a" ? r[0] : r[0] + r[2]) * 100}%;top:${r[1] * 100}%;height:${r[3] * 100}%`;
    pageEl.appendChild(hd);
  }
  // the words around it, so a single word is translated in its sense here
  const all = spans.map((s) => s.textContent).join(" ").replace(/\s+/g, " "), k = all.indexOf(text);
  S.sel = { text: text.slice(0, 1500), page: +pageEl.dataset.n, rects, ctx: k < 0 ? "" : all.slice(Math.max(0, k - 300), k + text.length + 300) };
  showSelbar();
}
function clearSel() {
  S.tsel = null; S.sel = null;
  $$(".tsel, .thandle").forEach((d) => d.remove());
  hideSelbar();
}
// a tap: open the highlight under it, else dismiss the selection, else select the word
function tapAt(x, y, target) {
  const pg = target.closest?.(".page"); if (!pg) return;
  const b = pg.getBoundingClientRect(), fx = (x - b.left) / b.width, fy = (y - b.top) / b.height, pad = 0.006;
  const ann = (S.paper.annotations || []).find((a) => a.page === +pg.dataset.n && (a.rects || []).some(([rx, ry, rw, rh]) => fx >= rx - pad && fx <= rx + rw + pad && fy >= ry - pad && fy <= ry + rh + pad));
  if (ann) { clearSel(); return annotationSheet(ann); }
  if (S.tsel) return clearSel();
  const h = hitChar(pg, x, y);
  if (h) { const w = wordAround(pg, h); setSel(pg, w.a, w.b); }
}
// the magnifier above your finger while you drag (as iOS has): the page and the selection under it, enlarged
const LOUPE = { w: 128, h: 64, zoom: 1.8 };
function showLoupe(x, y) {
  const pageEl = S.tsel?.pageEl, src = pageEl && $("canvas", pageEl);
  let c = $("#loupe");
  if (!src) return hideLoupe();
  if (!c) {
    c = document.createElement("canvas"); c.id = "loupe";
    const d = window.devicePixelRatio || 1; c.width = LOUPE.w * d; c.height = LOUPE.h * d;
    document.body.appendChild(c);
  }
  const d = c.width / LOUPE.w, ctx = c.getContext("2d"), pr = pageEl.getBoundingClientRect();
  const k = src.width / pr.width;  // canvas pixels per screen pixel
  const sw = LOUPE.w / LOUPE.zoom, sh = LOUPE.h / LOUPE.zoom;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, (x - pr.left - sw / 2) * k, (y - pr.top - sh / 2) * k, sw * k, sh * k, 0, 0, c.width, c.height);
  ctx.setTransform(d * LOUPE.zoom, 0, 0, d * LOUPE.zoom, d * (LOUPE.w / 2 - (x - pr.left) * LOUPE.zoom), d * (LOUPE.h / 2 - (y - pr.top) * LOUPE.zoom));
  ctx.fillStyle = "rgba(22, 112, 166, .3)";
  for (const [rx, ry, rw, rh] of S.sel?.rects || []) ctx.fillRect(rx * pr.width, ry * pr.height, rw * pr.width, rh * pr.height);
  ctx.setTransform(d, 0, 0, d, 0, 0);
  ctx.fillStyle = "#1670a6"; ctx.fillRect(LOUPE.w / 2 - 1, LOUPE.h / 2 - 12, 2, 24);  // where your finger is
  c.style.left = Math.max(6, Math.min(innerWidth - LOUPE.w - 6, x - LOUPE.w / 2)) + "px";
  c.style.top = Math.max(6, y - LOUPE.h - 46) + "px";
  c.classList.remove("hidden");
}
function hideLoupe() { $("#loupe")?.classList.add("hidden"); }
function wireSelection(reader) {
  let g = null;  // the gesture in progress
  const at = (x, y) => (S.tsel ? hitChar(S.tsel.pageEl, x, y, true) : null);
  const edgeScroll = (y) => {
    const r = reader.getBoundingClientRect();
    if (y < r.top + 50) reader.scrollTop -= 14; else if (y > r.bottom - 90) reader.scrollTop += 14;
  };
  const drag = (x, y) => {
    edgeScroll(y);
    const h = at(x, y);
    showLoupe(x, y);
    if (!h) return;
    if (g.mode === "long") {  // grow from the word you pressed, a word at a time
      const w = wordAround(S.tsel.pageEl, h);
      cmpPos(w.a, g.word.a) >= 0 ? setSel(S.tsel.pageEl, g.word.a, w.b) : setSel(S.tsel.pageEl, w.a, g.word.b);
    } else {  // a handle moves its end, a character at a time
      const other = g.end === "a" ? S.tsel.b : S.tsel.a;
      setSel(S.tsel.pageEl, h, other);
      if (cmpPos(h, other) > 0) g.end = "b"; else if (cmpPos(h, other) < 0) g.end = "a";
    }
  };
  reader.addEventListener("touchstart", (e) => {
    clearTimeout(g?.timer);
    if (e.touches.length > 1) { g = null; return; }  // pinch
    const p = e.touches[0], hd = e.target.closest(".thandle");
    if (hd && S.tsel) { e.preventDefault(); g = { mode: "handle", end: hd.dataset.end }; return; }
    g = { mode: "maybe", x: p.clientX, y: p.clientY, target: e.target };
    g.timer = setTimeout(() => {
      if (g?.mode !== "maybe") return;
      const pg = g.target.closest?.(".page"), h = pg && hitChar(pg, g.x, g.y);
      if (!h) return;
      g.mode = "long"; g.word = wordAround(pg, h); setSel(pg, g.word.a, g.word.b);
      showLoupe(g.x, g.y); navigator.vibrate?.(8);
    }, 380);
  }, { passive: false });
  reader.addEventListener("touchmove", (e) => {
    if (!g) return;
    const p = e.touches[0];
    if (g.mode === "maybe") { if (Math.hypot(p.clientX - g.x, p.clientY - g.y) > 10) { clearTimeout(g.timer); g.mode = "scroll"; } return; }
    if (g.mode === "long" || g.mode === "handle") { e.preventDefault(); drag(p.clientX, p.clientY); }
  }, { passive: false });
  reader.addEventListener("touchend", (e) => {
    hideLoupe();
    if (!g) return;
    clearTimeout(g.timer);
    if (g.mode === "maybe") { e.preventDefault(); tapAt(g.x, g.y, g.target); }
    else if (g.mode !== "scroll") e.preventDefault();
    g = null;
  }, { passive: false });
  reader.addEventListener("touchcancel", () => { clearTimeout(g?.timer); g = null; hideLoupe(); });
  // with a mouse (the desktop browser): drag to select, click a word or a highlight
  let m = null;
  reader.addEventListener("mousedown", (e) => {
    if (e.button) return;
    const hd = e.target.closest(".thandle");
    m = hd && S.tsel ? { mode: "handle", end: hd.dataset.end } : { mode: "maybe", x: e.clientX, y: e.clientY, target: e.target };
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (!m) return;
    if (m.mode === "maybe" && Math.hypot(e.clientX - m.x, e.clientY - m.y) > 4) {
      const pg = m.target.closest?.(".page"), h = pg && hitChar(pg, m.x, m.y);
      if (!h) { m = null; return; }
      setSel(pg, h, h); m = { mode: "handle", end: "b" };
    }
    if (m.mode === "handle") { g = m; drag(e.clientX, e.clientY); g = null; }
  });
  window.addEventListener("mouseup", (e) => { hideLoupe(); if (m?.mode === "maybe") tapAt(m.x, m.y, m.target); m = null; });
}
function showSelbar() {
  const b = $("#selbar");
  b.innerHTML = Object.entries(HL).map(([c, v]) => `<button class="dot" data-c="${c}" style="background:${v}" aria-label="Highlight ${c}"></button>`).join("")
    + `<span class="sep"></span><button class="t" data-a="note">Note</button><button class="t" data-a="tr">Translate</button><button class="t" data-a="explain">Explain</button><button class="t" data-a="ask">Ask</button>`;
  b.classList.remove("hidden");
}
function hideSelbar() { $("#selbar").classList.add("hidden"); }
async function selAction(btn) {
  const s = S.sel; if (!s) return;
  const clear = clearSel;
  if (btn.dataset.c) { await addHighlight(s, btn.dataset.c); clear(); return; }
  const a = btn.dataset.a;
  if (a === "explain") {  // straight to an answer in Chat, as Explain does on the Mac
    S.quote = { text: s.text, page: s.page }; clear(); showTab("chat");
    sendChat("Explain this passage in plain terms, including any notation, and how it fits into the paper."); return;
  }
  if (a === "ask") { S.quote = { text: s.text, page: s.page }; clear(); showTab("chat"); drawQuote(); $(".composer textarea")?.focus(); return; }
  if (a === "note") { clear(); annotationSheet(null, s); return; }
  if (a === "tr") {
    clear(); toast("Translating…", 0); S.selBusy = true;
    const r = await api.post("/api/translate", { text: s.text, context: s.ctx, lang: localStorage.translateLang || "Chinese" }).catch(() => ({ error: "betaXiv did not answer" }));
    S.selBusy = false;
    if (!r.text) return toast(r.error || "Translation failed");
    const ann = await addHighlight(s, "yellow", r.text);
    toast("Translation saved as a note");
    if (ann) annotationSheet(ann);
  }
}
// act on touch end and keep the selection: a normal tap would clear it before the click arrives
{
  const bar = $("#selbar"); let pressed = null;
  bar.addEventListener("touchstart", (e) => { pressed = e.target.closest("button"); e.preventDefault(); }, { passive: false });
  bar.addEventListener("touchend", (e) => { e.preventDefault(); const b = pressed; pressed = null; if (b) selAction(b); }, { passive: false });
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  bar.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) selAction(b); });
}
async function addHighlight(s, color, note = "") {
  const p = S.paper;
  const list = await api.post(`/api/paper/${encodeURIComponent(p.id)}/annotations`, { action: "add", page: s.page, rects: s.rects, text: s.text, color, note }).catch(() => null);
  if (!Array.isArray(list)) { toast("Could not save the highlight"); return null; }
  p.annotations = list; redrawHighlights(); syncPaperBar();
  return list[list.length - 1];
}
function annotationSheet(a, newSel) {
  const color = a?.color || "yellow";
  const sh = openSheet(`<div class="q" style="--c:${HL[color]}">“${esc(a ? a.text : newSel.text)}”</div>
    <div class="dots">${Object.entries(HL).map(([c, v]) => `<button data-c="${c}" class="${c === color ? "on" : ""}" style="background:${v}" aria-label="${c}"></button>`).join("")}</div>
    <textarea placeholder="Write a note…">${esc(a?.note || "")}</textarea>
    <div class="row"><button class="big primary" data-save>Save</button><button class="big" data-ask>Ask AI</button>${a ? `<button class="big danger" data-del>Delete</button>` : ""}</div>
    ${a ? `<div class="muted" style="font-size:12px;margin-top:8px">Page ${a.page}</div>` : ""}`);
  let col = color;
  $$("[data-c]", sh).forEach((b) => (b.onclick = () => { col = b.dataset.c; $$("[data-c]", sh).forEach((x) => x.classList.toggle("on", x === b)); $(".q", sh).style.setProperty("--c", HL[col]); }));
  const ta = $("textarea", sh); if (!a || !a.note) setTimeout(() => ta.focus(), 250);
  const p = S.paper, url = `/api/paper/${encodeURIComponent(p.id)}/annotations`;
  $("[data-save]", sh).onclick = async () => {
    if (a) {
      p.annotations = await api.post(url, { action: "update", id: a.id, note: ta.value.trim(), color: col });
      redrawHighlights(); syncPaperBar();
    } else await addHighlight(newSel, col, ta.value.trim());
    closeSheet(); if (S.tab === "notes") paneNotes(S.panes.notes);
  };
  $("[data-ask]", sh).onclick = () => {
    const t = a ? a.text : newSel.text; S.quote = { text: t, page: a ? a.page : newSel.page };
    closeSheet(); showTab("chat"); drawQuote();
    if (a?.note) { const c = $(".composer textarea"); c.value = `My note on this: "${a.note}". Is my understanding right?`; }
  };
  if (a) $("[data-del]", sh).onclick = async () => {
    p.annotations = await api.post(url, { action: "delete", id: a.id });
    redrawHighlights(); syncPaperBar(); closeSheet(); if (S.tab === "notes") paneNotes(S.panes.notes);
  };
}

/* ================================================================ answers: markdown with citations */
const CITE_RE = /\[\[\s*p(?:age|\.)?\s*(\d+)\s*[:,|]?\s*(?:["“”']([^\]]{2,400}?)["“”'])?\s*\]\]/gi;
const STRUCT_RE = /\[\[\s*(sec|section|fig|figure|tab|table)\s*[:.]?\s*([A-Z]?\d*(?:\.\d+)*)\s*\]\]/gi;
const STRUCT_LABEL = { sec: "§", fig: "Figure ", tab: "Table " };
function quoteLabel(q, max = 30) {
  let out = "";
  for (const w of q.replace(/\s+/g, " ").trim().split(" ")) { if (out && (out + " " + w).length > max) return out.replace(/[,;:.]$/, "") + " …"; out = out ? out + " " + w : w; }
  return out;
}
function renderMD(md, el) {
  const cites = [], math = [];
  md = String(md || "").replace(STRUCT_RE, (_, k, n) => STRUCT_LABEL[k.slice(0, 3).toLowerCase()] + n);
  md = md.replace(CITE_RE, (_, pg, q) => { cites.push({ pg: +pg, q: q || "" }); return `@@CITE${cites.length - 1}@@`; });
  md = md.replace(/\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)[^$\n]+?\$/g, (m) => { math.push(m); return `@@MATH${math.length - 1}@@`; });
  let html = marked.parse(md, { gfm: true, breaks: false });
  html = html.replace(/@@MATH(\d+)@@/g, (_, i) => esc(math[+i]))
    .replace(/@@CITE(\d+)@@/g, (_, i) => { const c = cites[+i]; return `<button class="cite" data-page="${c.pg}" data-q="${esc(c.q)}">${c.q ? esc(quoteLabel(c.q)) : "p." + c.pg}</button>`; });
  el.innerHTML = html;
  $$("a", el).forEach((a) => { a.target = "_blank"; a.rel = "noopener"; });
  try { renderMathInElement(el, { delimiters: [{ left: "$$", right: "$$", display: true }, { left: "\\[", right: "\\]", display: true }, { left: "$", right: "$", display: false }, { left: "\\(", right: "\\)", display: false }], throwOnError: false }); } catch (_) {}
}
view.addEventListener("click", (e) => {
  const c = e.target.closest(".cite"); if (!c) return;
  jumpTo(+c.dataset.page, c.dataset.q);
});
const answerText = (md) => String(md || "").replace(STRUCT_RE, (_, k, n) => STRUCT_LABEL[k.slice(0, 3).toLowerCase()] + n).replace(CITE_RE, (_, pg, q) => (q ? `(p. ${pg}: “${q}”)` : `(p. ${pg})`)).trim();

// server-sent events from a POST (or a cached JSON answer)
async function sse(url, body, on, signal) {
  const res = await fetch(url, { ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}), signal });
  if ((res.headers.get("content-type") || "").includes("application/json")) { on("cached", await res.json()); return; }
  const rd = res.body.getReader(), dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = (chunk.match(/^event: (.*)$/m) || [])[1] || "message", data = (chunk.match(/^data: (.*)$/m) || [])[1];
      on(ev, data ? JSON.parse(data) : null);
    }
  }
}
// chat and the overview read the paper's text, which the reader extracts from the PDF once
function joinTextItems(items) {
  let out = "", prev = null;
  for (const it of items) {
    if (!it.str && !it.hasEOL) continue;
    const [, , , d, x, y] = it.transform, h = Math.abs(d) || it.height || 10;
    if (prev && it.str) {
      if (Math.abs(y - prev.y) > h * 0.5) { if (!out.endsWith("\n")) out += "\n"; }
      else if (x - prev.end > h * 0.18 && !/\s$/.test(out) && !/^\s/.test(it.str)) out += " ";
    }
    out += it.str; if (it.hasEOL) out += "\n";
    prev = { y, end: x + (it.width || 0) };
  }
  return out;
}
async function ensureText(status) {
  const p = S.paper; if (p.has_text) return;
  status?.("Reading the PDF…");
  const doc = await pdfDoc(), pages = [];
  for (let i = 1; i <= doc.numPages; i++) pages.push(joinTextItems((await (await doc.getPage(i)).getTextContent()).items));
  if (S.paper !== p) return;
  await api.post(`/api/paper/${encodeURIComponent(p.id)}/text`, { pages });
  p.has_text = true;
}

/* ================================================================ chat */
const SUGGEST = ["Summarize this paper in a few bullet points", "What is new here, compared with earlier work?", "Explain the method step by step", "What are the main results and limitations?"];
function paneChat(el) {
  el.innerHTML = `<div class="chat"><div class="chat-bar"><button class="cb-new">＋ New chat</button><button class="cb-hist">🕘 History</button></div><div class="msgs"></div>
    <div class="composer"><div class="edit-slot"></div><div class="quote-slot"></div>
      <div class="box"><textarea rows="1" placeholder="Ask about this paper…" enterkeyhint="send"></textarea>
        <select aria-label="Model"><option value="smart">Claude</option><option value="fast">Claude Sonnet</option></select>
        <button class="send" aria-label="Send">${ICON.send}</button></div></div></div>`;
  const ta = $("textarea", el), mode = $("select", el), send = $(".send", el);
  mode.value = localStorage.chatMode || "smart"; mode.onchange = () => (localStorage.chatMode = mode.value);
  fetch("/api/models").then((r) => r.json()).then((ms) => {  // name the models themselves, e.g. "Claude Fable 5.2"
    for (const o of mode.options) if (ms[o.value]?.label) o.textContent = ms[o.value].label;
    if (ms.smart?.id && ms.smart.id === ms.fast?.id) { mode.querySelector('option[value="fast"]')?.remove(); mode.value = "smart"; }  // one model (local mode)
  }).catch(() => {});
  ta.oninput = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 120) + "px"; };
  send.onclick = () => (S.busy ? stopChat() : sendChat(ta.value));
  $(".cb-new", el).onclick = async () => {  // the current conversation goes into History
    if (S.busy) return toast("Wait for the answer to finish first");
    const had = S.paper.chat?.messages?.length;
    S.paper.chat = await api.post(`/api/chat/${encodeURIComponent(S.paper.id)}/reset`); S.editIdx = null; drawChat();
    if (had) toast("The earlier chat is kept in History");
  };
  $(".cb-hist", el).onclick = () => chatHistory();
  drawChat(); drawQuote(); setBusy(S.busy);
}
// Earlier conversations about this paper: tap one to open it (and continue it), × deletes it
function chatHistory() {
  const el = S.panes.chat; if (!el) return;
  if (S.busy) return toast("Wait for the answer to finish first");
  const p = S.paper, msgs = $(".msgs", el), arch = p.chat?.archive || [];
  const ago = (ts) => { const s = Date.now() / 1000 - ts; return s < 3600 ? Math.max(1, Math.floor(s / 60)) + "m ago" : s < 86400 ? Math.floor(s / 3600) + "h ago" : Math.floor(s / 86400) + "d ago"; };
  msgs.innerHTML = `<div class="hist-head"><button class="hist-back">‹ Back</button><b>Earlier chats</b></div>` + (arch.length
    ? arch.map((c) => `<div class="hist-item" data-id="${esc(c.id)}"><button class="hist-open"><span class="hist-t">${esc(c.title || "(a quoted passage)")}</span>
        <span class="hist-m">${c.n} question${c.n === 1 ? "" : "s"} · ${ago(c.ts)}</span></button><button class="hist-del" aria-label="Delete">×</button></div>`).join("")
    : `<div class="hist-empty">No earlier chats yet. New chat keeps the current one here.</div>`);
  msgs.scrollTop = 0;
  $(".hist-back", msgs).onclick = () => drawChat();
  $$(".hist-item", msgs).forEach((it) => {
    const call = async (what) => {
      const r = await api.post(`/api/chat/${encodeURIComponent(p.id)}/${what}`, { id: it.dataset.id });
      if (r.error) return toast(r.error);
      p.chat = r; S.editIdx = null;
      what === "open" ? drawChat() : chatHistory();
    };
    $(".hist-open", it).onclick = () => call("open");
    $(".hist-del", it).onclick = () => confirm("Delete this chat? It can't be brought back.") && call("forget");
  });
}
function drawChat() {
  const el = S.panes.chat; if (!el) return;
  const msgs = $(".msgs", el), list = S.paper.chat?.messages || [], n = S.paper.chat?.archive?.length || 0;
  $(".cb-hist", el).textContent = n ? `🕘 History (${n})` : "🕘 History";
  $(".cb-new", el).disabled = !list.length;
  if (!list.length) {
    msgs.innerHTML = `<div class="hello"><div class="logo">β</div><div>Ask anything about this paper. Answers cite the sentences they rely on: tap one to see it in the PDF.</div></div>
      <div class="sugg">${SUGGEST.map((s) => `<button>${esc(s)}</button>`).join("")}</div>`;
    $$(".sugg button", msgs).forEach((b) => (b.onclick = () => sendChat(b.textContent)));
    return;
  }
  msgs.innerHTML = ""; list.forEach((m, i) => msgs.appendChild(msgEl(m, i)));
  msgs.scrollTop = msgs.scrollHeight;
}
function msgEl(m, i) {
  const d = document.createElement("div");
  if (m.role === "user") {
    d.className = "msg user";
    d.innerHTML = (m.quote ? `<div class="qt">“${esc(m.quote)}”</div>` : "") + esc(m.text || "(explain the highlighted passage)");
    if (i != null && !S.busy) {
      const b = document.createElement("button"); b.className = "edit"; b.textContent = "Edit";
      b.onclick = () => startEdit(i); d.appendChild(b);
    }
  } else {
    d.className = "msg ai";
    d.innerHTML = `<div class="who"><span class="logo">β</span>betaXiv AI${m.stopped ? '<span class="stopped">Stopped</span>' : ""}</div><div class="md"></div>`;
    renderMD(m.text, $(".md", d));
    d.addEventListener("contextmenu", (e) => { e.preventDefault(); navigator.clipboard?.writeText(answerText(m.text)).then(() => toast("Answer copied")); });
  }
  return d;
}
function drawQuote() {
  const slot = S.panes.chat && $(".quote-slot", S.panes.chat); if (!slot) return;
  slot.innerHTML = S.quote ? `<div class="qchip"><span>“${esc(S.quote.text)}”</span><button aria-label="Remove">✕</button></div>` : "";
  if (S.quote) $("button", slot).onclick = () => { S.quote = null; drawQuote(); };
}
// edit an earlier question: it and everything after it are replaced by the new one
function startEdit(i) {
  const m = S.paper.chat.messages[i]; if (!m || S.busy) return;
  S.editIdx = i; S.quote = m.quote ? { text: m.quote, page: m.page } : null; drawQuote();
  const el = S.panes.chat, ta = $("textarea", el);
  ta.value = m.text || ""; ta.oninput(); ta.focus();
  $(".edit-slot", el).innerHTML = `<div class="editing-note"><span>Editing your question</span><button>Cancel</button></div>`;
  $(".edit-slot button", el).onclick = endEdit;
}
function endEdit() { S.editIdx = null; const el = S.panes.chat; if (el) { $(".edit-slot", el).innerHTML = ""; $("textarea", el).value = ""; } }
function setBusy(on) {
  S.busy = on;
  const el = S.panes.chat; if (!el) return;
  const b = $(".send", el); b.classList.toggle("stop", on); b.innerHTML = on ? "<i></i>" : ICON.send; b.setAttribute("aria-label", on ? "Stop" : "Send");
  $$(".msg .edit", el).forEach((x) => x.classList.toggle("hidden", on));
}
function stopChat() {
  if (!S.ctl) return;
  api.post(`/api/chat/${encodeURIComponent(S.ctl.pid)}/stop`).catch(() => {});
  S.ctl.abort.abort();
}
async function sendChat(text) {
  const p = S.paper; text = (text || "").trim();
  if (S.busy || (!text && !S.quote)) return;
  const el = S.panes.chat, ta = $("textarea", el), msgs = $(".msgs", el);
  const edit = S.editIdx; endEdit();
  if (edit != null) p.chat.messages.splice(edit);
  const q = S.quote; S.quote = null; drawQuote();
  ta.value = ""; ta.oninput(); ta.blur();
  const um = { role: "user", text, quote: q?.text || "", page: q?.page }, am = { role: "assistant", text: "" };
  if (!p.chat.messages.length) msgs.innerHTML = "";
  drawChat();
  msgs.appendChild(msgEl(um)); const aEl = msgEl(am); msgs.appendChild(aEl);
  const md = $(".md", aEl);
  const status = (t) => { md.innerHTML = `<div class="thinking"><span class="spin"></span>${esc(t)}</div>`; };
  status("Thinking…"); msgs.scrollTop = msgs.scrollHeight;
  const abort = new AbortController(); S.ctl = { abort, pid: p.id }; setBusy(true);
  let raf = 0;
  const draw = () => { raf = 0; renderMD(am.text, md); if (msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 160) msgs.scrollTop = msgs.scrollHeight; };
  try {
    await ensureText(status).catch(() => {});
    status("Thinking…");
    await sse(`/api/chat/${encodeURIComponent(p.id)}`, { message: text, quote: q?.text, page: q?.page, mode: $("select", el).value,
      ...(edit != null ? { edit_index: edit } : {}) }, (ev, data) => {
      if (ev === "delta") { am.text += data; if (!raf) raf = requestAnimationFrame(draw); }
      else if (ev === "tool" && !am.text) status(`Reading the paper (${data})…`);
      else if (ev === "error") { am.text += `\n\n> ⚠️ ${data}`; draw(); }
      else if (ev === "done" && data?.stopped) am.stopped = true;
    }, abort.signal);
  } catch (e) {
    if (e.name === "AbortError") am.stopped = true; else am.text += `\n\n> ⚠️ ${e.message}`;
  }
  if (am.stopped && !am.text.trim()) am.text = "*Stopped.*";
  if (S.paper === p) {
    p.chat.messages.push(um, am);
    S.ctl = null; setBusy(false); drawChat(); syncPaperBar();
  } else { S.ctl = null; S.busy = false; }
}

/* ================================================================ AI overview */
async function paneBlog(el, regen) {
  const p = S.paper;
  el.innerHTML = `<div class="blog"><div class="md"></div></div>`;
  const md = $(".md", el);
  const status = (t) => { md.innerHTML = `<div class="thinking"><span class="spin"></span>${esc(t)}</div>`; };
  if (!p.has_blog || regen) await ensureText(status).catch(() => {});
  status(p.has_blog && !regen ? "Loading…" : "Writing the overview… (about a minute)");
  let text = "", raf = 0;
  try {
    await sse(`/api/blog/${encodeURIComponent(p.id)}${regen ? "?regen=1" : ""}`, null, (ev, data) => {
      if (ev === "cached") text = data.markdown || "";
      else if (ev === "delta") { text += data; if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderMD(text, md); }); }
      else if (ev === "tool" && !text) status(`Reading the paper (${data})…`);
      else if (ev === "error") text += `\n\n> ⚠️ ${data}`;
    });
  } catch (e) { text += `\n\n> ⚠️ ${e.message}`; }
  if (S.paper !== p) return;
  p.has_blog = true;
  renderMD(text || "> No overview came back.", md);
  md.insertAdjacentHTML("afterend", `<p style="margin-top:24px"><button class="mini" id="regen">↻ Write it again</button></p>`);
  $("#regen", el).onclick = () => paneBlog(el, true);
}

/* ================================================================ notes */
function paneNotes(el) {
  const p = S.paper;
  const list = [...(p.annotations || [])].sort((a, b) => a.page - b.page || (a.rects?.[0]?.[1] || 0) - (b.rects?.[0]?.[1] || 0));
  el.innerHTML = `<div class="notes">
    <textarea class="free" placeholder="Your notes on this paper (saved as you type)">${esc(p.notes_text || "")}</textarea>
    <div class="sec-h" style="padding:16px 2px 0">Highlights · ${list.length}</div>
    ${list.map((a) => `<div class="ann" data-aid="${a.id}" style="--c:${HL[a.color] || HL.yellow}">
        <div class="q">“${esc(a.text)}”</div>${a.note?.trim() ? `<div class="n">${esc(a.note)}</div>` : ""}<div class="f">Page ${a.page}</div></div>`).join("")
      || `<div class="muted" style="padding:10px 2px;font-size:14px">Select text in the paper to highlight it, leave a note or translate it.</div>`}
  </div>`;
  let t = 0;
  $("textarea.free", el).oninput = (e) => { clearTimeout(t); const v = e.target.value; t = setTimeout(() => { p.notes_text = v; api.post(`/api/paper/${encodeURIComponent(p.id)}/notes`, { text: v }); }, 600); };
  $$(".ann", el).forEach((d) => (d.onclick = () => { const a = p.annotations.find((x) => x.id === d.dataset.aid); if (a) jumpTo(a.page, null, a.id); }));
}

/* ================================================================ back from another app: show what changed on the Mac */
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible") return;
  const p = S.paper;
  if (!p) { if (!$("#q")) route(); return; }
  if (S.busy) return;
  const fresh = await api.get(`/api/paper/${encodeURIComponent(p.id)}`).catch(() => null);
  if (!fresh || fresh.error || S.paper !== p) return;
  Object.assign(p, { annotations: fresh.annotations, chat: fresh.chat, notes_text: fresh.notes_text, bookmarked: fresh.bookmarked, folders: fresh.folders, status: fresh.status, has_blog: fresh.has_blog });
  redrawHighlights(); syncPaperBar();
  if (S.panes.chat) drawChat();
  if (S.tab === "notes") paneNotes(S.panes.notes);
});

route();
