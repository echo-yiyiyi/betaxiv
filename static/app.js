/* betaXiv frontend — vanilla JS, hash routing. */
pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const state = { papers: [], rec: null, filterTouched: false, filter: "hot", cat: null, q: "", paper: null, pdf: null, scale: 1.25, quote: null, busy: false };

const api = {
  get: (u) => fetch(u).then((r) => r.json()),
  post: (u, b) => fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b || {}) }).then((r) => r.json()),
};

function toast(msg, ms = 2200) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hidden"), ms);
}
function fmtDate(s) { return s ? new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : ""; }
function ago(ts) {
  const s = Date.now() / 1000 - ts;
  if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago"; return Math.floor(s / 86400) + "d ago";
}
function authorsShort(a) { return a.length > 4 ? a.slice(0, 3).join(", ") + `, +${a.length - 3} more` : a.join(", "); }
const ARXIV_RE = /(\d{4}\.\d{4,5})(v\d+)?/;
// private uploads imported from alphaXiv have ids like "ax-<uuid>" and no arXiv page
// PDF URL with a version tag, so a re-saved web page or re-imported upload is not served from the browser cache
const pdfUrl = (p) => `/api/pdf/${p.id || p}${p.synced_at ? "?v=" + p.synced_at : ""}`;
const isLocal = (p) => String(p?.id || p).startsWith("ax-");
const webHost = (p) => { try { return new URL(p.url).host.replace(/^www\./, ""); } catch { return ""; } };
const idLabel = (p) => (p?.url ? `🌐 ${webHost(p)}` : isLocal(p) ? "Private upload" : `arXiv:${p.id}${p.version || ""}`);
const srcLabel = (p) => (p?.url ? `🌐 ${esc(webHost(p))}` : isLocal(p) ? "🔒 Private upload" : `arXiv:${p.id}`);
const extLink = (p, cls) => (p.url ? `<a class="${cls}" href="${esc(p.url)}" target="_blank" rel="noopener" data-ext>Original page ↗</a>` : isLocal(p) ? "" : `<a class="${cls}" href="https://arxiv.org/abs/${p.id}" target="_blank" rel="noopener" data-ext>arXiv ↗</a>`);
const authorLink = (p, a, cls, inner) => isLocal(p) ? `<span class="${cls}">${inner}</span>` : `<a class="${cls}" target="_blank" rel="noopener" href="https://arxiv.org/a/${encodeURIComponent(a.split(" ").pop().toLowerCase())}">${inner}</a>`;
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
const STATUS = { "to-read": "📌 To read", reading: "📖 Reading", read: "✅ Read" };
const HL_COLORS = { yellow: "#f7d64a", green: "#7ed99b", blue: "#7cb8f5", pink: "#f59ac0" };

/* ---------------- organizer popover: status, folders, tags */
const orgPop = $("#org-pop");
async function openOrganizer(p, anchor, onChange, onBm) {
  orgPop._onBm = onBm;
  const folders = await api.get("/api/folders");
  const draw = (focusNew) => {
    const st = $(".flist", orgPop)?.scrollTop || 0;
    orgPop.innerHTML = `
      <button class="org-bm ${p.bookmarked ? "on" : ""}" data-bmt>${p.bookmarked ? "★ Bookmarked" : "☆ Bookmark"}</button>
      <h5>Reading status</h5>
      <div class="seg">${[["", "None"], ...Object.entries(STATUS)].map(([k, v]) => `<button data-s="${k}" class="${(p.status || "") === k ? "on" : ""}">${v}</button>`).join("")}</div>
      <h5>Folders</h5>
      <div class="flist">${folders.map((f) => `<label><input type="checkbox" data-f="${esc(f)}" ${(p.folders || []).includes(f) ? "checked" : ""}> 📁 ${esc(f)}</label>`).join("") || `<div class="muted" style="font-size:12px">No folders yet</div>`}</div>
      <input type="text" id="org-newf" placeholder="＋ New folder, press Enter">
      <h5>Tags</h5>
      <input type="text" id="org-tags" placeholder="comma separated, e.g. pretraining, data" value="${esc((p.tags || []).join(", "))}">`;
    $$("[data-s]", orgPop).forEach((b) => (b.onclick = () => save({ status: b.dataset.s })));
    $("[data-bmt]", orgPop).onclick = async () => {
      const r = await api.post(`/api/paper/${p.id}/bookmark`); Object.assign(p, r); draw(); orgPop._changed = true;
      toast(r.bookmarked ? "Bookmarked" : "Bookmark removed"); orgPop._onBm?.(p);
    };
    $$("[data-f]", orgPop).forEach((cb) => (cb.onchange = () => save({ folders: $$("[data-f]", orgPop).filter((x) => x.checked).map((x) => x.dataset.f) })));
    $("#org-newf").onkeydown = (e) => {
      const v = e.target.value.trim(); if (e.key !== "Enter" || !v) return;
      if (!folders.includes(v)) folders.push(v);
      save({ folders: [...new Set([...(p.folders || []), v])] }, true);
    };
    $("#org-tags").onchange = (e) => save({ tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) });
    const fl = $(".flist", orgPop);
    if (focusNew) { fl.scrollTop = fl.scrollHeight; $("#org-newf").focus(); } else fl.scrollTop = st;
  };
  const save = async (patch, focusNew) => {
    if (patch.folders?.length && !p.bookmarked) { Object.assign(p, await api.post(`/api/paper/${p.id}/bookmark`)); orgPop._onBm?.(p); }
    const r = await api.post(`/api/paper/${p.id}/meta`, patch); Object.assign(p, r); draw(focusNew); orgPop._changed = true; };
  orgPop._changed = false; orgPop._onClose = () => orgPop._changed && onChange && onChange(p);
  draw();
  orgPop._anchor = anchor;
  orgPop.classList.remove("hidden");
  placeOrganizer();
}
function placeOrganizer() {
  const a = orgPop._anchor; if (!a || orgPop.classList.contains("hidden")) return;
  const r = a.getBoundingClientRect();
  // the button scrolled away or was re-rendered: the popover has nothing to point at any more
  if (!a.isConnected || r.bottom < 0 || r.top > window.innerHeight) return closeOrganizer();
  orgPop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 290)) + "px";
  const below = r.bottom + 6, h = orgPop.offsetHeight;
  orgPop.style.top = (below + h < window.innerHeight - 8 ? below : Math.max(8, r.top - h - 6)) + "px";
}
// the popover is fixed on screen, so it follows its button while the page scrolls
document.addEventListener("scroll", (e) => { if (!orgPop.contains(e.target)) placeOrganizer(); }, true);
function closeOrganizer() { if (orgPop.classList.contains("hidden")) return; orgPop.classList.add("hidden"); orgPop._onClose?.(); }
document.addEventListener("mousedown", (e) => { if (!e.target.closest?.("#org-pop,[data-org]")) closeOrganizer(); });

/* ---------------- alphaXiv one-click import (bookmarklet runs on the user's own alphaxiv.org tab) */
// Runs on the user's own signed-in alphaxiv.org tab. On the library page it opens each folder in a hidden
// same-origin iframe and reads the arXiv links; on any other page it reads just that page.
function bookmarkletCode() {
  const origin = location.origin;
  const src = String.raw`(async()=>{
const W=ms=>new Promise(r=>setTimeout(r,ms));
const RE=/(?:abs|pdf|overview|paper)\/(\d{4}\.\d{4,5})/;
const box=document.createElement('div');box.style.cssText='position:fixed;z-index:99999;right:16px;bottom:16px;background:linear-gradient(135deg,#14a6a0,#1668b0);color:#fff;padding:10px 14px;border-radius:10px;font:13px system-ui;box-shadow:0 6px 24px rgba(0,0,0,.3)';document.body.appendChild(box);
const say=t=>box.textContent='betaXiv: '+t;
async function scan(doc,win){const ids=new Set(),other=new Set();let last=-1,same=0;for(let i=0;i<60&&same<3;i++){const m=doc.querySelector('main')||doc.body;m.querySelectorAll('a[href]').forEach(a=>{const h=a.getAttribute('href')||'';const x=a.href.match(RE);if(x)ids.add(x[1]);else if(/^\/(abs|private)\//.test(h))other.add(h)});same=(ids.size===last&&(ids.size>0||i>8))?same+1:0;last=ids.size;win.scrollTo(0,1e7);doc.querySelectorAll('main,div,section').forEach(e=>{if(e.scrollHeight>e.clientHeight+40&&/(auto|scroll)/.test(win.getComputedStyle(e).overflowY))e.scrollTop=e.scrollHeight});await W(800)}return{ids:[...ids],other:[...other]}}
async function scanUrl(u){const f=document.createElement('iframe');f.style.cssText='position:fixed;left:-9999px;top:0;width:1200px;height:900px';f.src=u;document.body.appendChild(f);await new Promise(r=>{f.onload=r;setTimeout(r,20000)});await W(1500);try{return await scan(f.contentDocument,f.contentWindow)}finally{f.remove()}}
const until=async(fn,ms)=>{for(let t=0;t<ms;t+=300){let v;try{v=fn()}catch(e){}if(v)return v;await W(300)}return null};
async function frame(u){const f=document.createElement('iframe');f.style.cssText='position:fixed;left:-9999px;top:0;width:1200px;height:900px';f.src=u;document.body.appendChild(f);await new Promise(r=>{f.onload=r;setTimeout(r,20000)});return f}
async function privMeta(uuid){const f=await frame('/private/'+uuid);try{const d=f.contentDocument;const h=await until(()=>d.querySelector('main article h1, main h1'),15000);const hd=h&&(h.closest('header')||h.parentElement);const authors=hd?[...hd.querySelectorAll('button')].map(b=>b.innerText.trim().split('\n').pop().trim()).filter(t=>t&&t.length<80&&!/^(save|cite|share|more)/i.test(t)):[];const up=(d.querySelector('main').innerText.match(/Uploaded ([0-9]{1,2} [A-Za-z]{3,9} [0-9]{4})/)||[])[1];const dt=up&&!isNaN(Date.parse(up))?new Date(Date.parse(up)+43200000).toISOString().slice(0,10)+'T00:00:00Z':'';const ah=[...d.querySelectorAll('main h2,main h3')].find(x=>/^abstract$/i.test(x.innerText.trim()));let abs=ah?ah.parentElement.innerText.replace(/^\s*abstract\s*/i,'').trim():'';if(abs.length<40||/^(not available|unknown)/i.test(abs))abs='';return{title:h?h.innerText.trim():'',authors,date:dt,abstract:abs.slice(0,4000)}}finally{f.remove()}}
async function privPdf(uuid){const isPdf=x=>x&&x.byteLength>1000&&new TextDecoder().decode(new Uint8Array(x.slice(0,4)))==='%PDF';const c=await caches.open('alphaxiv-pdfs-v1').catch(()=>null);const fromCache=async()=>{if(!c)return null;const ks=(await c.keys()).filter(r=>r.url.includes('/'+uuid+'v')).sort((x,y)=>y.url.localeCompare(x.url,undefined,{numeric:true}));for(const k of ks){const r=await c.match(k);const x=r&&await r.arrayBuffer();if(isPdf(x))return x}return null};let b=await fromCache();if(b)return b;for(const v of [3,2,1]){try{const r=await fetch('https://pdfs.assets.alphaxiv.org/'+uuid+'v'+v+'.pdf',{credentials:'omit'});if(r.ok){const x=await r.arrayBuffer();if(isPdf(x))return x}}catch(e){}}const f=await frame('/pdf/'+uuid);try{for(let t=0;t<120&&!b;t++){await W(1000);b=await fromCache()}}finally{f.remove()}if(!b)throw new Error('no pdf');return b}const priv={};const notePriv=(o,name,sh)=>{const m=o.match(/^\/private\/([0-9a-f-]{36})/);if(!m)return;const e=priv[m[1]]||(priv[m[1]]={folders:[]});if(sh)e.status=sh;else if(name&&!e.folders.includes(name))e.folders.push(name)};
const SHELF={'want to read':'to-read','reading':'reading','completed':'read'};
const data={folders:{},status:{},extra:[],skipped:0};const skip=new Set();
if(location.pathname.startsWith('/bookmarks')){
 const seen=new Map();document.querySelectorAll('nav a[href*="folder="],aside a[href*="folder="]').forEach(a=>{const id=new URL(a.href).searchParams.get('folder');const n=a.innerText.trim().split('\n')[0];if(id&&n&&!seen.has(id))seen.set(id,n)});
 document.querySelectorAll('a[href*="folder="]').forEach(a=>{const id=new URL(a.href).searchParams.get('folder');const n=a.innerText.trim().split('\n')[0].replace(/^Drop papers here(No papers yet)?/,'').replace(/(Empty|\d+ papers?)$/,'').trim();if(id&&n&&!seen.has(id))seen.set(id,n)});
 let k=0;
 for(const[id,name]of seen){k++;say('reading '+name+' ('+k+'/'+seen.size+')…');const r=await scanUrl('/bookmarks?folder='+encodeURIComponent(id));const sh=SHELF[name.toLowerCase()];r.other.forEach(o=>{skip.add(o);notePriv(o,name,sh)});if(sh)r.ids.forEach(i=>data.status[i]=sh);else if(r.ids.length)data.folders[name]=(data.folders[name]||[]).concat(r.ids)}
 say('reading the whole library…');const all=await scanUrl('/bookmarks');all.other.forEach(o=>{skip.add(o);notePriv(o)});
 const inF=new Set(Object.values(data.folders).flat());data.extra=[...new Set(all.ids.concat(Object.keys(data.status)))].filter(i=>!inF.has(i));}else{say('reading this page…');const r=await scan(document,window);const n=((document.querySelector('h1')||{}).innerText||document.title||'alphaXiv').trim().slice(0,60);if(r.ids.length)data.folders[n]=r.ids;r.other.forEach(o=>notePriv(o,n));r.other.forEach(o=>skip.add(o))}
const pids=Object.keys(priv);data.priv={up:0,fail:0};
for(let j=0;j<pids.length;j++){const uuid=pids[j];say('copying private PDF '+(j+1)+'/'+pids.length+'…');try{const m=await privMeta(uuid);const buf=await privPdf(uuid);const meta=Object.assign({uuid},m,{folders:priv[uuid].folders,status:priv[uuid].status||''});const res=await fetch('${origin}/api/upload-private?meta='+encodeURIComponent(JSON.stringify(meta)),{method:'POST',headers:{'Content-Type':'application/pdf'},body:buf});if(!res.ok)throw new Error(res.status);data.priv.up++}catch(e){console.warn('betaXiv private import',uuid,e);data.priv.fail++}}
data.skipped=skip.size-data.priv.up;
const total=new Set(Object.values(data.folders).flat().concat(data.extra)).size;
if(!total&&!data.priv.up){say('no arXiv papers found on this page.');setTimeout(()=>box.remove(),5000);return}
say('found '+total+' papers in '+Object.keys(data.folders).length+' folders. Opening betaXiv…');
const u='${origin}/#/import?data='+encodeURIComponent(JSON.stringify(data));
const w=window.open(u,'_blank');if(!w){box.innerHTML='';const a=document.createElement('a');a.href=u;a.target='_blank';a.textContent='betaXiv: found '+total+' papers. Click here to import them.';a.style.color='#fff';box.appendChild(a)}else setTimeout(()=>box.remove(),4000)})()`;
  return "javascript:" + encodeURIComponent(src.replace(/\n/g, ""));
}
async function runUrlImport(qs) {
  const q = new URLSearchParams(qs);
  if (q.get("data")) return runDataImport(JSON.parse(q.get("data")));
  const ids = (q.get("ids") || "").split(",").filter((x) => ARXIV_RE.test(x));
  const folder = (q.get("folder") || "alphaXiv").trim();
  view.innerHTML = `<div class="empty" style="margin:40px">Importing ${ids.length} papers into 📁 ${esc(folder)} — fetching metadata from arXiv…</div>`;
  const r = await api.post("/api/import", { text: ids.join("\n"), folder });
  history.replaceState(null, "", "#/");
  if (r.error) { toast(r.error, 5000); return route(); }
  toast(`Imported ${r.synced}/${r.found} papers into 📁 ${folder}` + (r.missing.length ? ` · ${r.missing.length} not found on arXiv` : ""), 5000);
  lsSet("ax-imported", 1);
  state.folder = folder; state.status = null; state.filter = "hot";
  renderHome();
}

// library sent by the bookmarklet: {folders: {name: [ids]}, status: {id: to-read|reading|read}, extra: [ids], skipped: n}
async function runDataImport(d) {
  const nf = Object.keys(d.folders || {}).length;
  const total = new Set([...Object.values(d.folders || {}).flat(), ...(d.extra || [])]).size;
  view.innerHTML = `<div class="empty" style="margin:40px">Importing ${total} papers in ${nf} folders from alphaXiv, fetching details from arXiv…</div>`;
  const r = total ? await api.post("/api/import", { text: JSON.stringify({ folders: d.folders || {} }), extra_ids: d.extra || [], status: d.status || {} }) : { synced: 0, found: 0, missing: [], folders: [] };
  history.replaceState(null, "", "#/");
  if (r.error) { toast(r.error, 5000); return route(); }
  const notes = [d.priv?.up ? `${d.priv.up} private PDFs copied` : "", d.priv?.fail ? `${d.priv.fail} private PDFs failed` : "", r.missing.length ? `${r.missing.length} not found on arXiv` : "", d.skipped ? `${d.skipped} other items skipped` : ""].filter(Boolean).join(" · ");
  toast(`Imported ${r.synced}/${r.found} papers into ${r.folders.length} folders` + (r.status_set ? `, ${r.status_set} reading statuses` : "") + (notes ? ` · ${notes}` : ""), 7000);
  lsSet("ax-imported", 1);
  state.folder = null; state.status = null; state.filter = "hot";
  renderHome();
}

/* ---------------- library import */
function openImport() {
  const m = $("#import-modal"); m.classList.remove("hidden"); $("#imp-status").textContent = "";
  $("#ax-bm").setAttribute("href", bookmarkletCode());
}
$("#import-modal").addEventListener("click", (e) => { if (e.target.id === "import-modal" || e.target.dataset.close !== undefined) $("#import-modal").classList.add("hidden"); });
$("#imp-file").onchange = async (e) => { const f = e.target.files[0]; if (f) $("#imp-text").value = await f.text(); };
$("#imp-go").onclick = async () => {
  const text = $("#imp-text").value; if (!text.trim()) return;
  $("#imp-status").textContent = "Importing — fetching metadata from arXiv…"; $("#imp-go").disabled = true;
  const r = await api.post("/api/import", { text, folder: $("#imp-folder").value });
  $("#imp-go").disabled = false;
  if (r.error) { $("#imp-status").textContent = r.error; return; }
  $("#import-modal").classList.add("hidden");
  toast(`Imported ${r.synced}/${r.found} papers into ${r.folders.length} folder(s)` + (r.missing.length ? ` · ${r.missing.length} not found on arXiv` : ""), 4500);
  route();
};

