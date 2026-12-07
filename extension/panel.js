// betaXiv side panel: Explain a selection on the page next to it, then keep asking about that page.
// Answers stream from your local betaXiv (Claude Code). One conversation per page; "New" starts over.
const $ = (id) => document.getElementById(id);
const log = $("log"), q = $("q"), send = $("send");
let conv = null;     // { url, title, tabId, sid }
let busy = false, myWindow = null, lastNonce = 0;

const base = async () => `http://localhost:${(await chrome.storage.sync.get({ port: 8787 })).port}`;
const lang = async () => (await chrome.storage.sync.get({ translateLang: "Chinese" })).translateLang;

// a small, safe markdown subset: paragraphs, lists, **bold**, *italic*, `code`
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const inline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, "$1<i>$2</i>");
function md(text) {
  let html = "", list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const block of text.split(/\n{2,}/)) {
    for (const line of block.split("\n")) {
      const ul = line.match(/^\s*[-*•]\s+(.*)/), ol = line.match(/^\s*\d+[.)]\s+(.*)/);
      if (ul || ol) {
        const kind = ul ? "ul" : "ol";
        if (list !== kind) { close(); html += `<${kind}>`; list = kind; }
        html += `<li>${inline((ul || ol)[1])}</li>`;
      } else if (line.trim()) { close(); html += `<p>${inline(line.replace(/^#+\s*/, ""))}</p>`; }
    }
    close();
  }
  return html;
}
const plain = (s) => s.replace(/\*\*|`/g, "").replace(/^\s*[-*•]\s+/gm, "• ").trim();

const add = (cls, html) => {
  $("empty")?.remove();
  const d = document.createElement("div"); d.className = cls; if (html != null) d.innerHTML = html;
  log.appendChild(d); log.scrollTop = log.scrollHeight; return d;
};
const showPage = () => { $("page").textContent = conv?.title || ""; $("page").title = conv?.url || ""; };

// what the page next to the panel is, and its text (from the content script)
async function pageInfo(tabId) {
  try { return await chrome.tabs.sendMessage(tabId, { type: "bx-page" }); } catch (_) { return null; }
}
async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, windowId: myWindow });
  return t;
}

async function ask({ quote = "", context = "", message = "", sel = null, tab = null, page = null }) {
  if (busy) return;
  tab = tab || await activeTab();
  // a question with no web page in front (or none we can read) goes on with the current conversation
  if (!page && conv && (!tab || !/^https?:/.test(tab.url || ""))) tab = await chrome.tabs.get(conv.tabId).catch(() => null);
  if (!tab) return;
  page = page || await pageInfo(tab.id) || { url: tab.url, title: tab.title, pageText: "" };
  if (!conv || conv.url !== page.url) {
    if (conv) add("divider");  // another page: a new conversation
    conv = { url: page.url, title: page.title, tabId: tab.id, sid: null };
  }
  conv.tabId = tab.id; showPage();
  if (quote) add("quote").textContent = quote;
  if (message) add("user").textContent = message;
  const out = add("answer", '<span class="thinking">Thinking</span>');
  busy = true; send.disabled = true;
  let text = "", failed = "";
  try {
    const r = await fetch((await base()) + "/api/webchat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quote, context, message, session_id: conv.sid, lang: await lang(),
                             url: page.url, title: page.title, page_text: conv.sid ? "" : page.pageText || "" }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `betaXiv answered ${r.status}`);
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let k;
      while ((k = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, k); buf = buf.slice(k + 2);
        const ev = raw.match(/^event: (.*)$/m)?.[1], data = raw.match(/^data: (.*)$/m)?.[1];
        if (!ev || data == null) continue;
        const v = JSON.parse(data);
        if (ev === "delta") { text += v; out.innerHTML = md(text); log.scrollTop = log.scrollHeight; }
        if (ev === "error") failed = v;
        if (ev === "done" && v.session_id) conv.sid = v.session_id;
      }
    }
  } catch (e) {
    failed = /fetch/i.test(e.message) ? "betaXiv is not running. Start it with ./betaxiv.sh start." : e.message;
  }
  busy = false; send.disabled = false;
  if (!text) out.innerHTML = `<span class="err">${esc(failed || "No answer came back.")}</span>`;
  else if (failed) out.insertAdjacentHTML("beforeend", `<p class="err">${esc(failed)}</p>`);
  if (text) actions(out, text, sel && { ...sel, quote, url: page.url, title: page.title, tabId: tab.id });
}

function actions(out, text, sel) {
  const row = document.createElement("div"); row.className = "acts";
  const copy = Object.assign(document.createElement("button"), { textContent: "Copy" });
  copy.onclick = () => { navigator.clipboard.writeText(plain(text)); copy.textContent = "Copied"; };
  row.appendChild(copy);
  if (sel) {  // keep the explanation as the note of a highlight on the selected text
    const keep = Object.assign(document.createElement("button"), { textContent: "Save as note" });
    keep.onclick = async () => {
      keep.disabled = true;
      try {
        const r = await fetch((await base()) + "/api/webnotes", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "add", url: sel.url, title: sel.title, text: sel.quote, prefix: sel.prefix, suffix: sel.suffix, color: "yellow", note: plain(text) }),
        });
        if (!r.ok) throw new Error();
        keep.textContent = "Saved as a note";
        chrome.tabs.sendMessage(sel.tabId, { type: "bx-reload" }).catch(() => {});
      } catch (_) { keep.disabled = false; keep.textContent = "Could not save; try again"; }
    };
    row.appendChild(keep);
  }
  out.after(row); log.scrollTop = log.scrollHeight;
}

// Explain clicked on a page (or the right-click menu): the request waits in session storage
async function takePending() {
  const { pending } = await chrome.storage.session.get("pending");
  if (!pending || pending.windowId !== myWindow || pending.nonce <= lastNonce) return;
  lastNonce = pending.nonce;
  await chrome.storage.session.remove("pending");
  const tab = await chrome.tabs.get(pending.tabId).catch(() => null);
  const page = pending.pageText != null ? { url: pending.url, title: pending.title, pageText: pending.pageText } : null;
  ask({ quote: pending.quote, context: pending.context || "", sel: { prefix: pending.prefix, suffix: pending.suffix }, tab, page });
}
chrome.storage.session.onChanged.addListener((ch) => { if (ch.pending?.newValue) takePending(); });

$("ask").onsubmit = (e) => {
  e.preventDefault();
  const m = q.value.trim(); if (!m || busy) return;
  q.value = ""; ask({ message: m });
};
q.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("ask").requestSubmit(); } });
$("new").onclick = () => {
  if (busy) return;
  conv = null; showPage();
  log.innerHTML = '<p class="empty" id="empty">Select text on a page and click <b>Explain</b>, or ask anything about this page below.</p>';
};

chrome.windows.getCurrent().then((w) => { myWindow = w.id; takePending(); });
