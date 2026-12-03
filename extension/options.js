const $ = (id) => document.getElementById(id);
chrome.storage.sync.get({ port: 8787, auto: false }, (c) => { $("port").value = c.port; $("auto").checked = c.auto; });
const save = () => {
  const port = Math.min(65535, Math.max(1, parseInt($("port").value, 10) || 8787));
  chrome.storage.sync.set({ port, auto: $("auto").checked }, () => { $("saved").textContent = "Saved"; setTimeout(() => ($("saved").textContent = ""), 1200); });
};
$("port").addEventListener("change", save);
$("auto").addEventListener("change", save);