/* ---------------- markdown + math */
const CITE_RE = /\[\[\s*p(?:age|\.)?\s*(\d+)\s*[:,|]?\s*(?:["“”']([^\]]{2,400}?)["“”'])?\s*\]\]/gi;
const STRUCT_RE = /\[\[\s*(sec|section|fig|figure|tab|table)\s*[:.]?\s*([A-Z]?\d*(?:\.\d+)*)\s*\]\]/gi;
const STRUCT_LABEL = { sec: "§", fig: "Figure ", tab: "Table " };
// An answer as plain Markdown: citation markers become readable text, e.g. (p. 7: “…”), §3.2, Figure 2
function answerMarkdown(md) {
  return String(md || "")
    .replace(STRUCT_RE, (_, k, n) => STRUCT_LABEL[k.slice(0, 3).toLowerCase()] + n)
    .replace(CITE_RE, (_, pg, q) => (q ? `(p. ${pg}: “${q}”)` : `(p. ${pg})`))
    .trim();
}
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {  // clipboard API unavailable (e.g. page not focused): fall back to a hidden textarea
    const t = document.createElement("textarea"); t.value = text; t.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
  }
  if (btn) { btn.classList.add("done"); btn.title = "Copied"; clearTimeout(btn._t); btn._t = setTimeout(() => { btn.classList.remove("done"); btn.title = "Copy as Markdown"; }, 1500); }
}
function structChip(kind, num) {
  kind = kind.slice(0, 3).toLowerCase();
  return `<button class="cite struct checking" data-kind="${kind}" data-num="${esc(num)}">${STRUCT_LABEL[kind]}${esc(num)}</button>`;
}
// Plain mentions like "Section 3.2", "Table 1", "Fig. 4", "Appendix B", "表 2", "图 3", "第 3.2 节" become chips too
const MENTION_RE = /(Sections?|Sec\.|§|Tables?|Tab\.|Figures?|Figs?\.|Appendix|表|图)\s?((?:[A-Z]\b|\d+)(?:\.\d+)*)|第\s?(\d+(?:\.\d+)*)\s?(节|章)/g;
function mentionKind(w) {
  w = w.toLowerCase();
  if (w.startsWith("tab") || w === "表") return "tab";
  if (w.startsWith("fig") || w === "图") return "fig";
  return "sec";
}
function autoLinkStructs(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => n.parentElement.closest(".cite,pre,code,.katex,a,button,th") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach((n) => {
    const txt = n.nodeValue; MENTION_RE.lastIndex = 0;
    if (!MENTION_RE.test(txt)) return;
    MENTION_RE.lastIndex = 0;
    const html = esc(txt).replace(MENTION_RE, (m, word, num, num2) => {
      const kind = word ? mentionKind(word) : "sec";
      const n_ = word ? num : num2;
      if (kind === "sec" && word === "Appendix" && !/^[A-Z]/.test(n_)) return m;
      return structChip(kind, n_).replace(/>[^<]*<\/button>$/, `>${esc(m)}</button>`);
    });
    const span = document.createElement("span"); span.innerHTML = html; n.replaceWith(...span.childNodes);
  });
}
// "Training on Dolma improves …": the first words of a cited quote, as the chip's label
// The model picker names the model Claude Code actually runs, e.g. "Claude Fable 5.2"
let _modelNames = null;
function modelNames() { return (_modelNames ||= fetch("/api/models").then((r) => r.json()).catch(() => { _modelNames = null; return {}; })); }
function quoteLabel(q, max = 34) {
  const words = q.replace(/\s+/g, " ").trim().split(" ");
  let out = "";
  for (const w of words) { if (out && (out + " " + w).length > max) return out.replace(/[,;:.]$/, "") + " …"; out = out ? out + " " + w : w; }
  return out;
}
function renderMD(md, el) {
  const math = [], cites = [], structs = [];
  md = md.replace(STRUCT_RE, (_, k, n) => { structs.push([k, n]); return `@@STRUCT${structs.length - 1}@@`; });
  md = md.replace(CITE_RE, (_, pg, q) => { cites.push({ pg: +pg, q: q || "" }); return `@@CITE${cites.length - 1}@@`; });
  const protectedMd = md.replace(/\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)[^$\n]+?\$/g, (m) => {
    math.push(m); return `@@MATH${math.length - 1}@@`;
  });
  let html = marked.parse(protectedMd, { gfm: true, breaks: false });
  html = html.replace(/@@MATH(\d+)@@/g, (_, i) => esc(math[+i]));
  html = html.replace(/@@CITE(\d+)@@/g, (_, i) => { const c = cites[+i];
    return `<button class="cite checking${c.q ? " qt" : ""}" data-page="${c.pg}" data-q="${esc(c.q)}" title="${esc(c.q ? "p." + c.pg + " · “" + c.q + "”" : "Page " + c.pg)}">${c.q ? esc(quoteLabel(c.q)) : "p." + c.pg}</button>`; });
  html = html.replace(/@@STRUCT(\d+)@@/g, (_, i) => structChip(...structs[+i]));
  el.innerHTML = html;
  autoLinkStructs(el);
  verifyCites(el);
  try {
    renderMathInElement(el, { delimiters: [
      { left: "$$", right: "$$", display: true }, { left: "\\[", right: "\\]", display: true },
      { left: "$", right: "$", display: false }, { left: "\\(", right: "\\)", display: false }], throwOnError: false });
  } catch (e) {}
}

/* ---------------- paper text: extraction, upload, citation checking & jumping */
const normT = (s) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
// Join PDF.js text items into lines. Web pages and some PDFs split words into many small runs
// ("R ollout"), so a space is added only where there is a visible gap between runs.
function joinTextItems(items) {
  let out = "", prev = null;
  for (const it of items) {
    if (!it.str && !it.hasEOL) continue;
    const [, , , d, x, y] = it.transform, h = Math.abs(d) || it.height || 10;
    if (prev && it.str) {
      if (Math.abs(y - prev.y) > h * 0.5) { if (!out.endsWith("\n")) out += "\n"; }
      else {
        const gap = x - prev.end;
        if (gap > h * 0.18 && !/\s$/.test(out) && !/^\s/.test(it.str)) out += " ";
      }
    }
    out += it.str;
    if (it.hasEOL) out += "\n";
    prev = { y, end: x + (it.width || 0) };
  }
  return out.replace(/[ \t]+\n/g, "\n");
}
async function getPageTexts() {
  const pdf = state.pdf; if (!pdf || pdf.paperId !== state.paper?.id) return null;
  if (state.pageTexts?.pdf === pdf) return state.pageTexts;
  if (state.pageTextsP?.pdf === pdf) return state.pageTextsP.p;
  const p = (async () => {
    const raw = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const tc = await (await pdf.getPage(i)).getTextContent();
      raw.push(joinTextItems(tc.items));
    }
    state.pageTexts = { pdf, raw, norm: raw.map(normT) };
    return state.pageTexts;
  })();
  state.pageTextsP = { pdf, p };
  return p;
}
async function ensureTextUploaded() {
  const p = state.paper; if (!p || p.has_text) return;
  const t = await getPageTexts(); if (!t || state.paper !== p) return;
  await api.post(`/api/paper/${p.id}/text`, { pages: t.raw });
  p.has_text = true;
}
// candidate needles: whole quote, then its first / last ~60% (tolerates small paraphrase at the edges)
function needles(q) {
  const n = normT(q); if (n.length < 4) return [];
  const out = [n];
  if (n.length >= 24) { const k = Math.max(14, Math.floor(n.length * 0.6)); out.push(n.slice(0, k), n.slice(-k)); }
  return out;
}
function locateQuote(t, q, hint) {
  const ns = needles(q); if (!ns.length) return { page: hint, exact: false };
  const order = [hint - 1, ...t.norm.map((_, i) => i).filter((i) => i !== hint - 1)];
  for (const [k, nd] of ns.entries()) for (const i of order) if (t.norm[i]?.includes(nd)) return { page: i + 1, exact: k === 0, needle: nd };
  return null;
}
async function getStructure() {
  const p = state.paper; if (!p) return null;
  if (state.structure?.id === p.id) return state.structure;
  if (state.structureP?.id === p.id) return state.structureP.p;
  const pr = api.get(`/api/paper/${p.id}/structure`).then((r) => (state.structure = { id: p.id, ...r }));
  state.structureP = { id: p.id, p: pr };
  return pr;
}
// find the page of a section / figure / table using its heading or caption text in the PDF
function locateStruct(t, s, kind, num) {
  const it = (s?.items || []).find((x) => x.kind.startsWith(kind) && x.num === num);
  const tries = [];
  if (it && kind === "sec") {
    tries.push(num + " " + it.title);
    if (it.title.length > 10) tries.push(it.title);
  } else if (it) {
    const word = kind === "fig" ? "Figure" : "Table";
    const cap = it.caption.slice(0, 80);
    tries.push(`${word} ${num} ${cap}`, `Fig ${num} ${cap}`, cap);
  } else if (kind !== "sec") {
    tries.push(`${kind === "fig" ? "Figure" : "Table"} ${num}`);
  }
  if (!it && kind === "sec" && num) {
    // no LaTeX source (e.g. private uploads): look for a heading line such as "3.2 Optimizer" or "A.1 Details"
    const esc_ = num.replace(/\./g, "\\.");
    const re = new RegExp(`^\\s*(?:Section\\s+)?${esc_}\\.?\\s+([A-Z][^\\n]{2,80})$`, "m");
    for (let i = 0; i < t.raw.length; i++) {
      const m = t.raw[i].match(re);
      if (m && !/[.,;]\s*$/.test(m[1])) return { page: i + 1, q: m[0].trim(), item: { title: m[1].trim() } };
    }
    return null;
  }
  for (const q of tries) {
    const n = normT(q).slice(0, 60); if (n.length < 6) continue;
    // captions sit on the float's own page, which is usually not the first mention, so prefer the last-matching
    // page for bare "Table N" and the first for captions/headings
    const pages = t.norm.map((x, i) => (x.includes(n) ? i + 1 : 0)).filter(Boolean);
    if (pages.length) return { page: it ? pages[0] : pages[pages.length - 1], q, item: it };
  }
  return it ? { page: 0, item: it } : null;
}
async function verifyCites(el) {
  const btns = $$(".cite.checking", el); if (!btns.length) return;
  const [t, s] = await Promise.all([getPageTexts(), $$(".cite.struct.checking", el).length ? getStructure() : null]);
  if (!t) return;
  btns.forEach((b) => {
    b.classList.remove("checking");
    if (b.dataset.kind) {
      const r = locateStruct(t, s, b.dataset.kind, b.dataset.num);
      const what = b.textContent;
      if (!r || !r.page) { b.classList.add("unverified"); b.title = r ? `${what} exists in the LaTeX source but wasn't found in the PDF text` : `${what} not found in this paper`; return; }
      b.dataset.page = r.page; b.dataset.q = r.q;
      const desc = r.item ? (r.item.title || r.item.caption || "") : "";
      b.title = `${what} · page ${r.page}${desc ? "\n" + desc.slice(0, 160) : ""}`;
      return;
    }
    const pg = +b.dataset.page, q = b.dataset.q;
    if (!q) { if (pg < 1 || pg > t.norm.length) { b.classList.add("unverified"); b.title = "Page does not exist in this PDF"; } return; }
    const r = locateQuote(t, q, pg);
    if (!r) { b.classList.add("unverified"); b.title = `Quote not found in the PDF — treat this claim with care:\n“${q}”`; return; }
    if (r.page !== pg) b.dataset.page = r.page;
    b.title = `${r.exact ? "✓ Verified" : "≈ Partly matched"} · page ${r.page}\n“${q}”`;
  });
}
async function jumpToQuote(page, q) {
  const box = $("#pdf"); scrollToPage(page);
  let pg;
  for (let i = 0; i < 80; i++) {
    pg = $(`.page[data-n="${page}"]`);
    if (pg && $('.textLayer[data-ready="1"]', pg)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!pg) return;
  $$(".cite-hit").forEach((s) => s.classList.remove("cite-hit"));
  const spans = $$(".textLayer span", pg).filter((s) => !s.classList.contains("endOfContent"));
  let joined = ""; const owner = [];
  spans.forEach((s, i) => { const n = normT(s.textContent); joined += n; for (let k = 0; k < n.length; k++) owner.push(i); });
  let hit = null;
  for (const nd of needles(q || "")) { const at = joined.indexOf(nd); if (at >= 0) { hit = [at, at + nd.length - 1]; break; } }
  if (!hit) { pg.classList.add("cite-flash"); setTimeout(() => pg.classList.remove("cite-flash"), 1500); return; }
  const marked_ = spans.slice(owner[hit[0]], owner[hit[1]] + 1);
  marked_.forEach((s) => s.classList.add("cite-hit"));
  const top = marked_[0].getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - box.clientHeight / 3;
  box.scrollTo({ top, behavior: "smooth" });
  setTimeout(() => marked_.forEach((s) => s.classList.remove("cite-hit")), 6000);
}
/* ---------------- find in the paper (⌘F / Ctrl+F): every match across the PDF, then step through them */
const find = { q: "", hits: [], i: -1 };
const unmarkFind = () => $$(".find-hit, .find-cur").forEach((s) => s.classList.remove("find-hit", "find-cur"));
function openFind() {
  const bar = $("#findbar"); if (!bar) return false;
  bar.classList.remove("hidden");
  const inp = $("#find-in"); inp.focus(); inp.select();
  return true;
}
function closeFind() {
  $("#findbar")?.classList.add("hidden");
  unmarkFind();
  Object.assign(find, { q: "", hits: [], i: -1 });
}
async function runFind(q) {
  const t = await getPageTexts(); if (!t) return;
  const n = normT(q); find.q = n; find.hits = []; find.i = -1;
  if (n.length >= 1) t.norm.forEach((pg, k) => { for (let at = pg.indexOf(n), j = 0; at >= 0; at = pg.indexOf(n, at + n.length), j++) find.hits.push({ page: k + 1, j }); });
  if (!find.hits.length) { $("#find-n").textContent = n ? "No matches" : ""; unmarkFind(); return; }
  // start from the page you are on
  const cur = curPage(); const k = find.hits.findIndex((h) => h.page >= cur);
  stepFind(0, k < 0 ? 0 : k);
}
async function stepFind(d, to) {
  if (!find.hits.length) return;
  find.i = to ?? (find.i + d + find.hits.length) % find.hits.length;
  const h = find.hits[find.i];
  $("#find-n").textContent = `${find.i + 1} / ${find.hits.length}`;
  const box = $("#pdf"); let pg = $(`.page[data-n="${h.page}"]`);
  if (!pg || !$('.textLayer[data-ready="1"]', pg)) scrollToPage(h.page);
  for (let i = 0; i < 80; i++) {
    pg = $(`.page[data-n="${h.page}"]`);
    if (pg && $('.textLayer[data-ready="1"]', pg)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!pg || find.hits[find.i] !== h) return;
  unmarkFind();
  const spans = $$(".textLayer span", pg).filter((x) => !x.classList.contains("endOfContent"));
  let joined = ""; const owner = [];
  spans.forEach((x, i) => { const t = normT(x.textContent); joined += t; for (let k = 0; k < t.length; k++) owner.push(i); });
  let cur = null;
  for (let at = joined.indexOf(find.q), j = 0; at >= 0; at = joined.indexOf(find.q, at + find.q.length), j++) {
    const run = spans.slice(owner[at], owner[at + find.q.length - 1] + 1);
    run.forEach((x) => x.classList.add(j === h.j ? "find-cur" : "find-hit"));
    if (j === h.j) cur = run[0];
  }
  if (!cur) return jumpPage(h.page);
  const top = cur.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - box.clientHeight / 3;
  box.scrollTo({ top, behavior: "smooth" });
}
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !e.shiftKey && !e.altKey && state.view === "paper" && $("#pdf")) {
    if (openFind()) e.preventDefault();  // elsewhere (the abstract, a web page) the browser's own find works
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id !== "find-in") return;
  clearTimeout(find.t); find.t = setTimeout(() => runFind(e.target.value), 200);
});
document.addEventListener("keydown", (e) => {
  if (e.target.id !== "find-in") return;
  if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); if (normT(e.target.value) !== find.q) runFind(e.target.value); else stepFind(e.shiftKey ? -1 : 1); }
  if (e.key === "Escape") { e.preventDefault(); closeFind(); }
});
document.addEventListener("click", (e) => {
  if (e.target.closest?.("#find-next")) stepFind(1);
  else if (e.target.closest?.("#find-prev")) stepFind(-1);
  else if (e.target.closest?.("#find-x")) closeFind();
});
document.addEventListener("click", (e) => {
  const b = e.target.closest?.(".cite"); if (!b) return;
  e.preventDefault();
  const go = () => { if (!+b.dataset.page) return toast(b.title || "Location not found in the PDF", 3000); jumpToQuote(+b.dataset.page, b.dataset.q); };
  if (state.view === "web" && b.dataset.q) { webJump(b.dataset.q).then((ok) => { if (!ok) go(); }); return; }
  go();
});

/* ---------------- SSE over fetch (GET or POST) */
async function sse(url, body, on, signal) {
  const res = await fetch(url, { ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}), signal });
  if ((res.headers.get("content-type") || "").includes("application/json")) { on("cached", await res.json()); return; }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = (chunk.match(/^event: (.*)$/m) || [])[1] || "message";
      const data = (chunk.match(/^data: (.*)$/m) || [])[1];
      on(ev, data ? JSON.parse(data) : null);
    }
  }
}

