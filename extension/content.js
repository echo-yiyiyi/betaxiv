// On arXiv paper pages: a betaXiv card at the top of the right-hand column (whether the paper is in your
// library and where you left off, and a button to open it). Pages without that column get a floating button.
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
  const column = document.querySelector(".extra-services");
  if (!column) {
    const btn = document.createElement("button");
    btn.className = "betaxiv-open";
    btn.title = "Open this paper in your betaXiv";
    btn.innerHTML = `<img alt="" src="${icon}"><span>Open in betaXiv</span>`;
    btn.onclick = () => open(false);
    document.body.appendChild(btn);
    return;
  }

  const card = document.createElement("div");
  card.className = "betaxiv-card";
  // laid out like the other boxes in arXiv's sidebar: a title with the logo, then one row of buttons
  card.innerHTML = `<div class="bx-title"><img alt="" src="${icon}">betaXiv</div><div class="bx-row"><button class="bx-go" type="button"><span>Open in betaXiv</span></button>
    <span class="bx-state">…</span></div>`;
  card.querySelector(".bx-go").onclick = () => open(false);
  column.prepend(card);

  // what your betaXiv knows about this paper (asked through the extension's background; nothing is changed)
  const id = (location.pathname.match(/^\/abs\/(.+?)(?:v\d+)?$/) || [])[1];
  const state = card.querySelector(".bx-state"), go = card.querySelector(".bx-go");
  const show = (word, full) => { state.textContent = word; state.title = full; };
  if (!id) return show("Yours", "Your own reader");
  const r = await chrome.runtime.sendMessage({ type: "bx", op: "brief", id }).catch(() => null);
  if (!r?.ok) { card.classList.add("bx-off"); return show("Off", "betaXiv isn't running"); }
  const b = r.data || {};
  const page = b.position && (b.position.page > 1 || b.position.frac > 0.05) ? b.position.page : 0;
  const status = { reading: "Reading", read: "Read", "to-read": "To read" }[b.status] || "";
  if (!b.known || !b.library) show("New", "Not in your library yet");
  else show(status || "Saved", [status || (b.bookmarked ? "Saved" : "In your library"), page && `page ${page}`].filter(Boolean).join(" · "));
  if (page) go.querySelector("span").textContent = `Continue p.${page}`;
})();
