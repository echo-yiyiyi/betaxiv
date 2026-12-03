// On arXiv paper pages: a floating "Open in betaXiv" button and a link in the "Access Paper" list.
// With "open automatically" turned on in the options, abstract pages go straight to betaXiv.
(async () => {
  const open = (replace) => chrome.runtime.sendMessage({ type: "open", url: location.href, replace });
  const { auto } = await chrome.storage.sync.get({ auto: false });
  const key = "betaxiv-sent:" + location.pathname;
  // only once per page and tab, so the Back button still reaches arXiv
  if (auto && location.pathname.startsWith("/abs/") && !sessionStorage.getItem(key)) {
    sessionStorage.setItem(key, "1");
    return open(true);
  }
  const icon = chrome.runtime.getURL("icons/32.png");
  const btn = document.createElement("button");
  btn.className = "betaxiv-open";
  btn.title = "Open this paper in your local betaXiv";
  btn.innerHTML = `<img alt="" src="${icon}"><span>Open in betaXiv</span>`;
  btn.onclick = () => open(false);
  document.body.appendChild(btn);

  const list = document.querySelector(".full-text ul");
  if (list) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = "#"; a.className = "abs-button betaxiv-link"; a.textContent = "View in betaXiv";
    a.onclick = (e) => { e.preventDefault(); open(false); };
    li.appendChild(a); list.prepend(li);
  }
})();