/* ---------------- router */
async function route() {
  const h = location.hash || "#/";
  window.scrollTo(0, 0);
  hideSel();
  const im = h.match(/^#\/import\?(.*)$/);
  if (im) return runUrlImport(im[1]);
  if (h === "#/phone") { history.replaceState(null, "", "#/"); setTimeout(() => openPhone(), 0); return route(); }
  const om = h.match(/^#\/open\?url=(.+)$/);
  if (om) return openFromUrl(decodeURIComponent(om[1]));
  const m = h.match(/^#\/abs\/(.+)$/);
  if (m) return renderPaper(decodeURIComponent(m[1]));
  if (h === "#/bookmarks") state.filter = "bookmarks";
  else if (state.filter === "bookmarks") state.filter = "hot";
  return renderHome();
}
window.addEventListener("hashchange", route);

/* #/open?url=…  (used by the browser extension): arXiv / alphaXiv links open the paper; any other page
   is offered for saving. Saving asks first, because any site could link here. */
const ARXIV_ID_IN_URL = /(?:arxiv\.org|alphaxiv\.org)\/(?:abs|pdf|html|overview)\/((?:[a-z\-]+(?:\.[A-Z]{2})?\/\d{7})|\d{4}\.\d{4,5})(?:v\d+)?/i;
async function openFromUrl(url) {
  const m = url.match(ARXIV_ID_IN_URL);
  if (m) { location.replace("#/abs/" + m[1]); return; }
  if (!/^https?:\/\/\S+$/i.test(url)) { location.replace("#/"); return; }
  history.replaceState(null, "", "#/");
  await renderHome();
  const box = document.createElement("div");
  box.className = "open-ask";
  box.innerHTML = `<b>Save this web page to betaXiv?</b><div class="muted"></div><div class="row"><button class="btn ghost" data-no>Cancel</button><button class="btn primary" data-yes>Save page</button></div>`;
  $(".muted", box).textContent = url;
  document.body.appendChild(box);
  $("[data-no]", box).onclick = () => box.remove();
  $("[data-yes]", box).onclick = () => { box.remove(); saveWebPage(url); };
}

/* ================================================================ HOME */
// Bookmarks, folders and reading-status lists are your own library: sort it, don't recommend inside it
const LIB_SORT = { added: "Recently added", published: "Newest", title: "Title", read: "Last opened" };
const isLibView = () => state.filter === "bookmarks" || !!state.folder || !!state.status;
const libSort = () => (LIB_SORT[lsGet("libSort")] ? lsGet("libSort") : "added");
async function renderHome() {
  document.title = "betaXiv";
  [state.papers, state.folders, state.rec] = await Promise.all([api.get("/api/papers"), api.get("/api/folders"), api.get("/api/recommend")]);
  if (!state.filterTouched && !state.rec.cold && state.filter === "hot") state.filter = "foryou";
  const cats = {};
  state.papers.forEach((p) => (cats[p.primary] = (cats[p.primary] || 0) + 1));
  const catList = Object.entries(cats).sort((a, b) => b[1] - a[1]);
  const cnt = (f) => state.papers.filter(f).length;
  const lib = state.folder || state.status;
  const title = state.folder ? "📁 " + state.folder : state.status ? STATUS[state.status] : state.filter === "bookmarks" ? "Bookmarks" : "Explore";
  view.innerHTML = `
  <div class="home">
    <aside class="side-nav">
      <a href="#/" data-nav class="${state.filter !== "bookmarks" && !lib ? "active" : ""}">⌂ Explore</a>
      <a href="#/bookmarks" class="${state.filter === "bookmarks" && !lib ? "active" : ""}">☆ Bookmarks</a>
      <div class="sec">Reading status</div>
      ${Object.entries(STATUS).map(([k, v]) => `<a href="javascript:void 0" data-status="${k}" class="${state.status === k ? "active" : ""}">${v}<span class="muted" style="margin-left:auto">${cnt((p) => p.status === k)}</span></a>`).join("")}
      <div class="sec">Folders</div>
      ${state.folders.map((f) => `<a href="javascript:void 0" data-folder="${esc(f)}" class="${state.folder === f ? "active" : ""}" title="Right-click to rename / delete">📁 ${esc(f)}<span class="muted" style="margin-left:auto">${cnt((p) => (p.folders || []).includes(f))}</span></a>`).join("")}
      <button class="add" id="new-folder">＋ New folder</button>
      <button class="add" id="side-upload">⤒ Upload PDF</button>
      <button class="add" id="open-import">⤓ Import library</button>
      <div class="sec">Categories</div>
      ${catList.map(([c, n]) => `<a href="javascript:void 0" data-cat="${esc(c)}" class="${state.cat === c ? "active" : ""}">${esc(c)} <span class="muted" style="margin-left:auto">${n}</span></a>`).join("")}
    </aside>
    <section>
      <div class="feed-head">
        <h1>${esc(title)}</h1>
        ${isLibView() ? Object.entries(LIB_SORT).map(([k, v]) => `<button class="chip ${libSort() === k ? "active" : ""}" data-sort="${k}">${v}</button>`).join("") + `<span class="muted feed-count" id="feed-count"></span>`
          : ["foryou", "hot", "new", "views"].map((f) => `<button class="chip ${state.filter === f ? "active" : ""}" data-f="${f}">${{ foryou: "✨ For You", hot: "🔥 Hot", new: "New", views: "Most viewed" }[f]}</button>`).join("")}
        ${state.cat ? `<button class="chip active" data-clear>${esc(state.cat)} ✕</button>` : ""}
      </div>
      ${!lsGet("ax-banner-off") && !lsGet("ax-imported") ? `<div class="banner" id="ax-banner">⤓ <span><b>Bring your alphaXiv library over.</b> Import your bookmarks and folders in one click.</span><button class="btn primary" id="ax-open">Import</button><button class="x" title="Dismiss">✕</button></div>` : ""}
      <div class="feed" id="feed"></div>
    </section>
    <aside class="right-rail">
      <div class="panel"><h4>Your interests</h4>
        ${state.rec.cold ? `<div class="muted" style="font-size:12.5px">Save, like, highlight or chat with a few papers and betaXiv learns what you care about.</div>`
          : `<div class="interests">${state.rec.interests.map((t) => `<span class="ichip">${esc(t)}</span>`).join("")}</div>
             <div class="muted" style="font-size:11.5px;margin:8px 0">Learned from what you save, like, read, highlight and chat about.${state.rec.discover_at ? ` Fresh papers fetched ${ago(state.rec.discover_at)}.` : ""}</div>
             <button class="btn" id="discover" style="width:100%;justify-content:center">✨ Find new papers for me</button>`}
      </div>
      <div class="panel"><h4>Trending in your library</h4><ol id="trend"></ol></div>
      <div class="panel"><h4>Sync</h4>
        <div class="muted" style="font-size:12.5px;margin-bottom:10px">${state.papers.length} papers synced from arXiv. Paste any arXiv ID in search to open it.</div>
        <button class="btn" id="rail-sync" style="width:100%;justify-content:center">Sync more papers</button></div>
    </aside>
  </div>`;
  $$("[data-f]").forEach((b) => (b.onclick = () => { state.filter = b.dataset.f; state.filterTouched = true; renderHome(); }));
  $$("[data-sort]").forEach((b) => (b.onclick = () => { lsSet("libSort", b.dataset.sort); renderHome(); }));
  const disc = $("#discover");
  if (disc) disc.onclick = async () => {
    disc.disabled = true; disc.textContent = "Searching arXiv…";
    const r = await api.post("/api/discover");
    toast(r.query ? `Found ${r.fetched} fresh papers matching your interests` : "Interact with a few papers first", 3500);
    state.filter = "foryou"; state.filterTouched = true; renderHome();
  };
  $$("[data-cat]").forEach((b) => (b.onclick = () => { state.cat = state.cat === b.dataset.cat ? null : b.dataset.cat; renderHome(); }));
  $$("[data-status]").forEach((b) => (b.onclick = () => { state.status = state.status === b.dataset.status ? null : b.dataset.status; state.folder = null; renderHome(); }));
  $$("[data-folder]").forEach((b) => {
    b.onclick = () => { state.folder = state.folder === b.dataset.folder ? null : b.dataset.folder; state.status = null; renderHome(); };
    b.oncontextmenu = async (e) => {
      e.preventDefault(); const name = b.dataset.folder;
      const to = prompt(`Rename folder "${name}" (leave empty to delete it):`, name);
      if (to === null || to === name) return;
      if (to.trim()) await api.post("/api/folders", { action: "rename", name, to: to.trim() });
      else if (confirm(`Delete folder "${name}"? Papers stay in your library.`)) await api.post("/api/folders", { action: "delete", name });
      if (state.folder === name) state.folder = to.trim() || null;
      renderHome();
    };
  });
  $("[data-nav]").onclick = () => { state.folder = null; state.status = null; };
  $("#new-folder").onclick = (e) => {
    const btn = e.currentTarget, inp = document.createElement("input");
    inp.className = "new-folder-in"; inp.placeholder = "Folder name, press Enter";
    btn.replaceWith(inp); inp.focus();
    let done = false;
    const finish = async (ok) => {
      if (done) return; done = true;
      const name = inp.value.trim();
      if (ok && name) { await api.post("/api/folders", { action: "create", name }); toast(`Folder “${name}” created`); }
      renderHome();
    };
    inp.onkeydown = (k) => { if (k.key === "Enter" && !k.isComposing) finish(true); if (k.key === "Escape") finish(false); };
    inp.onblur = () => finish(!!inp.value.trim());
  };
  $("#open-import").onclick = openImport;
  $("#side-upload").onclick = () => $("#upload-in").click();
  if ($("#ax-banner")) { $("#ax-open").onclick = openImport; $("#ax-banner .x").onclick = () => { lsSet("ax-banner-off", 1); $("#ax-banner").remove(); }; }
  const clr = $("[data-clear]"); if (clr) clr.onclick = () => { state.cat = null; renderHome(); };
  $("#rail-sync").onclick = openSync;
  $("#trend").innerHTML = [...state.papers].sort((a, b) => b.hot - a.hot).slice(0, 6)
    .map((p) => `<li><a href="#/abs/${p.id}">${esc(p.title)}</a></li>`).join("");
  drawFeed();
}

// Search: every word of the query must appear (in any order, ignoring case, accents and punctuation; a word may be
// the start of a longer one, and a long word may have one typo). Title matches rank first.
const normQ = (s) => (s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const near = (a, b) => {  // edit distance <= 1
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
};
// words people add from memory that a real title often lacks: they help when present, but are not required
const GENERIC_Q = new Set("paper report technical tech survey study model models approach towards toward new novel using based method a an and the of for in on to with via".split(" "));
function matchScore(p, words, phrase) {
  const title = normQ(p.title), tw = title.split(" ");
  const rest = normQ(p.abstract + " " + p.authors.join(" ") + " " + p.id + " " + (p.folders || []).join(" ") + " " + (p.tags || []).join(" "));
  const glued = title.replace(/ /g, "");
  let score = 0;
  for (const w of words) {
    if (tw.some((x) => x.startsWith(w)) || (w.length >= 3 && glued.includes(w))) score += 3;
    else if (w.length >= 5 && tw.some((x) => near(x, w))) score += 2;
    else if (rest.includes(w)) score += 1;
    else if (!GENERIC_Q.has(w)) return 0;
  }
  return score && score + (title.includes(phrase) ? 3 : 0);
}

function drawFeed() {
  const forYou = !isLibView() && state.filter === "foryou" && state.rec && !state.rec.cold;
  let list = forYou ? [...state.rec.items] : [...state.papers];
  if (state.q.trim() && forYou) {  // searching from For You looks through the whole library too
    const ids = new Set(list.map((p) => p.id));
    list = list.concat(state.papers.filter((p) => !ids.has(p.id)));
  }
  if (state.filter === "bookmarks") list = list.filter((p) => p.bookmarked);
  if (state.cat) list = list.filter((p) => p.categories.includes(state.cat));
  if (state.folder) list = list.filter((p) => (p.folders || []).includes(state.folder));
  if (state.status) list = list.filter((p) => p.status === state.status);
  const q = state.q.trim().toLowerCase();
  if (q) {
    const phrase = normQ(q), words = phrase.split(" ").filter(Boolean);
    const scored = new Map(list.map((p) => [p, matchScore(p, words, phrase)]));
    list = list.filter((p) => scored.get(p) > 0).sort((a, b) => scored.get(b) - scored.get(a));
  }
  if (q) { /* best match first */ }
  else if (isLibView()) {
    const s = libSort();
    list.sort(s === "title" ? (a, b) => a.title.localeCompare(b.title)
      : s === "published" ? (a, b) => b.published.localeCompare(a.published)
      : s === "read" ? (a, b) => (b.opened_at || 0) - (a.opened_at || 0) || (b.views || 0) - (a.views || 0)
      : (a, b) => (b.added_at || 0) - (a.added_at || 0) || b.published.localeCompare(a.published));
    const fc = $("#feed-count"); if (fc) fc.textContent = `${list.length} paper${list.length === 1 ? "" : "s"}`;
  }
  else if (forYou) { /* already ranked by the recommender */ }
  else if (state.filter === "hot" || state.filter === "foryou") list.sort((a, b) => b.hot - a.hot);
  else if (state.filter === "views") list.sort((a, b) => (b.views || 0) - (a.views || 0));
  else list.sort((a, b) => b.published.localeCompare(a.published));
  const feed = $("#feed"); if (!feed) return;
  if (!list.length) {
    const idm = q.match(ARXIV_RE);
    feed.innerHTML = `<div class="empty">${idm ? `Not in your library yet — <a href="#/abs/${idm[1]}" style="color:var(--accent)">open ${idm[1]}</a> to sync it.` : q ? "Nothing in your library matches." : state.filter === "bookmarks" ? "No bookmarks yet." : "No papers. Click <b>Sync</b> to pull from arXiv."}</div>`;
    drawArxivResults(new Set());
    return;
  }
  feed.innerHTML = list.map((p) => `
    <article class="card" data-id="${p.id}">
      <div>
        <div class="meta">${p.status ? `<span class="status ${p.status}">${STATUS[p.status]}</span>` : ""}<span class="tag prim">${esc(p.primary)}</span>${p.categories.filter((c) => c !== p.primary).slice(0, 2).map((c) => `<span class="tag">${esc(c)}</span>`).join("")}<span>${fmtDate(p.published)}</span><span>· ${srcLabel(p)}</span>
          ${p.offline ? `<span class="offchip" title="Available offline">✈ Offline</span>` : ""}${(p.folders || []).map((f) => `<span class="fchip">📁 ${esc(f)}</span>`).join("")}${(p.tags || []).filter((t) => t !== "olmo").map((t) => `<span class="tagchip">#${esc(t)}</span>`).join("")}</div>
        <h2>${esc(p.title)}</h2>
        <div class="authors">${esc(authorsShort(p.authors))}</div>
        <div class="abs">${esc(p.abstract)}</div>
        ${p.rec ? `<div class="why">✨ ${p.source === "discover" ? "<b>New from arXiv</b> · " : ""}${p.rec.because ? `Similar to <a href="#/abs/${p.rec.because.id}">${esc(p.rec.because.title)}</a>` : "Matches your interests"}${p.rec.terms.length ? ` · ${p.rec.terms.map((t) => `<span class="ichip">${esc(t)}</span>`).join(" ")}` : ""}</div>` : ""}
        <div class="actions">
          <button class="btn ghost ${p.liked ? "on" : ""}" data-like>▲ ${p.likes || 0}</button>
          <button class="btn ghost ${p.bookmarked ? "on" : ""}" data-bm>${p.bookmarked ? "★ Saved" : "☆ Save"}</button>
          <button class="btn ghost" data-org>📁 Organize</button>
          <span class="btn ghost" style="cursor:default">👁 ${p.views || 0}</span>
          ${extLink(p, "btn ghost")}
          ${p.rec ? `<button class="btn ghost" data-dismiss title="Show fewer papers like this">✕ Not interested</button>` : ""}
        </div>
      </div>
      <div class="thumb" data-thumb="${p.id}">loading…</div>
    </article>`).join("");
  drawArxivResults(new Set(list.map((p) => p.id)));
  $$(".card").forEach((c) => {
    const id = c.dataset.id;
    c.onclick = (e) => { if (!e.target.closest("button,a")) location.hash = "#/abs/" + id; };
    const find = () => list.find((x) => x.id === id);
    $("[data-like]", c).onclick = async () => { await api.post(`/api/paper/${id}/like`); renderHome(); };
    $("[data-bm]", c).onclick = async (e) => {
      const p = find(), btn = e.currentTarget;
      const r = await api.post(`/api/paper/${id}/bookmark`); Object.assign(p, r);
      if (!r.bookmarked) { renderHome(); return; }
      btn.textContent = "★ Saved"; toast("Saved · choose folders");
      await openOrganizer(p, btn, () => renderHome(), () => { btn.textContent = p.bookmarked ? "★ Saved" : "☆ Save"; });
      orgPop._changed = true;
    };
    $("[data-org]", c).onclick = (e) => openOrganizer(find(), e.currentTarget, () => renderHome());
    const dm = $("[data-dismiss]", c);
    if (dm) dm.onclick = async () => { await api.post(`/api/paper/${id}/dismiss`); c.style.opacity = .3; toast("Got it — fewer papers like this"); setTimeout(renderHome, 500); };
  });
  observeThumbs();
}

const thumbQ = []; let thumbActive = 0;
const thumbCache = {};
function observeThumbs() {
  const io = new IntersectionObserver((ents) => ents.forEach((e) => {
    if (e.isIntersecting) { io.unobserve(e.target); thumbQ.push(e.target); pumpThumbs(); }
  }), { rootMargin: "200px" });
  $$("[data-thumb]").forEach((el) => {
    if (thumbCache[el.dataset.thumb]) { el.innerHTML = ""; el.appendChild(cloneCanvas(thumbCache[el.dataset.thumb])); }
    else io.observe(el);
  });
}
function cloneCanvas(src) { const c = document.createElement("canvas"); c.width = src.width; c.height = src.height; c.getContext("2d").drawImage(src, 0, 0); return c; }
async function pumpThumbs() {
  while (thumbActive < 2 && thumbQ.length) {
    const el = thumbQ.shift(); thumbActive++;
    (async () => {
      try {
        const doc = await pdfjsLib.getDocument(`/api/pdf/${el.dataset.thumb}`).promise;
        const page = await doc.getPage(1);
        const vp = page.getViewport({ scale: 264 / page.getViewport({ scale: 1 }).width });
        const c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
        thumbCache[el.dataset.thumb] = c;
        el.innerHTML = ""; el.appendChild(cloneCanvas(c));
        doc.destroy();
      } catch (e) { el.textContent = "no preview"; }
      thumbActive--; pumpThumbs();
    })();
  }
}

/* ================================================================ PAPER (reader) */
const svg = (d, s = 18) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`;
const ICON = {
  spread: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M3 5h8v14H3V5Zm2 2v10h4V7H5Zm8-2h8v14h-8V5Zm2 2v10h4V7h-4Z"/></svg>`,
  copy: svg("M9 2h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-2v-2h2V4H9v1H7V4a2 2 0 0 1 2-2ZM5 6h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm0 2v12h10V8H5Z"),
  check: svg("M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z"),
  chat: svg("M5 3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-6.6L7 22v-4H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Zm0 2a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h4v2.1L11.8 16H19a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H5Zm3 4h8v2H8V9Zm0 3h5v2H8v-2Z"),
  skim: svg("M3 5h12v2H3V5Zm0 6h18v2H3v-2Zm0 6h9v2H3v-2Zm15-13 1.2 2.8L22 9l-2.8 1.2L18 13l-1.2-2.8L14 9l2.8-1.2L18 5Z"),
  info: svg("M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm0 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm-1 6h2v7h-2v-7Zm0-3h2v2h-2V7Z"),
  notes: svg("M5 3h10l4 4v5h-2V8h-3V5H5v14h6v2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm14.3 10.3 1.4 1.4-6 6H13v-1.7l6.3-5.7ZM7 10h8v2H7v-2Zm0 4h5v2H7v-2Z"),
  comments: svg("M4 4h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm16 4h0a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-1v3l-4-3h-4l2-2h5V8Z"),
  like: svg("M12 4 4 13h5v7h6v-7h5l-8-9Z", 16),
  bm: svg("M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Zm1 2v12.6l5-2.9 5 2.9V5H7Z", 16),
  bmOn: svg("M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z", 16),
  plane: svg("M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5Z", 16),
  share: svg("M18 2a3 3 0 1 1-2.8 4.1L8.9 9.3a3 3 0 0 1 0 1.4l6.3 3.2A3 3 0 1 1 15 15.3L8.7 12.1a3 3 0 1 1 0-4.2L15 4.7A3 3 0 0 1 18 2Z", 16),
  dl: svg("M11 3h2v9.2l3.3-3.3 1.4 1.4L12 16l-5.7-5.7 1.4-1.4 3.3 3.3V3ZM4 18h16v2H4v-2Z", 16),
  print: svg("M7 3h10v4h2a2 2 0 0 1 2 2v7h-4v5H7v-5H3V9a2 2 0 0 1 2-2h2V3Zm2 2v2h6V5H9Zm0 10v4h6v-4H9Z", 16),
  close: svg("M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z", 16),
  more: svg("M12 6a1.8 1.8 0 1 1 0-3.6A1.8 1.8 0 0 1 12 6Zm0 7.8a1.8 1.8 0 1 1 0-3.6 1.8 1.8 0 0 1 0 3.6Zm0 7.8a1.8 1.8 0 1 1 0-3.6 1.8 1.8 0 0 1 0 3.6Z", 16),
  send: svg("M12 4 5 11l1.4 1.4L11 7.8V20h2V7.8l4.6 4.6L19 11l-7-7Z", 16),
};
const PANELS = {
  chat: { title: "Assistant", icon: ICON.chat, render: () => tabChat() },
  skim: { title: "Skim", icon: ICON.skim, render: () => panelSkim() },
  info: { title: "Paper info", icon: ICON.info, render: () => panelInfo() },
  notes: { title: "Notes", icon: ICON.notes, render: () => tabNotes() },
  comments: { title: "Discussion", icon: ICON.comments, render: () => tabComments() },
};

async function renderPaper(id) {
  view.innerHTML = `<div class="empty" style="margin:40px">Loading ${esc(id)}…</div>`;
  const p = await api.get("/api/paper/" + id);
  if (p.error) { view.innerHTML = `<div class="empty" style="margin:40px">${esc(p.error)}</div>`; return; }
  if (state.pdf) { state.pdf.destroy(); state.pdf = null; }
  Object.assign(state, { paper: p, quote: null, view: "paper", fit: true, skim: null, skimOn: false, structure: null, pageTexts: null, pageTextsP: null });
  document.title = p.title + " | betaXiv";
  view.innerHTML = `
  <div class="paper" id="paper">
    <div class="pdf-pane">
      <div class="pdf-toolbar">
        <a class="tb" href="#/" title="Back to feed">←</a>
        <button class="tb ${p.liked ? "on" : ""}" id="like" title="Like">${ICON.like}<span>${p.likes || 0}</span></button>
        <button class="tb ${p.bookmarked ? "on" : ""}" id="bm" data-org title="Bookmark and choose folders">${p.bookmarked ? ICON.bmOn : ICON.bm}</button>
        <button class="tb ${p.offline ? "on" : ""}" id="offl" title="${p.offline ? "Available offline: kept on your Mac for local mode (click to stop)" : "Make available offline: your Mac keeps a copy for local mode"}">${ICON.plane}</button>
        <button class="tb" id="share" title="Copy link">${ICON.share}</button>
        <div class="seg" id="viewseg"><button data-view="abstract">Abstract</button>${p.has_web ? `<button data-view="web">Web</button><button data-view="paper">PDF</button>` : `<button data-view="paper">Paper</button>`}</div>
        <div class="tb-spacer"></div>
        <div class="pager"><button class="tb" id="prev" title="Previous page">‹</button><input id="pgin" value="1" inputmode="numeric" aria-label="Page"><span id="pgn">/ –</span><button class="tb" id="next" title="Next page">›</button></div>
        <div class="zoomer"><button class="tb" id="zout" title="Zoom out (or ⌘ + scroll)">−</button><button class="tb" id="zreset" title="Fit width"><span id="zl">Fit</span></button><button class="tb" id="zin" title="Zoom in (or ⌘ + scroll)">+</button></div>
        <button class="tb ${lsGet("spread") === "1" ? "on" : ""}" id="spread" title="Two pages side by side">${ICON.spread}</button>
        <a class="tb" id="dl" href="${pdfUrl(p)}" download="${p.id}.pdf" title="Download PDF">${ICON.dl}</a>
        <button class="tb" id="print" title="Print">${ICON.print}</button>
        <button class="tb" id="skim-btn" title="Skim: mark goal, method and result sentences">${ICON.skim}</button>
      </div>
      <div class="pdf-scroll" id="pdf"><div class="empty" style="margin:40px auto;max-width:400px;background:var(--bg)">Fetching PDF from arXiv…</div></div>
      <div class="abs-view hidden" id="absview"></div>
      ${p.has_web ? `<iframe class="web-view hidden" id="webview" title="Web page" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"></iframe>` : ""}
      <button class="jump-back hidden" id="jump-back">↩ Back to where you were</button>
      <div class="findbar hidden" id="findbar"><input id="find-in" placeholder="Find in paper" autocomplete="off" spellcheck="false"><span id="find-n"></span>
        <button class="tb" id="find-prev" title="Previous (⇧↵)">‹</button><button class="tb" id="find-next" title="Next (↵)">›</button><button class="tb" id="find-x" title="Close (Esc)">${ICON.close}</button></div>
    </div>
    <div class="resizer" id="resizer"></div>
    <aside class="side" id="side">
      <div class="side-head"><b id="side-title"></b><span class="tb-spacer"></span>
        <button class="tb" id="side-menu" title="More">${ICON.more}</button><button class="tb" id="side-close" title="Close panel">${ICON.close}</button></div>
      <div class="tab-body" id="tab"></div>
    </aside>
    <nav class="rail" id="rail">${Object.entries(PANELS).map(([k, v]) => `<button data-panel="${k}" title="${v.title}">${v.icon}<span class="badge" id="badge-${k}"></span></button>`).join("")}</nav>
  </div>`;
  updateBadges();
  $("#like").onclick = async () => { const r = await api.post(`/api/paper/${p.id}/like`); Object.assign(p, r); $("#like span").textContent = r.likes; $("#like").classList.toggle("on", !!r.liked); };
  const bmIcon = () => { $("#bm").innerHTML = p.bookmarked ? ICON.bmOn : ICON.bm; $("#bm").classList.toggle("on", !!p.bookmarked); };
  $("#bm").onclick = async (e) => {
    const btn = e.currentTarget;
    if (!orgPop.classList.contains("hidden")) { closeOrganizer(); return; }
    if (!p.bookmarked) { Object.assign(p, await api.post(`/api/paper/${p.id}/bookmark`)); bmIcon(); toast("Bookmarked · choose folders"); }
    openOrganizer(p, btn, null, bmIcon);
  };
  $("#offl").onclick = async () => {
    Object.assign(p, await api.post(`/api/paper/${p.id}/offline`, { on: !p.offline }));
    $("#offl").classList.toggle("on", !!p.offline);
    $("#offl").title = p.offline ? "Available offline: kept on your Mac for local mode (click to stop)" : "Make available offline: your Mac keeps a copy for local mode";
    toast(p.offline ? "Available offline · your Mac copies it within 10 minutes" : "No longer kept offline");
  };
  $("#share").onclick = () => navigator.clipboard.writeText(location.href).then(() => toast("Link copied"));
  $$("#viewseg button").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
  $("#zin").onclick = () => zoom(0.15); $("#zout").onclick = () => zoom(-0.15);
  $("#pdf").addEventListener("wheel", wheelZoom, { passive: false });
  $("#zreset").onclick = () => { state.fit = true; layoutPages(); };
  $("#spread").onclick = () => {
    const on = lsGet("spread") !== "1"; lsSet("spread", on ? 1 : 0);
    $("#spread").classList.toggle("on", on);
    const n = curPage(); state.fit = true; layoutPages().then(() => jumpPage(n));
  };
  // while a smooth scroll is still running, step from where it is heading, not from where it is
  const navBase = () => (state.nav && Date.now() - state.nav.t < 700 ? state.nav.n : curPage());
  // two-page view steps a whole row
  const step = () => ($("#pdf")?.classList.contains("spread") ? 2 : 1);
  $("#prev").onclick = () => scrollToPage(navBase() - step());
  $("#next").onclick = () => scrollToPage(navBase() + step());
  $("#pgin").onkeydown = (e) => { if (e.key === "Enter") { scrollToPage(+e.target.value || 1); e.target.blur(); } };
  $("#print").onclick = () => printPDF(p.id);
  $("#skim-btn").onclick = () => { setSkim(!state.skimOn); if (state.skimOn) showPanel("skim"); };
  $$("#rail button").forEach((b) => (b.onclick = () => (state.tab === b.dataset.panel && !$("#paper").classList.contains("side-closed") ? closeSide() : showPanel(b.dataset.panel))));
  $("#side-close").onclick = closeSide;
  $("#side-menu").onclick = (e) => openSideMenu(e.currentTarget);
  $("#jump-back").onclick = () => { const b = $("#pdf"); b.scrollTo({ top: state.backTop, behavior: "smooth" }); $("#jump-back").classList.add("hidden"); };
  if (!p.status) api.post(`/api/paper/${p.id}/meta`, { status: "reading" }).then((r) => { p.status = r.status; });
  initResizer();
  setView(p.has_web ? "web" : "paper");
  showPanel(p.chat.messages.length ? "chat" : lsGet("panel") || "chat");
  loadPDF(p.id);
  getStructure();
  api.get(`/api/skim/${p.id}`).then((r) => { if (state.paper === p && r.items) { state.skim = r.items; if (state.tab === "skim") panelSkim(); } });
}

function updateBadges() {
  const p = state.paper; if (!p) return;
  drawWebHighlights();
  const set = (k, n) => { const b = $("#badge-" + k); if (b) { b.textContent = n || ""; b.classList.toggle("on", !!n); } };
  set("notes", p.annotations.length + (p.notes_text?.trim() ? 1 : 0));
  set("comments", p.comments.length);
}

function showPanel(name) {
  if (name === "overview") { setView("abstract"); name = "info"; }
  state.tab = name;
  lsSet("panel", name === "comments" ? "chat" : name);
  $("#paper")?.classList.remove("side-closed");
  $$("#rail button").forEach((b) => b.classList.toggle("active", b.dataset.panel === name));
  $("#side-title").textContent = PANELS[name].title;
  PANELS[name].render();
}
const showTab = showPanel; // older call sites

function closeSide() { $("#paper").classList.add("side-closed"); $$("#rail button").forEach((b) => b.classList.remove("active")); }

function openSideMenu(anchor) {
  const items = {
    chat: [["New chat", async () => {
        const had = state.paper.chat.messages.length;
        state.paper.chat = await api.post(`/api/chat/${state.paper.id}/reset`); tabChat();
        if (had) toast("The earlier chat is kept in History");
      }],
      [`History${state.paper?.chat?.archive?.length ? ` (${state.paper.chat.archive.length})` : ""}`, () => chatHistory()],
      ["Copy chat as Markdown", () => { const md = state.paper.chat.messages.map((m) => (m.role === "user" ? `**You:** ${m.quote ? `> ${m.quote}\n\n` : ""}${m.text}` : `**betaXiv AI:**\n\n${answerMarkdown(m.text)}`)).join("\n\n---\n\n"); navigator.clipboard.writeText(md).then(() => toast("Chat copied")); }]],
    skim: [["Skim again", () => runSkim(true)], [state.skimOn ? "Hide marks on the PDF" : "Show marks on the PDF", () => setSkim(!state.skimOn)]],
    notes: [["Copy notes as Markdown", () => $("#exp-notes")?.click()]],
    info: [["Copy BibTeX", () => navigator.clipboard.writeText(bibtex(state.paper)).then(() => toast("BibTeX copied"))]],
    comments: [],
  }[state.tab] || [];
  if (!items.length) return toast("Nothing here yet");
  orgPop.innerHTML = items.map(([t], i) => `<button class="menu-item" data-i="${i}">${esc(t)}</button>`).join("");
  $$(".menu-item", orgPop).forEach((b) => (b.onclick = () => { closeOrganizer(); items[+b.dataset.i][1](); }));
  orgPop._onClose = null; orgPop.classList.remove("hidden");
  const r = anchor.getBoundingClientRect();
  orgPop.style.left = Math.max(8, r.right - 220) + "px"; orgPop.style.top = r.bottom + 6 + "px";
}

/* ---------------- Web view: a saved web page, live with its own scripts, on another local origin.
   The reader and the page only exchange postMessage (see static/bridge.js). */
const webWin = () => $("#webview")?.contentWindow;
const webPost = (m) => { const p = state.paper, w = webWin(); if (w && p?.web_origin) w.postMessage({ bx: 1, ...m }, p.web_origin); };
function loadWebView(wv) {
  const p = state.paper;
  state.webReady = new Promise((r) => (state.webReadyR = r));
  wv.onload = () => { webPost({ type: "hello" }); drawWebHighlights(); };
  wv.src = p.web_origin ? `${p.web_origin}/${p.id}` : `/api/web/${p.id}${p.synced_at ? "?v=" + p.synced_at : ""}`;
}
let webFindN = 0;
const webFinds = {};
async function webJump(q) {
  if (!webWin() || !state.paper?.web_origin) return false;
  // the live page may still be loading from its site
  await Promise.race([state.webReady, new Promise((r) => setTimeout(r, 8000))]);
  webPost({ type: "hello" });
  return new Promise((res) => {
    const id = ++webFindN; webFinds[id] = res;
    webPost({ type: "find", id, q });
    setTimeout(() => { if (webFinds[id]) { delete webFinds[id]; res(false); } }, 1500);
  });
}
function drawWebHighlights() {
  const p = state.paper; if (!p || !$("#webview")) return;
  webPost({ type: "marks", items: p.annotations.map((a) => ({ id: a.id, color: a.color || "yellow", text: a.text, note: a.note || "", open: state.openNote === a.id })) });
}
// show one note (the highlight you clicked) or none
function setOpenNote(id) {
  const p = state.paper; if (!p || state.openNote === (id || null)) return;
  const pages = new Set([state.openNote, id].map((x) => p.annotations?.find((a) => a.id === x)?.page).filter(Boolean));
  state.openNote = id || null;
  pages.forEach((n) => drawHighlights($(`.page[data-n="${n}"]`)));
  drawWebHighlights();
}
const clearSelections = () => { window.getSelection().removeAllRanges(); webPost({ type: "clearsel" }); };
window.addEventListener("message", async (e) => {
  const p = state.paper, wv = $("#webview"), m = e.data;
  if (!p || !wv || e.source !== wv.contentWindow || e.origin !== p.web_origin || !m || m.bx !== 1) return;
  const fr = wv.getBoundingClientRect();
  if (m.type === "ready") { state.webReadyR?.(); drawWebHighlights(); }
  else if (m.type === "found") { webFinds[m.id]?.(m.ok); delete webFinds[m.id]; }
  else if (m.type === "down") { hideSel(); hideHlPop(); closeOrganizer(); closeNoteEditor(true); }
  else if (m.type === "scroll") hideHlPop();
  else if (m.type === "selmove") followSel(m.rect ? { left: fr.left + m.rect.left, top: fr.top + m.rect.top, right: fr.left + m.rect.right, bottom: fr.top + m.rect.bottom, width: m.rect.width, height: m.rect.bottom - m.rect.top } : null, fr);
  else if (m.type === "nosel") { hideSel(); setOpenNote(null); }
  else if (m.type === "noteclick") { const a = p.annotations.find((x) => x.id === m.id); if (a) editAnnotationNote(a, { left: fr.left + m.rect.left, top: fr.top + m.rect.top, right: fr.left + m.rect.right, bottom: fr.top + m.rect.top, width: m.rect.width }); }
  else if (m.type === "hlclick") { const a = p.annotations.find((x) => x.id === m.id); if (a) { setOpenNote(a.id); showHlPop(a, { clientX: m.x + fr.left, clientY: m.y + fr.top }); } }
  else if (m.type === "sel") {
    const text = String(m.text || "").replace(/\s+/g, " ").slice(0, 1500); if (!text) return;
    const t = await getPageTexts(); const loc = t && locateQuote(t, text, 1);
    state.sel = { text, page: loc?.page || 1, rects: [], web: true };
    const r = m.rect;
    showSelPop({ left: fr.left + r.left, top: fr.top + r.top, right: fr.left + r.right, bottom: fr.top + r.bottom, width: r.width, height: r.bottom - r.top });
  }
});

function setView(v) {
  state.view = v;
  $$("#viewseg button").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  $("#pdf").classList.toggle("hidden", v !== "paper");
  $("#absview").classList.toggle("hidden", v !== "abstract");
  const wv = $("#webview");
  if (wv) { wv.classList.toggle("hidden", v !== "web"); if (v === "web" && !wv.src) loadWebView(wv); }
  $$(".pager,.zoomer").forEach((x) => x.classList.toggle("dim", v !== "paper"));
  if (v === "abstract") renderAbstractView();
}

function initResizer() {
  const r = $("#resizer"), paper = $("#paper");
  r.onmousedown = (e) => {
    e.preventDefault();
    const move = (ev) => paper.style.setProperty("--right-w", Math.min(Math.max(window.innerWidth - ev.clientX - 48, 320), window.innerWidth - 420) + "px");
    const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); };
    document.addEventListener("mousemove", move); document.addEventListener("mouseup", up);
  };
}

function printPDF(id) {
  const f = document.createElement("iframe");
  f.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  f.src = pdfUrl(state.paper?.id === id ? state.paper : id);
  f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { window.open(f.src, "_blank"); } setTimeout(() => f.remove(), 60000); };
  document.body.appendChild(f);
}

function bibtex(p) {
  const key = (p.authors[0] || "anon").split(" ").pop().toLowerCase().replace(/[^a-z]/g, "") + p.published.slice(0, 4) + (p.title.split(/\s+/).find((w) => w.length > 3) || "").toLowerCase().replace(/[^a-z]/g, "");
  if (isLocal(p)) return `@misc{${key},\n  title={${p.title}},\n  author={${p.authors.join(" and ")}},\n  year={${p.published.slice(0, 4)}}\n}`;
  return `@misc{${key},\n  title={${p.title}},\n  author={${p.authors.join(" and ")}},\n  year={${p.published.slice(0, 4)}},\n  eprint={${p.id}},\n  archivePrefix={arXiv},\n  primaryClass={${p.primary}},\n  url={https://arxiv.org/abs/${p.id}}\n}`;
}

/* ---------------- PDF viewer */
async function loadPDF(id) {
  const box = $("#pdf");
  try {
    if (state.pdf) { state.pdf.destroy(); state.pdf = null; }
    const doc = await pdfjsLib.getDocument(pdfUrl(state.paper?.id === id ? state.paper : id)).promise;
    if (state.paper?.id !== id) { doc.destroy(); return; }  // another paper was opened meanwhile
    doc.paperId = id; state.pdf = doc;
  } catch (e) { box.innerHTML = `<div class="empty" style="margin:40px">Could not load PDF: ${esc(e.message)}</div>`; return; }
  await layoutPages();
  resumeReading(id);
  ensureTextUploaded().then(() => { verifyCites($("#tab") || document); if (state.view === "abstract") renderAbstractView(); });
  box.onscroll = () => { const n = curPage(); const i = $("#pgin"); if (i && document.activeElement !== i) i.value = n; savePositionSoon(); };
  let w = box.clientWidth, t;
  new ResizeObserver(() => {
    if (!state.fit || Math.abs(box.clientWidth - w) < 24 || !box.clientWidth) return;
    w = box.clientWidth; clearTimeout(t); t = setTimeout(layoutPages, 200);
  }).observe(box);
}
/* Where you left off: kept on the server, so the Mac and the phone pick up from the same place. */
function readingPosition() {
  const box = $("#pdf"); if (!box || !state.pdf) return null;
  const y = box.scrollTop + 12; let at = null;
  for (const pg of $$(".page", box)) { if (pageTop(pg) <= y) at = pg; else break; }
  if (!at) return null;
  return { page: +at.dataset.n, frac: Math.max(0, Math.min(1, (y - pageTop(at)) / at.offsetHeight)) };
}
function savePosition(beacon) {
  const id = state.pdf?.paperId, pos = readingPosition(); if (!id || !pos) return;
  const last = state.savedPos;
  if (last && last.id === id && last.page === pos.page && Math.abs(last.frac - pos.frac) < 0.02) return;
  state.savedPos = { id, ...pos };
  fetch(`/api/paper/${id}/position`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pos), keepalive: !!beacon }).catch(() => {});
}
function savePositionSoon() { if (state.resuming) return; clearTimeout(state.posT); state.posT = setTimeout(savePosition, 1500); }
addEventListener("pagehide", () => savePosition(true));
document.addEventListener("visibilitychange", () => { if (document.hidden) savePosition(true); });
function resumeReading(id) {
  const p = state.paper, pos = p?.id === id && p.position, box = $("#pdf");
  state.savedPos = pos ? { id, page: pos.page, frac: pos.frac } : null;
  if (!pos || !box || (pos.page <= 1 && pos.frac < 0.05)) return;
  const pg = $(`.page[data-n="${pos.page}"]`); if (!pg) return;
  state.resuming = true;  // the jump itself is not a new position
  box.scrollTop = pageTop(pg) + pos.frac * pg.offsetHeight - 12;
  setTimeout(() => (state.resuming = false), 300);
  state.backTop = 0;
  const jb = $("#jump-back"); jb.textContent = `↑ Back to the beginning (resumed at page ${pos.page})`; jb.classList.remove("hidden");
  clearTimeout(jb._t); jb._t = setTimeout(() => jb.classList.add("hidden"), 7000);
}
function curPage() {
  const box = $("#pdf"); if (!box) return 1;
  const mid = box.scrollTop + box.clientHeight / 3; let cur = 1, top = -1;
  // in two-page view both pages of a row share a top: report the left one
  $$(".page", box).forEach((pg, i) => { if (pg.offsetTop <= mid && pg.offsetTop > top) { cur = i + 1; top = pg.offsetTop; } });
  return cur;
}

async function layoutPages() {
  const box = $("#pdf"); const pdf = state.pdf; if (!box || !pdf) return;
  const keepRatio = box.scrollHeight ? box.scrollTop / box.scrollHeight : 0;
  const first = await pdf.getPage(1);
  const unit = first.getViewport({ scale: 1 });
  const two = lsGet("spread") === "1" && pdf.numPages > 1;
  box.classList.toggle("spread", two);
  if (state.fit) state.scale = Math.max(0.3, Math.min(3, two ? ((box.clientWidth || 700) - 48) / (2 * unit.width) : ((box.clientWidth || 700) - 36) / unit.width));
  const base = first.getViewport({ scale: state.scale });
  box.innerHTML = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const d = document.createElement("div");
    d.className = "page"; d.dataset.n = i;
    d.style.width = base.width + "px"; d.style.height = base.height + "px";
    d.innerHTML = `<div class="loading">Page ${i}</div>`;
    box.appendChild(d);
  }
  $("#pgn").textContent = `/ ${pdf.numPages}`;
  $("#zl").textContent = state.fit ? "Fit" : Math.round(state.scale * 100) + "%";
  box.scrollTop = keepRatio * box.scrollHeight;
  observePages(box);
  drawCommentMarks();
}
// render pages as they come near the viewport
function observePages(box) {
  state.pageIO?.disconnect();
  const io = state.pageIO = new IntersectionObserver((ents) => ents.forEach((e) => {
    if (e.isIntersecting && !e.target.dataset.done) { e.target.dataset.done = 1; renderPage(e.target); }
  }), { root: box, rootMargin: "600px 0px" });
  $$(".page", box).forEach((el) => io.observe(el));
}

async function renderPage(el) {
  const pdf = state.pdf; if (!pdf) return;
  const page = await pdf.getPage(+el.dataset.n);
  const vp = page.getViewport({ scale: state.scale });
  const dpr = window.devicePixelRatio || 1;
  el.style.width = vp.width + "px"; el.style.height = vp.height + "px";
  const c = document.createElement("canvas");
  c.width = Math.floor(vp.width * dpr); c.height = Math.floor(vp.height * dpr);
  c.style.width = vp.width + "px"; c.style.height = vp.height + "px";
  await page.render({ canvasContext: c.getContext("2d"), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
  if (state.pdf !== pdf || vp.scale !== state.scale) return;
  el.innerHTML = ""; el.appendChild(c);
  const tl = document.createElement("div");
  tl.className = "textLayer"; tl.style.width = vp.width + "px"; tl.style.height = vp.height + "px";
  tl.style.setProperty("--scale-factor", vp.scale);
  el.appendChild(tl);
  await pdfjsLib.renderTextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp, textDivs: [] }).promise;
  tl.dataset.ready = "1";
  renderLinks(page, vp, el);
  drawCommentMarks();
  drawHighlights(el);
  if (state.skimOn) drawSkim(el);
}

// clickable links inside the PDF: internal jumps (sections, citations, figures) and external URLs
async function renderLinks(page, vp, el) {
  let annots = [];
  try { annots = await page.getAnnotations({ intent: "display" }); } catch (e) { return; }
  const lay = document.createElement("div"); lay.className = "linkLayer";
  for (const a of annots) {
    if (a.subtype !== "Link") continue;
    const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
    const link = document.createElement("a");
    link.className = "pdf-link";
    Object.assign(link.style, { left: Math.min(x1, x2) + "px", top: Math.min(y1, y2) + "px", width: Math.abs(x2 - x1) + "px", height: Math.abs(y2 - y1) + "px" });
    if (a.url && /^(https?:|mailto:)/i.test(a.url)) { link.href = a.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.title = a.url; }
    else if (a.dest) { link.href = "#"; link.onclick = (e) => { e.preventDefault(); goToDest(a.dest); }; }
    else continue;
    lay.appendChild(link);
  }
  if (lay.childNodes.length) el.appendChild(lay);
}
async function goToDest(dest) {
  const pdf = state.pdf, box = $("#pdf");
  try {
    const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
    if (!explicit) return;
    const n = (await pdf.getPageIndex(explicit[0])) + 1;
    const pg = await pdf.getPage(n);
    const vp = pg.getViewport({ scale: state.scale });
    const kind = explicit[1]?.name;
    const y = kind === "XYZ" ? explicit[3] : kind === "FitH" || kind === "FitBH" ? explicit[2] : null;
    const [, vy] = vp.convertToViewportPoint(0, y ?? vp.viewBox[3]);
    const pageEl = $(`.page[data-n="${n}"]`); if (!pageEl) return;
    state.backTop = box.scrollTop;
    box.scrollTo({ top: pageEl.offsetTop + Math.max(0, vy) - 60, behavior: "smooth" });
    const jb = $("#jump-back"); jb.textContent = "↩ Back to where you were"; jb.classList.remove("hidden");
    clearTimeout(jb._t); jb._t = setTimeout(() => jb.classList.add("hidden"), 9000);
  } catch (e) {}
}

/* Zoom keeps the point under the cursor (or the middle of the view) where it is. While zooming, the pages
   already drawn are stretched; once zooming pauses, the visible pages are drawn again at the new size. */
const ZOOM_MIN = 0.5, ZOOM_MAX = 4;
function zoomTo(scale, ax, ay) {
  const box = $("#pdf"); if (!box || !state.pdf) return;
  scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
  const r = scale / state.scale; if (Math.abs(r - 1) < 1e-3) return;
  const br = box.getBoundingClientRect();
  if (ax == null) { ax = box.clientWidth / 2; ay = box.clientHeight / 2; }
  // the page under the anchor, and where in it the anchor is
  let anchor = null;
  for (const el of $$(".page", box)) {
    const pr = el.getBoundingClientRect();
    if (pr.bottom >= br.top + ay && (pr.right >= br.left + ax || !box.classList.contains("spread"))) { anchor = { el, fx: (br.left + ax - pr.left) / pr.width, fy: (br.top + ay - pr.top) / pr.height }; break; }
  }
  state.fit = false; state.scale = scale;
  state.pageIO?.disconnect();
  for (const el of $$(".page", box)) {
    el.style.width = parseFloat(el.style.width) * r + "px"; el.style.height = parseFloat(el.style.height) * r + "px";
    const c = el.querySelector("canvas");
    if (c) { c.style.width = "100%"; c.style.height = "100%"; }
    // text, links and marks are drawn again with the page; hide them while they do not fit
    for (const x of el.children) if (x !== c && !x.classList.contains("loading")) x.style.visibility = "hidden";
    el.dataset.done = "";
  }
  if (anchor) {
    const pr = anchor.el.getBoundingClientRect();
    box.scrollLeft += pr.left + anchor.fx * pr.width - (br.left + ax);
    box.scrollTop += pr.top + anchor.fy * pr.height - (br.top + ay);
  }
  $("#zl").textContent = Math.round(scale * 100) + "%";
  clearTimeout(state.zoomT);
  state.zoomT = setTimeout(() => { observePages(box); drawCommentMarks(); }, 180);
}
function zoom(d) { zoomTo(state.scale + d); }
// Cmd / Ctrl + scroll wheel, and trackpad pinch (which browsers report as Ctrl + wheel)
function wheelZoom(e) {
  if (!(e.ctrlKey || e.metaKey) || state.view !== "paper") return;
  e.preventDefault();
  const box = e.currentTarget, br = box.getBoundingClientRect();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * box.clientHeight : e.deltaY;
  zoomTo(state.scale * Math.exp(-Math.max(-25, Math.min(25, dy)) * 0.01), e.clientX - br.left, e.clientY - br.top);
}
// jump without animation (after the layout changes)
// a page's top inside the scroll box (offsetTop counts from the pane, toolbar included)
function pageTop(pg) { const box = $("#pdf"); return pg.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop; }
function jumpPage(n) { const pg = $(`.page[data-n="${n}"]`); if (pg) $("#pdf").scrollTop = pageTop(pg) - 12; }
function scrollToPage(n) {
  if (state.view !== "paper") setView("paper");
  n = Math.max(1, Math.min(n, state.pdf?.numPages || n));
  state.nav = { n, t: Date.now() };
  const pi = $("#pgin"); if (pi) pi.value = n;
  const pg = $(`.page[data-n="${n}"]`); if (pg) $("#pdf").scrollTo({ top: pageTop(pg) - 12, behavior: "smooth" });
}

// Dragging past the end of a line lands on blank space, where the browser drops the last letter or jumps
// several lines ahead. While you drag, if the pointer is in the blank space to the right of a line,
// end the selection right after that line's last letter.
{
  let drag = null, fixing = false;
  document.addEventListener("pointerdown", (e) => { drag = e.button === 0 && e.target.closest?.(".textLayer") ? { x: e.clientX, y: e.clientY } : null; });
  document.addEventListener("pointermove", (e) => { if (drag && e.buttons & 1) { drag.x = e.clientX; drag.y = e.clientY; requestAnimationFrame(snapToLineEnd); } });
  document.addEventListener("pointerup", (e) => { if (drag) { drag.x = e.clientX; drag.y = e.clientY; snapToLineEnd(); } drag = null; }, true);
  document.addEventListener("selectionchange", () => { if (drag && !fixing) snapToLineEnd(); });
  function lineEndAt(x, y) {
    const page = document.elementsFromPoint(x, y).find((el) => el.classList?.contains("page"));
    const tl = page?.querySelector(".textLayer"); if (!tl) return null;
    let best = null, bestRight = -Infinity;
    for (const sp of tl.querySelectorAll("span")) {
      if (!sp.firstChild || sp.firstChild.nodeType !== Node.TEXT_NODE || !sp.textContent.trim()) continue;
      const r = sp.getBoundingClientRect();
      if (y < r.top || y > r.bottom) continue;
      if (x >= r.left && x <= r.right) return null; // over text: the browser handles it
      if (r.right < x && r.right > bestRight) { best = sp; bestRight = r.right; }
    }
    return best;
  }
  function snapToLineEnd() {
    if (!drag) return;
    const sel = getSelection(); if (!sel.rangeCount || sel.isCollapsed && !sel.anchorNode) return;
    const sp = lineEndAt(drag.x, drag.y); if (!sp) return;
    const node = sp.firstChild, len = node.textContent.replace(/\s+$/, "").length;
    if (sel.focusNode === node && sel.focusOffset === len) return;
    fixing = true;
    try { sel.extend(node, len); } catch (_) {}
    fixing = false;
  }
}

function drawCommentMarks() {
  const p = state.paper; if (!p) return;
  $$(".cmark").forEach((m) => m.remove());
  const byPage = {};
  p.comments.filter((c) => c.page && !c.parent).forEach((c) => (byPage[c.page] = (byPage[c.page] || 0) + 1));
  Object.entries(byPage).forEach(([n, k]) => {
    const pg = $(`.page[data-n="${n}"]`); if (!pg) return;
    const m = document.createElement("div"); m.className = "cmark"; m.style.top = "12px"; m.textContent = k; m.title = `${k} comment(s)`;
    m.onclick = () => showPanel("comments"); pg.appendChild(m);
  });
}

/* ---------------- text-span matching (shared by jumps and skim marks) */
function spansFor(pageEl, q) {
  const spans = $$(".textLayer span", pageEl).filter((s) => !s.classList.contains("endOfContent"));
  let joined = ""; const owner = [];
  spans.forEach((s, i) => { const n = normT(s.textContent); joined += n; for (let k = 0; k < n.length; k++) owner.push(i); });
  for (const nd of needles(q || "")) { const at = joined.indexOf(nd); if (at >= 0) return spans.slice(owner[at], owner[at + nd.length - 1] + 1); }
  return [];
}

/* ---------------- highlights (rects stored as fractions of page size, so they survive zoom) */
function drawHighlights(pageEl) {
  const p = state.paper; if (!p || !pageEl) return;
  $$(".hl, .hl-note", pageEl).forEach((h) => h.remove());
  const n = +pageEl.dataset.n;
  p.annotations.filter((a) => a.page === n).forEach((a) => {
    a.rects.forEach(([x, y, w, h]) => {
      const d = document.createElement("div");
      d.className = `hl ${a.color}`; d.dataset.aid = a.id;
      Object.assign(d.style, { left: x * 100 + "%", top: y * 100 + "%", width: w * 100 + "%", height: h * 100 + "%" });
      pageEl.appendChild(d);
    });
    if (!a.note?.trim() || !a.rects.length) return;
    // notes stay hidden until you click their highlight; a dotted underline marks that one is there
    if (state.openNote !== a.id) { $$(`.hl[data-aid="${a.id}"]`, pageEl).forEach((h) => h.classList.add("has-note")); return; }
    // the open note, just above the first line of its highlight, so it covers no text you are reading
    const c = document.createElement("div");
    c.className = "hl-note"; c.dataset.aid = a.id; c.title = "Click to edit the note";
    c.style.setProperty("--c", HL_COLORS[a.color] || HL_COLORS.yellow);
    Object.assign(c.style, { left: Math.min(a.rects[0][0], 0.6) * 100 + "%", top: Math.min(...a.rects.map((r) => r[1])) * 100 + "%" });
    c.textContent = a.note;
    c.onmousedown = (e) => e.stopPropagation();
    c.onclick = (e) => { e.stopPropagation(); editAnnotationNote(a, c.getBoundingClientRect()); };
    pageEl.appendChild(c);
  });
}
function selectionRects(pageEl) {
  const sel = window.getSelection(); if (!sel.rangeCount) return [];
  const pr = pageEl.getBoundingClientRect();
  const rects = [...sel.getRangeAt(0).getClientRects()]
    .filter((r) => r.width > 1 && r.height > 1 && r.right > pr.left && r.left < pr.right && r.bottom > pr.top && r.top < pr.bottom)
    .map((r) => [(r.left - pr.left) / pr.width, (r.top - pr.top) / pr.height, r.width / pr.width, r.height / pr.height]);
  return rects.filter((a, i) => !rects.some((b, j) => j !== i && b[0] <= a[0] && b[1] <= a[1] && b[0] + b[2] >= a[0] + a[2] && b[1] + b[3] >= a[1] + a[3] && (j < i || b[2] * b[3] > a[2] * a[3])));
}
async function addHighlight(s, color, note = "") {
  const p = state.paper;
  p.annotations = await api.post(`/api/paper/${p.id}/annotations`, { action: "add", page: s.page, rects: s.rects, text: s.text, color, note });
  drawHighlights($(`.page[data-n="${s.page}"]`));
  updateBadges();
  if (state.tab === "notes") tabNotes();
  return p.annotations[p.annotations.length - 1];
}
function flashAnnotation(a) {
  scrollToPage(a.page);
  setTimeout(() => $$(`.hl[data-aid="${a.id}"]`).forEach((h) => { h.classList.remove("flash"); void h.offsetWidth; h.classList.add("flash"); }), 450);
}

/* ---------------- Notes panel: free-form notes + highlights */
function tabNotes() {
  const p = state.paper; const tab = $("#tab");
  const list = [...p.annotations].sort((a, b) => a.page - b.page || (a.rects[0]?.[1] || 0) - (b.rects[0]?.[1] || 0));
  tab.innerHTML = `<div class="notes">
    <textarea class="free-notes" id="free-notes" placeholder="Write your own notes about this paper… (saved automatically)">${esc(p.notes_text || "")}</textarea>
    <div class="notes-h"><span>Highlights · ${list.length}</span>${list.length ? `<button class="btn" id="exp-notes">Copy as Markdown</button>` : ""}</div>
    ${list.map((a) => `<div class="note" data-aid="${a.id}" style="--c:${HL_COLORS[a.color] || "#f7d64a"}">
        <div class="q">“${esc(a.text)}”</div>
        <textarea placeholder="Add a note…">${esc(a.note)}</textarea>
        <div class="ft"><span>p.${a.page} · ${ago(a.ts)}</span><span><button data-ask>✦ Ask AI</button> <button data-del>Delete</button></span></div>
      </div>`).join("") || `<div class="empty" style="padding:24px">Select text in the PDF to highlight it or attach a note.</div>`}
  </div>`;
  const fn = $("#free-notes"); let t;
  fn.oninput = () => { clearTimeout(t); t = setTimeout(async () => { p.notes_text = fn.value; await api.post(`/api/paper/${p.id}/notes`, { text: fn.value }); updateBadges(); }, 700); };
  $$(".note", tab).forEach((el) => {
    const a = p.annotations.find((x) => x.id === el.dataset.aid);
    $(".q", el).onclick = () => flashAnnotation(a);
    const ta = $("textarea", el); let nt;
    const saveNote = async () => { clearTimeout(nt); if (a.note === ta.value) return; a.note = ta.value; await api.post(`/api/paper/${p.id}/annotations`, { action: "update", id: a.id, note: a.note }); updateBadges(); };
    ta.oninput = () => { clearTimeout(nt); nt = setTimeout(saveNote, 600); };
    ta.onblur = saveNote;
    $("[data-del]", el).onclick = async () => {
      p.annotations = await api.post(`/api/paper/${p.id}/annotations`, { action: "delete", id: a.id });
      drawHighlights($(`.page[data-n="${a.page}"]`)); updateBadges(); tabNotes(); toast("Highlight deleted");
    };
    $("[data-ask]", el).onclick = () => { state.quote = { text: a.text, page: a.page }; sendChat(a.note ? `My note on this: "${a.note}". Is my understanding right? Expand on it.` : ""); };
  });
  const ex = $("#exp-notes");
  if (ex) ex.onclick = () => {
    const md = `# ${p.title}\n\n${p.url ? p.url : isLocal(p) ? "Private upload" : `arXiv:${p.id} — https://arxiv.org/abs/${p.id}`}\n\n${p.notes_text ? p.notes_text + "\n\n" : ""}` + list.map((a) => `> ${a.text}\n> — p.${a.page}\n\n${a.note ? a.note + "\n\n" : ""}`).join("");
    navigator.clipboard.writeText(md).then(() => toast("Notes copied as Markdown"));
  };
}

/* ---------------- selection popover: inline ask / note box */
const selPop = $("#sel-pop");
function hideSel() { selPop.classList.add("hidden"); state.selRange = null; }
function placeSelPop(r) {
  const w = selPop.offsetWidth, h = selPop.offsetHeight;
  selPop.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8)) + "px";
  selPop.style.top = (r.bottom + h + 12 < window.innerHeight ? r.bottom + 8 : Math.max(64, r.top - h - 8)) + "px";
}
function showSelPop(r) { $("#sp-in").value = ""; selPop.classList.remove("hidden"); placeSelPop(r); state.selRect = r; }
// While you type a question the popover stays put; otherwise it follows the selection as the view scrolls,
// and closes once the selection has left the view.
function followSel(r, view) {
  if (selPop.classList.contains("hidden") || document.activeElement === $("#sp-in")) return;
  if (!r || (!r.width && !r.height) || r.bottom < view.top || r.top > view.bottom) return hideSel();
  placeSelPop(r); state.selRect = r;
}

/* ---------------- Inline note editor: opens right under the passage (not in the side panel).
   ⌘/Ctrl+Enter or Save saves, Esc or Cancel discards, clicking elsewhere saves what you typed. */
let noteEd = null;
function closeNoteEditor(save) {
  const ed = noteEd; if (!ed) return;
  noteEd = null; ed.el.remove();
  document.removeEventListener("mousedown", ed.outside, true);
  const text = ed.ta.value.trim();
  if (save && (text !== ed.initial || ed.saveEmpty)) ed.onSave(text);
}
function openNoteEditor({ rect, quote, initial = "", color = "yellow", saveEmpty = false, onSave }) {
  closeNoteEditor(true);
  const el = document.createElement("div");
  el.className = "note-ed"; el.style.setProperty("--c", HL_COLORS[color] || HL_COLORS.yellow);
  el.innerHTML = `<div class="ne-q"></div><textarea rows="3" placeholder="Write a note…"></textarea>
    <div class="ne-ft"><span class="ne-hint">⌘↵ save · Esc cancel</span><span><button data-cancel>Cancel</button><button data-save>Save</button></span></div>`;
  $(".ne-q", el).textContent = "“" + (quote.length > 140 ? quote.slice(0, 140) + "…" : quote) + "”";
  const ta = $("textarea", el); ta.value = initial;
  document.body.appendChild(el);
  const w = el.offsetWidth, h = el.offsetHeight;
  el.style.left = Math.max(8, Math.min(rect.left, innerWidth - w - 8)) + "px";
  el.style.top = (rect.bottom + h + 14 < innerHeight ? rect.bottom + 6 : Math.max(64, rect.top - h - 6)) + "px";
  const ed = noteEd = { el, ta, initial: initial.trim(), saveEmpty, onSave,
    outside: (e) => { if (!el.contains(e.target)) closeNoteEditor(true); } };
  setTimeout(() => document.addEventListener("mousedown", ed.outside, true), 0);
  $("[data-save]", el).onclick = () => closeNoteEditor(true);
  $("[data-cancel]", el).onclick = () => closeNoteEditor(false);
  ta.onkeydown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); closeNoteEditor(true); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeNoteEditor(false); }
  };
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}
async function saveAnnotationNote(a, text) {
  const p = state.paper; a.note = text; state.openNote = text ? a.id : null;
  await api.post(`/api/paper/${p.id}/annotations`, { action: "update", id: a.id, note: text });
  drawHighlights($(`.page[data-n="${a.page}"]`)); drawWebHighlights(); updateBadges(); if (state.tab === "notes") tabNotes();
  toast(text ? "Note saved" : "Note removed");
}
function editAnnotationNote(a, rect) {
  openNoteEditor({ rect, quote: a.text, initial: a.note || "", color: a.color, onSave: (t) => saveAnnotationNote(a, t) });
}
// Click a highlight in the PDF to recolor it, edit its note or delete it.
// Highlights don't take pointer events (text under them stays selectable), so hit-test the click instead.
function hlAt(e) {
  const pageEl = e.target.closest?.(".page"); const p = state.paper;
  if (!pageEl || !p?.annotations) return null;
  const r = pageEl.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, n = +pageEl.dataset.n;
  return p.annotations.find((a) => a.page === n && a.rects.some(([rx, ry, rw, rh]) => x >= rx && x <= rx + rw && y >= ry && y <= ry + rh)) || null;
}
function hideHlPop() { $("#hl-pop")?.remove(); }
function showHlPop(a, e) {
  hideHlPop(); hideSel();
  const p = state.paper, pop = document.createElement("div");
  pop.id = "hl-pop"; pop.className = "sel-pop hl-pop";
  pop.innerHTML = `<div class="hl-dots">${Object.entries(HL_COLORS).map(([k, c]) => `<button data-c="${k}" style="--c:${c}" class="${a.color === k ? "on" : ""}" title="${k}"></button>`).join("")}</div>
    <button data-hl="note">✎ ${a.note ? "Edit note" : "Add note"}</button><button data-hl="ask">✦ Ask</button><button data-hl="del">🗑 Delete</button>`;
  document.body.appendChild(pop);
  const w = pop.offsetWidth;
  pop.style.left = Math.max(8, Math.min(e.clientX - w / 2, innerWidth - w - 8)) + "px";
  pop.style.top = Math.min(e.clientY + 14, innerHeight - pop.offsetHeight - 8) + "px";
  const redraw = () => { drawHighlights($(`.page[data-n="${a.page}"]`)); updateBadges(); if (state.tab === "notes") tabNotes(); };
  pop.onclick = async (ev) => {
    const c = ev.target.closest("[data-c]"), b = ev.target.closest("[data-hl]");
    if (c) { a.color = c.dataset.c; hideHlPop(); redraw(); await api.post(`/api/paper/${p.id}/annotations`, { action: "update", id: a.id, color: a.color }); }
    else if (b?.dataset.hl === "del") {
      hideHlPop();
      p.annotations = await api.post(`/api/paper/${p.id}/annotations`, { action: "delete", id: a.id });
      redraw(); toast("Highlight deleted");
    } else if (b?.dataset.hl === "note") {
      hideHlPop(); editAnnotationNote(a, { left: e.clientX - 20, right: e.clientX, top: e.clientY - 4, bottom: e.clientY + 4, width: 20 });
    } else if (b?.dataset.hl === "ask") {
      hideHlPop(); state.quote = { text: a.text, page: a.page }; showPanel("chat"); $("#chat-in")?.focus();
    }
  };
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideHlPop(); });
document.addEventListener("scroll", (e) => { if (e.target.id === "pdf") hideHlPop(); }, true);
document.addEventListener("mouseup", (e) => {
  if (e.target.closest?.("#sel-pop")) return;
  setTimeout(() => {
    const sel = window.getSelection(); const text = sel.toString().trim();
    if (e.target.closest?.(".hl-note, .note-ed")) return;
    if (!text && !e.target.closest?.("#hl-pop")) { const hit = hlAt(e); setOpenNote(hit?.id); if (hit) return showHlPop(hit, e); hideHlPop(); }
    const elOf = (n) => (n?.nodeType === 1 ? n : n?.parentElement);
    const ends = [elOf(sel.anchorNode), elOf(sel.focusNode)];
    const inText = (el) => el?.closest(".textLayer") || (el?.classList?.contains("page") && el);
    const startEl = ends.find(inText);
    if (!text || !startEl) return hideSel();
    const range = sel.getRangeAt(0), pageEl = startEl.closest(".page");
    // the lines around the selection, so a single word is translated in its sense here
    const line = startEl.closest(".textLayer span") || startEl;
    const around = (el, dir) => { let out = "", x = el; while ((x = x?.[dir]) && out.length < 300) out = dir === "previousElementSibling" ? x.textContent + " " + out : out + " " + x.textContent; return out; };
    const ctx = (around(line, "previousElementSibling") + " " + line.textContent + " " + around(line, "nextElementSibling")).replace(/\s+/g, " ").trim();
    state.sel = { text: text.replace(/\s+/g, " ").slice(0, 1500), page: +pageEl.dataset.n, rects: selectionRects(pageEl), ctx };
    showSelPop(range.getBoundingClientRect());
    state.selRange = range.cloneRange();
  }, 10);
});
document.addEventListener("scroll", (e) => {
  if (e.target.id !== "pdf" || !state.selRange) return;
  followSel(state.selRange.getBoundingClientRect(), e.target.getBoundingClientRect());
}, true);
// Note: a note box opens right under the passage; saving highlights it with the note attached
// Translate the selection and keep just the translation as the note of a new highlight
async function translateToNote(s) {
  const p = state.paper;
  toast("Translating…", 30000);
  const r = await api.post("/api/translate", { text: s.text, context: s.ctx || "", lang: lsGet("translateLang") || "Chinese" });
  if (r.error || !r.text) return toast("Translation failed: " + (r.error || "no answer"));
  if (state.paper !== p) return;
  const a = await addHighlight(s, "yellow", r.text);
  state.openNote = a?.id || null;
  drawHighlights($(`.page[data-n="${s.page}"]`)); drawWebHighlights();
  toast("Translation saved as a note");
}
function noteFromSelection(s, rect) {
  openNoteEditor({ rect, quote: s.text, saveEmpty: false,
    onSave: (t) => addHighlight(s, "yellow", t).then(() => toast("Note saved")) });
}
function selSubmit() {
  const s = state.sel; if (!s) return;
  const text = $("#sp-in").value.trim();
  hideSel(); clearSelections();
  state.quote = s; showPanel("chat");
  sendChat(text || "Explain this passage.");
}
$("#sp-send").onclick = selSubmit;
$("#sp-in").onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); selSubmit(); } if (e.key === "Escape") hideSel(); };
selPop.onclick = (e) => {
  const btn = e.target.closest("[data-act]"); if (!btn || !state.sel) return;
  const act = btn.dataset.act, s = state.sel;
  hideSel(); clearSelections();
  if (act === "note") return noteFromSelection(s, state.selRect || btn.getBoundingClientRect());
  if (act === "copy") { navigator.clipboard.writeText(s.text); return toast("Copied"); }
  if (act === "hl") { addHighlight(s, btn.dataset.color); return; }
  if (act === "translate") return translateToNote(s);
  state.quote = s;
  if (act === "comment") { showPanel("comments"); $("#c-text")?.focus(); return; }
  showPanel("chat");
  if (act === "explain") sendChat("Explain this passage in plain terms, including any notation, and how it fits into the paper.");

};

