// Pair an iPad with a device login using the one-time code (or the set-up link that carries it).
const $ = (id) => document.getElementById(id);
const code = $("code"), err = $("err"), go = $("go");

function fmt(v) { const s = v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8); return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s; }
code.addEventListener("input", () => { code.value = fmt(code.value); err.textContent = ""; });

async function pair(value) {
  err.textContent = ""; go.disabled = true;
  try {
    const res = await fetch("/api/device/pair", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: value }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "That code didn't work.");
    $("pairForm").hidden = true;
    $("already").hidden = false;
    $("already").innerHTML = `<div class="k-paired"><strong>Paired as ${esc(data.device.name)}</strong><p style="margin:8px 0 0">Opening the screen…</p></div>`;
    history.replaceState(null, "", location.pathname);
    setTimeout(() => location.replace(data.device.screen), 900);
  } catch (e) { err.textContent = e.message; go.disabled = false; }
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

$("pairForm").addEventListener("submit", (e) => { e.preventDefault(); if (code.value.replace(/-/g, "").length !== 8) { err.textContent = "The code is 8 letters and numbers."; return; } pair(code.value); });

(async () => {
  let dev = null;
  try { dev = (await (await fetch("/api/device/me", { credentials: "same-origin" })).json()).device; } catch { /* offline */ }
  const fromLink = /(?:^|[#&])code=([A-Za-z0-9-]+)/.exec(location.hash);
  if (dev && !fromLink) {
    $("already").hidden = false;
    $("already").innerHTML = `<div class="k-paired"><strong>Already set up as ${esc(dev.name)}</strong><p style="margin:8px 0 14px">This iPad is paired as a ${esc(dev.kind_label)}.</p><a class="k-btn primary" href="${esc(dev.screen)}">Open ${esc(dev.kind_label)}</a></div><p>To use a different code, enter it below.</p>`;
  }
  if (fromLink) { code.value = fmt(fromLink[1]); pair(code.value); } else code.focus();
})();
