// On arXiv paper pages: a betaXiv card at the top of the right-hand column: open the paper (or continue where
// you left off), and bookmark it into your library and its folders. Pages without that column get a floating button.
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
  const star = (on) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 3h12v18l-6-4-6 4z"/></svg>`;
  card.innerHTML = `<div class="bx-title"><img alt="" src="${icon}">betaXiv</div>
    <div class="bx-row"><button class="bx-go" type="button"><span>Open in betaXiv</span></button>
    <button class="bx-save" type="button" disabled>${star(false)}<span>Bookmark</span></button></div>
    <div class="bx-menu" hidden></div>`;
  card.querySelector(".bx-go").onclick = () => open(false);
  column.prepend(card);

  const id = (location.pathname.match(/^\/abs\/(.+?)(?:v\d+)?$/) || [])[1];
  const go = card.querySelector(".bx-go"), save = card.querySelector(".bx-save"), menu = card.querySelector(".bx-menu");
  if (!id) return;
  const ask = async (op, extra) => {
    const r = await chrome.runtime.sendMessage({ type: "bx", op, id, ...extra }).catch(() => null);
    if (!r?.ok || r.data?.error) throw new Error(r?.data?.error || r?.error || "betaXiv isn't running");
    return r.data;
  };
  let b;
  const render = () => {
    const page = b.position && (b.position.page > 1 || b.position.frac > 0.05) ? b.position.page : 0;
    go.querySelector("span").textContent = page ? `Continue p.${page}` : "Open in betaXiv";
    const on = !!(b.known && b.library && b.bookmarked);
    save.classList.toggle("on", on);
    save.innerHTML = `${star(on)}<span>${on ? "Saved" : "Bookmark"}</span>`;
    save.title = on ? (b.folders?.length ? "In " + b.folders.join(", ") : "Bookmarked") + ": click to choose folders" : "Bookmark this paper in betaXiv";
    save.disabled = false;
  };
  // the folder list that opens under the row once the paper is bookmarked
  const showMenu = () => {
    const mine = new Set(b.folders || []);
    const all = [...new Set([...(b.all_folders || []), ...mine])];
    const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    menu.innerHTML = `<div class="bx-mhead">Folders</div>` +
      all.map((f) => `<label><input type="checkbox" value="${esc(f)}" ${mine.has(f) ? "checked" : ""}><span>${esc(f)}</span></label>`).join("") +
      `<input class="bx-new" placeholder="New folder…" maxlength="80"><button class="bx-remove" type="button">Remove bookmark</button>`;
    menu.hidden = false;
    const setFolders = async (list) => { b = await ask("save", { body: { bookmarked: true, folders: list } }); render(); };
    menu.querySelectorAll("input[type=checkbox]").forEach((c) => c.onchange = () =>
      setFolders([...menu.querySelectorAll("input[type=checkbox]:checked")].map((x) => x.value)).catch(fail));
    const nf = menu.querySelector(".bx-new");
    nf.onkeydown = async (e) => {
      if (e.key !== "Enter" || !nf.value.trim()) return;
      await setFolders([...(b.folders || []), nf.value.trim()]).catch(fail);
      showMenu();
      menu.querySelector(".bx-new").focus();
    };
    menu.querySelector(".bx-remove").onclick = async () => {
      b = await ask("save", { body: { bookmarked: false } }).catch(fail) || b;
      menu.hidden = true; render();
    };
  };
  const fail = (e) => { save.title = e.message; save.querySelector("span").textContent = "Try again"; save.disabled = false; };
  save.onclick = async () => {
    if (!menu.hidden) { menu.hidden = true; return; }
    if (!(b.known && b.library && b.bookmarked)) {
      save.disabled = true; save.querySelector("span").textContent = "Saving…";
      try { b = await ask("save", { body: { bookmarked: true } }); } catch (e) { return fail(e); }
      render();
    }
    showMenu();
  };
  document.addEventListener("click", (e) => { if (!card.contains(e.target)) menu.hidden = true; });

  try { b = await ask("brief"); render(); } catch (e) {
    card.classList.add("bx-off"); save.querySelector("span").textContent = "Offline"; save.title = e.message;
  }
})();