/* ---------------- Abstract view: abstract with page pointers, overview, contents */
const ABS_STOP = new Set("this that with from were have their which these using used into than also more such been only over both other each they them when where there what will based show shows paper model models".split(" "));
function abstractPointers(abs, t) {
  const sents = abs.match(/[^.!?]+[.!?]+(\s|$)/g) || [abs];
  const N = t.norm.length; if (N < 3) return sents.map((s) => [s, 0]);
  const words = (s) => [...new Set((s.toLowerCase().match(/[a-z][a-z0-9\-]{3,}/g) || []).filter((w) => !ABS_STOP.has(w)))];
  const low = t.raw.map((x) => x.toLowerCase());
  const df = {}; const idf = (w) => (df[w] ??= low.filter((x) => x.includes(w)).length) ? Math.log(N / df[w]) : 0;
  return sents.map((s) => {
    const ws = words(s); if (ws.length < 3) return [s, 0];
    const total = ws.reduce((a, w) => a + idf(w), 0) || 1;
    let best = 0, bestScore = 0;
    for (let i = 1; i < N; i++) { // skip page 1, where the abstract itself lives
      const sc = ws.reduce((a, w) => a + (low[i].includes(w) ? idf(w) : 0), 0);
      if (sc > bestScore) { bestScore = sc; best = i + 1; }
    }
    return [s, bestScore / total >= 0.4 ? best : 0];
  });
}
async function renderAbstractView() {
  const p = state.paper, el = $("#absview"); if (!el) return;
  el.innerHTML = `<div class="abs-inner">
    <div class="meta"><span class="tag prim">${esc(p.primary)}</span>${p.categories.filter((c) => c !== p.primary).slice(0, 3).map((c) => `<span class="tag">${esc(c)}</span>`).join("")}<span>${idLabel(p)}</span><span>· ${p.url ? "Published" : isLocal(p) ? "Uploaded" : "Submitted"} ${fmtDate(p.published)}</span></div>
    <h1>${esc(p.title)}</h1>
    <div class="authors-line">${p.authors.map((a) => authorLink(p, a, "author", esc(a))).join("")}</div>
    <div class="abs-actions"><button class="btn primary" id="view-paper">View paper</button><button class="btn" data-org id="abs-org">📁 Organize</button>${extLink(p, "btn")}</div>
    <h3>Abstract</h3><p class="abs-text" id="abs-text">${esc(p.abstract)}</p>
    ${p.comment ? `<div class="muted" style="font-size:12.5px">${esc(p.comment)}</div>` : ""}
    <div id="toc"></div>
    <h3>AI overview</h3><div class="blog" id="blog-body"></div>
    <div id="similar"></div></div>`;
  $("#view-paper").onclick = () => setView("paper");
  $("#abs-org").onclick = (e) => openOrganizer(p, e.currentTarget);
  getPageTexts().then((t) => {
    if (!t || state.paper !== p || !$("#abs-text")) return;
    $("#abs-text").innerHTML = abstractPointers(p.abstract, t).map(([s, pg]) => esc(s) + (pg ? `<button class="cite pref" data-page="${pg}" data-q="" title="Discussed on page ${pg}">p${pg}</button> ` : "")).join("");
  });
  renderTOC($("#toc"));
  renderSimilar($("#similar"));
  if (p.has_blog) streamBlog(false);
  else {
    $("#blog-body").innerHTML = `<div class="gen-box">No AI overview yet.<br><br><button class="btn primary" id="gen">✦ Generate overview</button>
      <div class="muted" style="margin-top:8px;font-size:11.5px">Claude Code reads the full paper locally, about 1–2 minutes.</div></div>`;
    $("#gen").onclick = () => streamBlog(false);
  }
}
const tabOverview = () => { setView("abstract"); };

