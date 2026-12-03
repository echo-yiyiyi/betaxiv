// Wait for betaXiv to come up, then continue to where the user was going.
const target = decodeURIComponent(location.hash.slice(1));
const base = target.match(/^http:\/\/localhost:\d+/)?.[0];
async function check() {
  try { if (base && (await fetch(base + "/api/models", { cache: "no-store" })).ok) return location.replace(target); } catch (e) { /* still down */ }
  setTimeout(check, 2000);
}
if (base) check(); else document.getElementById("status").textContent = "";
