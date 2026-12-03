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
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => openInBetaXiv(info.menuItemId === "link" ? info.linkUrl : info.pageUrl, { tab }));

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "open") openInBetaXiv(msg.url, { tab: sender.tab, replace: !!msg.replace });
});