function renderTOC(el) {
  const p = state.paper;
  getStructure().then((s) => {
    if (!el || !el.isConnected || state.paper !== p || !s?.available) return;
    const secs = s.items.filter((x) => x.kind === "section" && x.level <= 2);
    const figs = s.items.filter((x) => x.kind === "figure"), tabs = s.items.filter((x) => x.kind === "table");
    el.innerHTML = `<details class="toc"><summary>Contents · ${secs.length} sections · ${figs.length} figures · ${tabs.length} tables</summary>
      <div class="toc-secs">${secs.map((x) => `<div class="toc-row l${x.level}">${structChip("sec", x.num)} ${esc(x.title)}</div>`).join("")}</div>
      ${figs.length ? `<div class="toc-h">Figures</div><div class="toc-floats">${figs.map((x) => `<div class="toc-row">${structChip("fig", x.num)} ${esc(x.caption.slice(0, 110))}${x.caption.length > 110 ? "…" : ""}</div>`).join("")}</div>` : ""}
      ${tabs.length ? `<div class="toc-h">Tables</div><div class="toc-floats">${tabs.map((x) => `<div class="toc-row">${structChip("tab", x.num)} ${esc(x.caption.slice(0, 110))}${x.caption.length > 110 ? "…" : ""}</div>`).join("")}</div>` : ""}
    </details>`;
    verifyCites(el);
  });
}
function renderSimilar(el) {
  const p = state.paper;
  api.get(`/api/similar/${p.id}`).then((sim) => {
    if (!el || !el.isConnected || state.paper !== p || !sim.length) return;
    el.innerHTML = `<h3>Related papers</h3><div class="sim-list">${sim.map((s) => `<a class="sim" href="#/abs/${s.id}"><b>${esc(s.title)}</b><span>${esc(s.authors.join(", "))} · ${fmtDate(s.published)}${s.source === "discover" ? " · ✨ new" : ""}</span></a>`).join("")}</div>`;
  });
}

