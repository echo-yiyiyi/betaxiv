// betaXiv browser extension: open the paper you are looking at in your local betaXiv.
const DEFAULTS = { port: 8787, auto: false };
const conf = async () => ({ ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) });
// arXiv / alphaXiv paper URLs → arXiv id (new style 2402.00838, old style hep-th/9901001); versions are dropped
const ARXIV_ID = /(?:arxiv\.org|alphaxiv\.org)\/(?:abs|pdf|html|overview)\/((?:[a-z\-]+(?:\.[A-Z]{2})?\/\d{7})|\d{4}\.\d{4,5})(?:v\d+)?/i;

async function isUp(base) {
  try { return (await fetch(base + "/api/models", { cache: "no-store" })).ok; } catch (e) { return false; }
}

// Open `url` (an arXiv paper, or any page to save) in betaXiv, next to `tab` or in place of it.
async function openInBetaXiv(url, { tab, replace } = {}) {
  if (!url || !/^https?:/i.test(url)) return;
  const base = `http://localhost:${(await conf()).port}`;
  const m = url.match(ARXIV_ID);
  const target = m ? `${base}/#/abs/${m[1]}` : `${base}/#/open?url=${encodeURIComponent(url)}`;
  // betaXiv not running: show how to start it; that page continues to the paper once it is up
  const dest = (await isUp(base)) ? target : chrome.runtime.getURL("offline.html") + "#" + encodeURIComponent(target);
  if (replace && tab) chrome.tabs.update(tab.id, { url: dest });
  else chrome.tabs.create({ url: dest, ...(tab ? { index: tab.index + 1, openerTabId: tab.id } : {}) });
}

chrome.action.onClicked.addListener((tab) => openInBetaXiv(tab.url, { tab }));

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "link", title: "Open in betaXiv", contexts: ["link"],
      targetUrlPatterns: ["*://arxiv.org/*", "*://*.arxiv.org/*", "*://alphaxiv.org/*", "*://*.alphaxiv.org/*"] });
    chrome.contextMenus.create({ id: "page", title: "Open this page in betaXiv", contexts: ["page"] });
    chrome.contextMenus.create({ id: "explain", title: "Explain with betaXiv", contexts: ["selection"] });
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => info.menuItemId === "explain"
  ? explainInPanel(tab, { quote: info.selectionText || "" })
  : openInBetaXiv(info.menuItemId === "link" ? info.linkUrl : info.pageUrl, { tab }));

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "open") openInBetaXiv(msg.url, { tab: sender.tab, replace: !!msg.replace });
});

// Highlights, notes and translation on any web page (annotate.js). Content scripts cannot call
// localhost themselves, so they ask here; notes are kept by your local betaXiv, per URL.
async function api(path, body) {
  const base = `http://localhost:${(await conf()).port}`;
  const r = await fetch(base + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `betaXiv answered ${r.status}`);
  return j;
}
const badge = (tabId, n) => chrome.action.setBadgeText({ tabId, text: n ? String(n) : "" }).catch(() => {});
chrome.action.setBadgeBackgroundColor?.({ color: "#1670a6" });

// Explain: open the side panel next to the page, and leave the request where the panel picks it up.
// sidePanel.open must run straight away in the click's turn, before anything is awaited.
function explainInPanel(tab, req, reply) {
  const opened = chrome.sidePanel.open({ windowId: tab.windowId });
  chrome.storage.session.set({ pending: { ...req, tabId: tab.id, windowId: tab.windowId, nonce: Date.now() } });
  opened.then(() => reply?.({ ok: true }), (e) => reply?.({ ok: false, error: e.message }));
}
chrome.storage.session.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== "bx") return;
  if (msg.op === "panel") { explainInPanel(sender.tab, msg.req, reply); return true; }
  const tab = sender.tab?.id;
  (async () => {
    if (msg.op === "brief") return api("/api/brief/" + encodeURIComponent(msg.id));  // the card on arXiv pages
    if (msg.op === "save") return api("/api/save", { ...msg.body, id: msg.id });  // its Bookmark button
    if (msg.op === "load") {
      const d = await api("/api/webnotes?url=" + encodeURIComponent(msg.url));
      badge(tab, d.items?.length);
      return d;
    }
    if (msg.op === "edit") {
      const d = await api("/api/webnotes", msg.body);
      badge(tab, d.items?.length);
      return d;
    }
    if (msg.op === "translate") {
      const { translateLang } = await chrome.storage.sync.get({ translateLang: "Chinese" });
      return api("/api/translate", { text: msg.text, context: msg.context, lang: translateLang });
    }
    if (msg.op === "explain") {
      const { translateLang } = await chrome.storage.sync.get({ translateLang: "Chinese" });
      return api("/api/explain", { text: msg.text, context: msg.context, title: msg.title, lang: translateLang });
    }
  })().then((d) => reply({ ok: true, data: d }), (e) => reply({ ok: false, error: /fetch/i.test(e.message) ? "betaXiv is not running" : e.message }));
  return true;
});
