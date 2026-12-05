// "Documents to sign" banner for every signed-in screen. Employees see it while required documents are unsigned
// (the server also locks their other screens). Owners and managers are never locked out, but they get this banner too,
// plus a nudge when signed documents are waiting for their countersignature.
import { api, esc } from "./common.js";

(async () => {
  if (/\/documents(\.html)?$/.test(location.pathname)) return;
  let d;
  try { d = await api("/api/hr/me"); } catch { return; }
  const bits = [];
  if (d.pending_sign.length) {
    const n = d.pending_sign.length;
    bits.push(`<div class="hr-banner ${d.blocked ? "is-blocking" : ""}" role="alert"><div><strong>Documents to sign</strong><span>${n} waiting: ${esc(d.pending_sign.map((p) => p.title).join(", "))}.${d.blocked ? " You can't start your shift until they're signed." : ""}</span></div><a class="btn btn-primary btn-sm" href="/documents.html">Sign now</a></div>`);
  }
  if (d.user.role === "admin" && d.to_countersign > 0) {
    const n = d.to_countersign;
    bits.push(`<div class="hr-banner" role="status"><div><strong>Countersign ${n} signed document${n === 1 ? "" : "s"}</strong><span>Employees have signed. Aaron or Michelle needs to countersign.</span></div><a class="btn btn-primary btn-sm" href="/#hr">Review</a></div>`);
  }
  if (!bits.length) return;
  if (!document.querySelector('link[href="/css/hr.css"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/css/hr.css"; document.head.appendChild(l); }
  const host = document.querySelector("main.emp-main") || document.getElementById("view");
  if (!host) return;
  const wrap = document.createElement("div");
  wrap.className = "hr-banner-slot";
  wrap.innerHTML = bits.join("");
  host.before(wrap);
})();