async function streamBlog(regen) {
  const p = state.paper; const body = $("#blog-body"); if (!body) return;
  let md = ""; let raf = 0;
  body.innerHTML = `<div class="status-line" id="bstat"><div class="spinner"></div><span>Claude is reading the paper…</span></div><div id="bmd"></div>`;
  const out = $("#bmd");
  const draw = () => { raf = 0; renderMD(md, out); };
  if (!p.has_blog || regen) await ensureTextUploaded().catch(() => {});
  sse(`/api/blog/${p.id}${regen ? "?regen=1" : ""}`, null, (ev, data) => {
    if (state.paper !== p || !$("#bmd")) return;
    if (ev === "cached") { md = data.markdown; $("#bstat").remove(); draw(); addRegen(); }
    else if (ev === "tool") $("#bstat span").textContent = `Using ${data}…`;
    else if (ev === "delta") { md += data; $("#bstat span").textContent = "Writing…"; if (!raf) raf = requestAnimationFrame(draw); }
    else if (ev === "error") toast("Error: " + data, 5000);
    else if (ev === "done") { $("#bstat")?.remove(); draw(); p.has_blog = md.length > 200; addRegen(); }
  });
  function addRegen() {
    const b = document.createElement("div"); b.style.marginTop = "18px";
    b.innerHTML = `<button class="btn" style="font-family:Inter">↻ Regenerate overview</button>`;
    b.firstChild.onclick = () => streamBlog(true); body.appendChild(b);
  }
}

