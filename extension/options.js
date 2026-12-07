const $ = (id) => document.getElementById(id);
const DEF = { port: 8787, auto: false, annotate: true, translateLang: "Chinese" };
chrome.storage.sync.get(DEF, (c) => { $("port").value = c.port; $("auto").checked = c.auto; $("annotate").checked = c.annotate; $("lang").value = c.translateLang; });
const save = () => {
  const port = Math.min(65535, Math.max(1, parseInt($("port").value, 10) || 8787));
  const translateLang = $("lang").value.trim().slice(0, 40) || "Chinese";
  chrome.storage.sync.set({ port, auto: $("auto").checked, annotate: $("annotate").checked, translateLang }, () => { $("saved").textContent = "Saved"; setTimeout(() => ($("saved").textContent = ""), 1200); });
};
for (const id of ["port", "auto", "annotate", "lang"]) $(id).addEventListener("change", save);