/* ---------------- Paper info panel */
function panelInfo() {
  const p = state.paper; const tab = $("#tab");
  tab.innerHTML = `<div class="info">
    <div class="info-sec"><div class="muted">${p.url ? "Published" : isLocal(p) ? "Uploaded" : "Submitted"} ${fmtDate(p.published)} · ${isLocal(p) ? srcLabel(p) : `${esc(p.primary)} · ${idLabel(p)}`}</div>
      <div class="chips">${p.authors.slice(0, 12).map((a) => authorLink(p, a, "pchip", `<span class="av-s">${esc(a[0])}</span>${esc(a)}`)).join("")}${p.authors.length > 12 ? `<span class="pchip more" id="more-auth">+${p.authors.length - 12} more</span>` : ""}</div></div>
    <div class="info-sec"><div class="org-line" id="org-line"></div><button class="btn" data-org id="info-org">📁 Organize</button></div>
    <div class="info-sec links" id="info-links">${isLocal(p) ? "" : `<a target="_blank" rel="noopener" href="https://arxiv.org/abs/${p.id}">arXiv abstract ↗</a>`}<a href="/api/pdf/${p.id}" target="_blank">PDF ↗</a></div>
    <div class="info-sec stats"><span>👁 ${p.views || 0} views</span><span>▲ ${p.likes || 0}</span><span>💬 ${p.comments.length}</span><span>🖍 ${p.annotations.length}</span></div>
    <div class="info-sec"><div class="info-h">BibTeX <button class="btn" id="copy-bib">Copy</button></div><pre class="bib">${esc(bibtex(p))}</pre></div>
    <div id="toc"></div>
    <div id="similar"></div>
  </div>`;
  const orgLine = () => { const el = $("#org-line"); if (el) el.innerHTML = (p.status ? `<span class="status ${p.status}">${STATUS[p.status]}</span>` : "") + (p.folders || []).map((f) => `<span class="fchip">📁 ${esc(f)}</span>`).join("") + (p.tags || []).map((t) => `<span class="tagchip">#${esc(t)}</span>`).join("") || `<span class="muted">Not organized yet</span>`; };
  orgLine();
  $("#info-org").onclick = (e) => openOrganizer(p, e.currentTarget, orgLine);
  $("#copy-bib").onclick = () => navigator.clipboard.writeText(bibtex(p)).then(() => toast("BibTeX copied"));
  const more = $("#more-auth"); if (more) more.onclick = () => { more.outerHTML = p.authors.slice(12).map((a) => `<span class="pchip"><span class="av-s">${esc(a[0])}</span>${esc(a)}</span>`).join(""); };
  paperLinks().then((urls) => {
    const el = $("#info-links"); if (!el || state.paper !== p) return;
    el.innerHTML += urls.slice(0, 10).map((u) => `<a target="_blank" rel="noopener noreferrer" href="${esc(u)}">${esc(u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))} ↗</a>`).join("");
  });
  renderTOC($("#toc"));
  renderSimilar($("#similar"));
}

// code / model / data links, read from the PDF's own hyperlinks (exact URLs, unlike wrapped text)
async function paperLinks() {
  const pdf = state.pdf; if (!pdf) return [];
  if (state.linksCache?.pdf === pdf) return state.linksCache.urls;
  const seen = new Map(); // url -> first page; the paper's own links come first (title page, footnotes)
  for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
    const an = await (await pdf.getPage(i)).getAnnotations().catch(() => []);
    an.forEach((a) => a.url && /^https?:\/\/(www\.)?(github\.com|huggingface\.co|[a-z0-9.-]*wandb\.ai|allenai\.org)\//i.test(a.url) && !seen.has(a.url) && seen.set(a.url, i));
  }
  const urls = [...seen].sort((a, b) => a[1] - b[1]).map(([u]) => u);
  state.linksCache = { pdf, urls };
  return urls;
}

/* ---------------- Skim panel: goal / method / result sentences marked on the PDF */
const SKIM_LABEL = { goal: "Goal", method: "Method", result: "Result" };
function setSkim(on) {
  state.skimOn = on;
  $("#skim-btn")?.classList.toggle("on", on);
  $$(".skim-mark").forEach((s) => s.classList.remove("skim-mark", "skim-goal", "skim-method", "skim-result"));
  if (on) $$(".page").forEach((pg) => pg.querySelector('.textLayer[data-ready="1"]') && drawSkim(pg));
}
function drawSkim(pageEl) {
  const n = +pageEl.dataset.n;
  (state.skim || []).filter((it) => it.page === n).forEach((it) => spansFor(pageEl, it.quote).forEach((s) => s.classList.add("skim-mark", "skim-" + it.type)));
}
function panelSkim() {
  const p = state.paper; const tab = $("#tab");
  if (!state.skim) {
    tab.innerHTML = `<div class="skim"><p class="muted">Skim marks the sentences that state the paper's <b>goal</b>, its <b>method</b> and its <b>results</b> directly on the PDF, and lists them here.</p>
      <button class="btn primary" id="skim-run">✦ Skim this paper</button><div id="skim-status"></div></div>`;
    $("#skim-run").onclick = () => runSkim(false);
    return;
  }
  const groups = ["goal", "method", "result"].map((k) => [k, state.skim.filter((x) => x.type === k)]);
  tab.innerHTML = `<div class="skim">
    <label class="skim-toggle"><input type="checkbox" id="skim-on" ${state.skimOn ? "checked" : ""}> Show marks on the PDF</label>
    ${groups.map(([k, items]) => items.map((it, i) => `<div class="skim-item" data-i="${state.skim.indexOf(it)}"><span class="skim-tag ${k}">${SKIM_LABEL[k]}</span><span class="cite checking" data-page="${it.page}" data-q="${esc(it.quote)}">p.${it.page}</span><div>${esc(it.quote)}</div></div>`).join("")).join("")}
  </div>`;
  $("#skim-on").onchange = (e) => setSkim(e.target.checked);
  $$(".skim-item", tab).forEach((el) => (el.onclick = (e) => { if (e.target.closest(".cite")) return; const it = state.skim[+el.dataset.i]; if (!state.skimOn) setSkim(true); jumpToQuote(it.page, it.quote); }));
  verifyCites(tab);
}
async function runSkim(again) {
  const p = state.paper;
  showPanel("skim");
  const st = $("#skim-status") || $("#tab");
  st.innerHTML = `<div class="status-line"><div class="spinner"></div><span>Claude is skimming the paper…</span></div>`;
  await ensureTextUploaded().catch(() => {});
  await sse(`/api/skim/${p.id}?run=1${again ? "&regen=1" : ""}`, null, (ev, data) => {
    if (state.paper !== p) return;
    if (ev === "tool") { const s = $("#tab .status-line span"); if (s) s.textContent = `Using ${data}…`; }
    else if (ev === "error") toast("Skim failed: " + data, 5000);
    else if (ev === "done" || ev === "cached") { if (data?.items?.length) { state.skim = data.items; setSkim(true); } panelSkim(); }
  });
}

/* ---------------- Assistant (chat) panel */
const SUGGEST = [
  ["◎", "Summarize the key contributions"],
  ["⚙", "Walk me through the method step by step"],
  ["⚠", "What are the weaknesses and open questions?"],
  ["⇄", "How does this compare with related work?"],
];
function tabChat() {
  const p = state.paper; const tab = $("#tab");
  tab.innerHTML = `<div class="chat">
    <div class="msgs" id="msgs"></div>
    <div class="composer">
      <div id="quote-slot"></div><div id="ref-slot" class="ref-slot"></div>
      <div class="box">
        <textarea id="chat-in" rows="2" placeholder="Ask about this paper, select text to quote it, or type @ to add another paper"></textarea>
        <div class="box-row">
          <select id="chat-mode" title="Model"><option value="smart">Claude</option><option value="fast">Claude Sonnet</option></select>
          <span class="legend"><span class="cite qt" style="cursor:default">quote …</span> found in the PDF · <span class="cite qt unverified" style="cursor:default">quote …</span> not found</span>
          <button class="send" id="send" title="Send">${ICON.send}</button>
        </div>
      </div>
      <div class="mention hidden" id="mention"></div>
    </div></div>`;
  const msgs = $("#msgs");
  if (!p.chat.messages.length) {
    msgs.innerHTML = `<div class="chat-hello"><div class="logo">β</div><h3>What would you like to know?</h3><div class="muted">Answers cite the exact sentences, sections and tables they come from.</div></div>
      <div class="suggest-grid">${SUGGEST.map(([i, s]) => `<button><span class="si">${i}</span><span>${esc(s)}</span></button>`).join("")}</div>
      ${p.chat.archive?.length ? `<button class="hist-link" id="hist-link">🕘 Earlier chats (${p.chat.archive.length})</button>` : ""}`;
    $$(".suggest-grid button", msgs).forEach((b) => (b.onclick = () => sendChat(b.textContent.slice(1).trim())));
    $("#hist-link") && ($("#hist-link").onclick = () => chatHistory());
  } else p.chat.messages.forEach((m) => msgs.appendChild(msgEl(m)));
  if (state.busy) setBusy(true);
  msgs.scrollTop = msgs.scrollHeight;
  drawQuote(); drawRefs();
  const ta = $("#chat-in"), mode = $("#chat-mode");
  mode.value = lsGet("chatMode") || "smart"; mode.onchange = () => lsSet("chatMode", mode.value);
  modelNames().then((ms) => {
    for (const o of mode.options) if (ms[o.value]?.label) { o.textContent = ms[o.value].label; o.title = ms[o.value].id; }
    if (ms.smart?.id && ms.smart.id === ms.fast?.id) { mode.querySelector('option[value="fast"]')?.remove(); mode.value = "smart"; }  // one model (local mode)
  });
  ta.oninput = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 180) + "px"; mentionCheck(ta); };
  ta.onkeydown = (e) => {
    const mb = $("#mention");
    if (!mb.classList.contains("hidden") && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) return mentionKey(e);
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!state.busy) sendChat(ta.value); }
    if (e.key === "Escape" && state.busy) { e.preventDefault(); stopChat(); }
  };
  $("#send").onclick = () => (state.busy ? stopChat() : sendChat(ta.value));
}
// Earlier conversations about this paper (New chat keeps them): open one to read or continue it, or delete it
function chatHistory() {
  const p = state.paper, msgs = $("#msgs"); if (!msgs) return;
  if (state.busy) return toast("Wait for the answer to finish first");
  const arch = p.chat.archive || [];
  msgs.innerHTML = `<div class="hist"><div class="hist-head"><button class="tb" id="hist-back" title="Back to the current chat">←</button><b>Earlier chats</b></div>
    ${arch.length ? arch.map((c) => `<div class="hist-item" data-id="${esc(c.id)}"><button class="hist-open"><span class="hist-t">${esc(c.title || "(a quoted passage)")}</span>
      <span class="hist-m">${c.n} question${c.n === 1 ? "" : "s"} · ${ago(c.ts)}</span></button><button class="tb hist-del" title="Delete this chat">${ICON.close}</button></div>`).join("")
      : `<div class="muted hist-empty">No earlier chats yet. New chat (in the ⋮ menu) keeps the current one here.</div>`}</div>`;
  $("#hist-back").onclick = () => tabChat();
  $$(".hist-item", msgs).forEach((it) => {
    $(".hist-open", it).onclick = async () => {
      const r = await api.post(`/api/chat/${p.id}/open`, { id: it.dataset.id });
      if (r.error) return toast(r.error);
      p.chat = r; tabChat();
    };
    $(".hist-del", it).onclick = async () => {
      if (!confirm("Delete this chat? It can't be brought back.")) return;
      const r = await api.post(`/api/chat/${p.id}/forget`, { id: it.dataset.id });
      if (r.error) return toast(r.error);
      p.chat = r; chatHistory();
    };
  });
}
// while an answer streams, Send becomes Stop (Esc works too); Stop ends Claude Code and keeps what came so far
function setBusy(on) {
  state.busy = on;
  const s = $("#send"); if (!s) return;
  s.disabled = false; s.classList.toggle("stop", on);
  s.title = on ? "Stop (Esc)" : "Send"; s.innerHTML = on ? `<span class="stop-sq"></span>` : ICON.send;
  $(".chat")?.classList.toggle("busy", on);
}
function stopChat() {
  if (!state.chatAbort) return;
  api.post(`/api/chat/${state.chatAbort.pid}/stop`).catch(() => {});
  state.chatAbort.ctl.abort();
}
// edit a question you asked: it and everything after it are replaced by the new question and its answer
function editMessage(m, d) {
  const p = state.paper;
  if (state.busy || $(".msg-editor", d)) return;
  const box = document.createElement("div"); box.className = "msg-editor";
  box.innerHTML = `<textarea rows="3"></textarea><div class="row"><button class="btn ghost" data-x>Cancel</button><button class="btn primary" data-go>Send</button></div>`;
  const ta = $("textarea", box); ta.value = m.text || "";
  const was = d.innerHTML; d.innerHTML = ""; d.classList.add("editing"); d.appendChild(box);
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  const cancel = () => { d.classList.remove("editing"); d.innerHTML = was; wireUserMsg(m, d); };
  const go = () => {
    const i = p.chat.messages.indexOf(m);
    if (i < 0 || (!ta.value.trim() && !m.quote)) return;
    p.chat.messages.splice(i);
    let el = d; while (el) { const next = el.nextElementSibling; el.remove(); el = next; }
    sendChat(ta.value, { edit: i, quote: m.quote ? { text: m.quote, page: m.page } : null, refs: m.refs || [] });
  };
  $("[data-x]", box).onclick = cancel;
  $("[data-go]", box).onclick = go;
  ta.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  };
}
function wireUserMsg(m, d) {
  const b = $(".msg-edit", d); if (b) b.onclick = () => editMessage(m, d);
}
// "@" mentions pull another paper from your library into the conversation
state.refs = [];
function drawRefs() {
  const slot = $("#ref-slot"); if (!slot) return;
  slot.innerHTML = state.refs.map((r, i) => `<span class="ref-chip">📄 ${esc(r.title.slice(0, 48))}<button data-i="${i}" title="Remove">✕</button></span>`).join("");
  $$("button", slot).forEach((b) => (b.onclick = () => { state.refs.splice(+b.dataset.i, 1); drawRefs(); }));
}
async function mentionCheck(ta) {
  const before = ta.value.slice(0, ta.selectionStart); const m = before.match(/@([^\s@]{0,40})$/);
  const box = $("#mention");
  if (!m) return box.classList.add("hidden");
  if (!state.papers.length) state.papers = await api.get("/api/papers");
  const q = m[1].toLowerCase();
  // rank: title starts with it > a title word starts with it > anywhere in title/id; ties keep library order
  const rank = (x) => { const t = x.title.toLowerCase(), i = (t + " " + x.id).indexOf(q);
    return i < 0 ? -1 : !q ? 1 : t.replace(/^[^a-z]+/, "").startsWith(q) ? 3 : new RegExp("\\b" + q.replace(/[^a-z0-9]/g, "\\$&")).test(t) ? 2 : 1; };
  const hits = state.papers.filter((x) => x.id !== state.paper.id).map((x) => [x, rank(x)]).filter(([, r]) => r > 0)
    .sort((a, b) => b[1] - a[1]).slice(0, 6).map(([x]) => x);
  if (!hits.length) return box.classList.add("hidden");
  box.innerHTML = hits.map((x, i) => `<div class="mi ${i ? "" : "on"}" data-id="${x.id}"><b>${esc(x.title)}</b><span>${idLabel(x)}</span></div>`).join("");
  box.classList.remove("hidden");
  $$(".mi", box).forEach((el) => (el.onmousedown = (e) => { e.preventDefault(); pickMention(el.dataset.id); }));
}
function mentionKey(e) {
  const items = $$("#mention .mi"); let i = items.findIndex((x) => x.classList.contains("on"));
  if (e.key === "Escape") { $("#mention").classList.add("hidden"); return; }
  e.preventDefault();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { items[i]?.classList.remove("on"); i = (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; items[i].classList.add("on"); return; }
  pickMention(items[i].dataset.id);
}
function pickMention(id) {
  const ta = $("#chat-in"); const x = state.papers.find((y) => y.id === id);
  ta.value = ta.value.slice(0, ta.selectionStart).replace(/@[^\s@]*$/, "") + ta.value.slice(ta.selectionStart);
  if (x && !state.refs.some((r) => r.id === id)) state.refs.push({ id, title: x.title });
  $("#mention").classList.add("hidden"); drawRefs(); ta.focus();
}
function drawQuote() {
  const slot = $("#quote-slot"); if (!slot) return;
  slot.innerHTML = state.quote ? `<div class="quote"><span>“${esc(state.quote.text)}”</span><button title="Remove">✕</button></div>` : "";
  if (state.quote) $("button", slot).onclick = () => { state.quote = null; drawQuote(); };
}
function msgEl(m) {
  const d = document.createElement("div");
  if (m.role === "user") {
    d.className = "msg user";
    d.innerHTML = (m.quote ? `<div class="q">“${esc(m.quote)}”</div>` : "") + (m.refs?.length ? `<div class="refs">${m.refs.map((r) => `<span class="ref-chip">📄 ${esc(r.title.slice(0, 40))}</span>`).join("")}</div>` : "") + esc(m.text || "(explain the highlighted passage)")
      + `<button class="msg-edit" title="Edit and ask again">Edit</button>`;
    wireUserMsg(m, d);
  } else {
    d.className = "msg ai";
    d.innerHTML = `<div class="who"><span class="logo">β</span>betaXiv AI<button class="msg-copy" title="Copy as Markdown" aria-label="Copy as Markdown">${ICON.copy}${ICON.check}</button></div><div class="tools">${(m.tools || []).map((t) => `<span class="tool-pill">⚙ ${esc(t)}</span>`).join("")}</div><div class="body"></div>`;
    renderMD(m.text || "", $(".body", d));
    if (m.stopped) $(".who", d).insertAdjacentHTML("beforeend", `<span class="stopped-tag">Stopped</span>`);
    $(".msg-copy", d).onclick = (e) => copyText(answerMarkdown(m.text), e.currentTarget);
  }
  return d;
}
async function sendChat(text, edit = null) {
  const p = state.paper; text = (text || "").trim();
  if (state.busy || (!text && !(edit ? edit.quote : state.quote))) return;
  if (state.tab !== "chat") showPanel("chat");
  const msgs = $("#msgs");
  if (!p.chat.messages.length) msgs.innerHTML = "";
  let q, refs;
  if (edit) { q = edit.quote; refs = edit.refs; }
  else { q = state.quote; state.quote = null; drawQuote(); refs = state.refs; state.refs = []; drawRefs(); }
  const um = { role: "user", text, quote: q?.text || "", page: q?.page, refs };
  msgs.appendChild(msgEl(um));
  const am = { role: "assistant", text: "", tools: [] };
  const el = msgEl(am); msgs.appendChild(el);
  const bodyEl = $(".body", el), toolsEl = $(".tools", el);
  bodyEl.innerHTML = `<div class="status-line"><div class="spinner"></div>Thinking…</div>`;
  if (!edit) $("#chat-in").value = "";
  const ctl = new AbortController(); state.chatAbort = { ctl, pid: p.id };
  setBusy(true);
  msgs.scrollTop = msgs.scrollHeight;
  try { await ensureTextUploaded(); } catch (e) {}
  let raf = 0;
  const draw = () => { raf = 0; renderMD(am.text, bodyEl); const near = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 120; if (near) msgs.scrollTop = msgs.scrollHeight; };
  try {
    await sse(`/api/chat/${p.id}`, { message: text, quote: q?.text, page: q?.page, mode: $("#chat-mode")?.value || "smart",
      refs: refs.map((r) => r.id), ...(edit ? { edit_index: edit.edit } : {}) }, (ev, data) => {
      if (ev === "delta") { am.text += data; if (!raf) raf = requestAnimationFrame(draw); }
      else if (ev === "tool") { am.tools.push(data); toolsEl.innerHTML += `<span class="tool-pill">⚙ ${esc(data)}</span>`; }
      else if (ev === "error") { am.text += `\n\n> ⚠️ ${data}`; draw(); }
      else if (ev === "done" && data?.stopped) am.stopped = true;
    }, ctl.signal);
  } catch (e) {
    if (e.name === "AbortError") am.stopped = true;
    else am.text += `\n\n> ⚠️ ${e.message}`;
  }
  if (am.stopped) {
    if (!am.text.trim()) am.text = "*Stopped.*";
    if (!$(".stopped-tag", el)) $(".who", el).insertAdjacentHTML("beforeend", `<span class="stopped-tag">Stopped</span>`);
  }
  draw();
  p.chat.messages.push(um, am);
  if (state.chatAbort?.ctl === ctl) state.chatAbort = null;
  setBusy(false);
}

/* ---------------- Discussion (comments) panel */
function tabComments() {
  const p = state.paper; const tab = $("#tab");
  const top = p.comments.filter((c) => !c.parent).sort((a, b) => b.votes - a.votes || b.ts - a.ts);
  const kids = (id) => p.comments.filter((c) => c.parent === id).sort((a, b) => a.ts - b.ts);
  const one = (c) => `<div class="comment" data-cid="${c.id}"><div class="av">${esc(c.author[0] || "?")}</div><div>
      <div class="hd"><b>${esc(c.author)}</b><span class="muted">${ago(c.ts)}${c.page ? ` · p.${c.page}` : ""}</span></div>
      ${c.quote ? `<div class="q" data-page="${c.page || ""}">“${esc(c.quote)}”</div>` : ""}
      <div class="tx">${esc(c.text)}</div>
      <div class="ft"><button data-vote>▲ ${c.votes}</button>${c.parent ? "" : `<button data-reply>Reply</button><button data-askai>Ask AI</button>`}</div>
      ${c.parent ? "" : `<div class="replies">${kids(c.id).map(one).join("")}</div>`}
    </div></div>`;
  tab.innerHTML = `<div class="comments">
    <div class="c-new"><div id="quote-slot"></div>
      <textarea id="c-text" placeholder="Add a comment or question. Select text in the PDF first to anchor it to a passage."></textarea>
      <div class="row"><button class="btn primary" id="c-post">Post</button></div></div>
    ${top.length ? top.map(one).join("") : `<div class="empty" style="margin-top:16px">No discussion yet.</div>`}
  </div>`;
  drawQuote();
  $("#c-post").onclick = () => postComment($("#c-text").value);
  $$(".comment").forEach((el) => {
    const cid = el.dataset.cid;
    const vb = $(":scope > div > .ft [data-vote]", el);
    if (vb) vb.onclick = async () => { p.comments = await api.post(`/api/paper/${p.id}/comments/${cid}/vote`, { delta: 1 }); tabComments(); };
    const rb = $(":scope > div > .ft [data-reply]", el);
    if (rb) rb.onclick = () => {
      if ($(".reply-box", el)) return;
      const box = document.createElement("div"); box.className = "c-new reply-box"; box.style.marginTop = "8px";
      box.innerHTML = `<textarea placeholder="Write a reply…" style="min-height:50px"></textarea><div class="row"><button class="btn primary">Reply</button></div>`;
      $(":scope > div", el).appendChild(box); $("textarea", box).focus();
      $("button", box).onclick = () => postComment($("textarea", box).value, cid);
    };
    const ab = $(":scope > div > .ft [data-askai]", el);
    if (ab) ab.onclick = () => {
      const c = p.comments.find((x) => x.id === cid);
      if (c.quote) state.quote = { text: c.quote, page: c.page };
      sendChat(`A reader commented: "${c.text}". Respond to this comment based on the paper.`);
    };
  });
  $$(".comment .q").forEach((q) => (q.onclick = () => q.dataset.page && scrollToPage(+q.dataset.page)));
}
async function postComment(text, parent) {
  const p = state.paper; text = (text || "").trim(); if (!text) return;
  const q = parent ? null : state.quote;
  p.comments = await api.post(`/api/paper/${p.id}/comments`, { text, parent, quote: q?.text, page: q?.page });
  state.quote = null; updateBadges();
  tabComments(); drawCommentMarks();
}

/* ================================================================ global UI */
// Titles you type are also looked up on arXiv (shown under your own papers), so a paper you do not have yet is found
// by its title. It waits until you pause typing; Enter looks it up at once.
const arxivSearch = { q: "", items: null, loading: false, error: "" };
let arxivTimer = 0;
function wantArxiv(q) { q = q.trim(); return q.length >= 4 && !ARXIV_RE.test(q) && !/^https?:\/\//i.test(q); }
async function lookUpArxiv(q) {
  clearTimeout(arxivTimer);
  q = q.trim(); if (!wantArxiv(q) || (arxivSearch.q === q && (arxivSearch.items || arxivSearch.loading))) return;
  Object.assign(arxivSearch, { q, items: null, loading: true, error: "" }); drawArxivResults();
  const r = await api.get("/api/search?q=" + encodeURIComponent(q)).catch(() => ({ error: "arXiv did not answer" }));
  if (arxivSearch.q !== q) return;  // a newer query took over
  Object.assign(arxivSearch, { loading: false, items: Array.isArray(r) ? r : [], error: Array.isArray(r) ? "" : r.error || "arXiv search failed" });
  drawArxivResults();
}
let shownIds = new Set();
function drawArxivResults(localIds) {
  if (localIds) shownIds = localIds;
  const feed = $("#feed"); if (!feed) return;
  let box = $("#arxiv-results");
  const q = state.q.trim();
  if (!wantArxiv(q) || arxivSearch.q !== q) { box?.remove(); return; }
  if (!box) { box = document.createElement("div"); box.id = "arxiv-results"; feed.appendChild(box); }
  const items = (arxivSearch.items || []).filter((p) => !shownIds.has(p.id));
  box.innerHTML = `<div class="ax-head">From arXiv</div>` + (arxivSearch.loading ? `<div class="muted ax-note">Searching arXiv for titles like “${esc(q)}”…</div>`
    : arxivSearch.error ? `<div class="muted ax-note">${esc(arxivSearch.error)}</div>`
    : !items.length ? `<div class="muted ax-note">${arxivSearch.items?.length ? "Every match is already shown above." : "No arXiv title matches."}</div>`
    : items.map((p) => `<a class="ax-item" href="#/abs/${p.id}">
        <div class="ax-title">${esc(p.title)}</div>
        <div class="muted ax-meta">${esc(authorsShort(p.authors))} · ${fmtDate(p.published)} · ${esc(p.id)}${p.primary ? " · " + esc(p.primary) : ""}</div>
      </a>`).join(""));
}
const search = $("#search");
search.oninput = () => {
  state.q = search.value;
  if (!location.hash.startsWith("#/abs/")) drawFeed();
  clearTimeout(arxivTimer);
  if (wantArxiv(search.value)) arxivTimer = setTimeout(() => lookUpArxiv(search.value), 700);
};
search.onkeydown = (e) => {
  if (e.key !== "Enter") return;
  const m = search.value.match(ARXIV_RE), url = search.value.trim();
  if (m) { location.hash = "#/abs/" + m[1]; search.value = ""; state.q = ""; }
  else if (/^https?:\/\/\S+$/i.test(url)) saveWebPage(url);
  else {
    if (location.hash.startsWith("#/abs/")) location.hash = "#/";
    lookUpArxiv(search.value);
  }
};
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); search.focus(); }
  if (e.key === "Escape") { hideSel(); $("#modal").classList.add("hidden"); }
});
// A blog post or project page with no arXiv paper: the server saves it as a PDF and it opens like any paper
async function saveWebPage(url) {
  search.value = ""; state.q = ""; search.blur();
  toast("Saving the web page… (about 20 seconds)");
  const r = await api.post("/api/add-web", { url });
  if (r.error) return toast(r.error);
  toast(`Saved “${r.title}”`); location.hash = "#/abs/" + r.id;
}
// A PDF from your computer (a book, a draft, a paywalled paper): it stays on this machine and opens like any paper
async function uploadPDFs(files) {
  const pdfs = [...files].filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
  if (!pdfs.length) return toast("That is not a PDF");
  let last = null;
  for (const f of pdfs) {
    toast(`Uploading “${f.name}” (${(f.size / 1048576).toFixed(1)} MB)…`, 60000);
    try {
      const r = await fetch("/api/upload-pdf?meta=" + encodeURIComponent(JSON.stringify({ filename: f.name })), { method: "POST", headers: { "Content-Type": "application/pdf" }, body: f }).then((x) => x.json());
      if (r.error) { toast(`${f.name}: ${r.error}`); continue; }
      last = r.id;
    } catch (e) { toast(`${f.name}: upload failed`); }
  }
  if (!last) return;
  toast(pdfs.length > 1 ? `Added ${pdfs.length} PDFs to your library` : "Added to your library");
  if (location.hash === "#/abs/" + last) route(); else location.hash = "#/abs/" + last;
}
$("#btn-upload").onclick = () => $("#upload-in").click();
$("#upload-in").onchange = (e) => { uploadPDFs(e.target.files); e.target.value = ""; };
{
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; depth++; $("#drop").classList.remove("hidden"); });
  addEventListener("dragleave", (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; $("#drop").classList.add("hidden"); } });
  addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; $("#drop").classList.add("hidden");
    uploadPDFs(e.dataTransfer.files);
  });
}
/* ---------------- Phone: the same library on your iPhone, through Tailscale */
async function openPhone(info) {
  const m = $("#phone-modal"), body = $("#phone-body");
  m.classList.remove("hidden");
  info = info || await api.get("/api/mobile").catch(() => null);
  if (!info || info.error) { body.textContent = "Could not read the phone settings."; return; }
  const ts = info.tailscale || {};
  const step = (n, done, html) => `<div class="ph-step ${done ? "done" : ""}"><span class="ph-n">${done ? "✓" : n}</span><div>${html}</div></div>`;
  let html = `<p class="ph-lead">Your phone opens betaXiv from this Mac through <b>Tailscale</b>, a free private network between your own devices. Nothing is uploaded anywhere: the phone reads and writes this same library, so highlights, notes and chats stay in sync.</p>`;
  html += step(1, ts.installed && ts.running, ts.installed && ts.running
    ? `Tailscale is on: this Mac is <code>${esc(ts.dns || ts.ips?.[0] || "")}</code>.`
    : `Install Tailscale on this Mac and on your iPhone, and sign in to the same account on both: <a href="https://tailscale.com/download" target="_blank" rel="noopener">tailscale.com/download</a>. ${ts.installed ? `(Installed, but ${esc(ts.state || "not running")}: open Tailscale and sign in.)` : ""}`);
  html += step(2, ts.serving, ts.serving
    ? `betaXiv is shared on your tailnet. <button class="btn ghost ph-small" id="ph-unserve">Stop sharing</button>`
    : `Share betaXiv on your tailnet (only your own devices can reach it). <button class="btn primary ph-small" id="ph-serve" ${ts.running ? "" : "disabled"}>Share</button>
       <div class="muted ph-note">This runs <code>tailscale serve --bg ${info.port}</code>. The first time, Tailscale may ask you to turn on HTTPS for your tailnet; follow the link it shows, then click Share again.</div>`);
  // Tailscale is on but betaXiv is not shared yet: share it right away, the QR code is what you came for
  if (ts.running && !ts.serving && !info.autoShared) {
    body.innerHTML = `<p class="muted">Sharing betaXiv on your tailnet…</p>`;
    const r = await api.post("/api/mobile/serve").catch(() => ({}));
    return openPhone({ ...info, autoShared: true, tailscale: r.tailscale || ts, shareError: r.ok ? "" : r.error || r.output });
  }
  const url = ts.dns ? `https://${ts.dns}/m/?k=${encodeURIComponent(info.token)}` : "";
  html += step(3, false, ts.serving && url
    ? `Scan with the iPhone camera, open the link in Safari, then tap <b>Share → Add to Home Screen</b>.
       <div class="ph-qr" id="ph-qr"></div>
       <div class="ph-link"><input readonly value="${esc(url)}"><button class="btn ghost ph-small" id="ph-copy">Copy</button></div>
       <div class="muted ph-note">The link pairs a device. Treat it like a password. <button class="btn ghost ph-small" id="ph-unpair">Unpair all phones</button></div>`
    : `Then scan a QR code here with your iPhone.`);
  html += `<pre class="ph-out ${info.shareError ? "" : "hidden"}" id="ph-out">${esc(info.shareError || "")}</pre>`;
  body.className = ""; body.innerHTML = html;
  if ($("#ph-qr") && window.qrcode) { const qr = qrcode(0, "M"); qr.addData(url); qr.make(); $("#ph-qr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
  const out = (t) => { const o = $("#ph-out"); o.textContent = t; o.classList.toggle("hidden", !t); };
  const serve = async (on) => {
    out(on ? "Sharing…" : "Stopping…");
    const r = await api.post(on ? "/api/mobile/serve" : "/api/mobile/unserve");
    await openPhone({ ...info, autoShared: true, tailscale: r.tailscale || ts });
    if (!r.ok) out(r.error || r.output || "tailscale serve failed");
  };
  $("#ph-serve") && ($("#ph-serve").onclick = () => serve(true));
  $("#ph-unserve") && ($("#ph-unserve").onclick = () => serve(false));
  $("#ph-copy") && ($("#ph-copy").onclick = (e) => copyText(url, e.currentTarget));
  $("#ph-unpair") && ($("#ph-unpair").onclick = async () => {
    if (!confirm("Unpair all phones? Each one will need to scan the new QR code.")) return;
    const r = await api.post("/api/mobile/unpair"); openPhone({ ...info, token: r.token });
  });
}
$("#btn-phone").onclick = () => openPhone();
$("#phone-modal").addEventListener("click", (e) => { if (e.target.id === "phone-modal" || e.target.dataset.close !== undefined) $("#phone-modal").classList.add("hidden"); });

function openSync() { $("#modal").classList.remove("hidden"); $("#sync-status").textContent = ""; $("#sync-ids").focus(); }
$("#btn-sync").onclick = openSync;
$("#sync-cancel").onclick = () => $("#modal").classList.add("hidden");
$("#modal").onclick = (e) => { if (e.target.id === "modal") $("#modal").classList.add("hidden"); };
$("#sync-go").onclick = async () => {
  const ids = $("#sync-ids").value.trim(), query = $("#sync-query").value.trim();
  $("#sync-status").textContent = "Syncing from arXiv…"; $("#sync-go").disabled = true;
  const r = await api.post("/api/sync", ids ? { ids } : { query, max: 50 });
  $("#sync-go").disabled = false;
  if (r.error) { $("#sync-status").textContent = r.error; return; }
  $("#modal").classList.add("hidden"); toast(`Synced ${r.synced} paper(s)`);
  if (ids && r.ids.length === 1) location.hash = "#/abs/" + r.ids[0]; else route();
};

route();

/* Offline: betaXiv runs on this Mac when it can't reach the machine it normally runs on (README, "Offline").
   Say so in the top bar, and notice when that changes (the page then belongs to the other library). */
(function watchOffline() {
  const pill = $("#offline-pill"); let was = null;
  const check = async () => {
    let now; try { now = (await api.get("/api/status")).offline; } catch (e) { return; }
    if (was === null) {
      was = now;
      document.body.classList.toggle("is-offline", !!now);  // everything here is offline: no need to mark it
      if (now) {
        pill.textContent = "Offline";
        pill.title = "Offline: you're reading on this Mac, with MiniCPM5 on this Mac in place of Claude (weaker answers). Use Upload PDF to open a PDF from this Mac.";
        pill.classList.remove("hidden");
      }
    } else if (now !== was) {
      pill.textContent = now ? "Offline now · click to refresh" : "Back online · click to refresh";
      pill.title = ""; pill.classList.remove("hidden"); pill.classList.add("changed");
    }
  };
  pill.onclick = () => pill.classList.contains("changed") ? location.reload() : toast(pill.title, 6000);
  check(); setInterval(check, 20000);
})();
