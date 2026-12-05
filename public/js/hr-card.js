// My Schedule: "My documents" and "Pay & tax forms (Xero)" buttons for every login.
import { api, esc } from "./common.js";

const DOC = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>`;
const CARD = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M6.5 15h4"/></svg>`;

(async () => {
  const slot = document.getElementById("hrSlot");
  if (!slot) return;
  let d;
  try { d = await api("/api/hr/me"); } catch { return; }
  const todo = d.pending_sign.length, unread = d.docs.filter((x) => x.status === "sent" && x.requirement === "read").length;
  const w4 = d.onboarding.find((o) => o.key === "w4_mi_w4");
  const parts = [];
  if (todo) parts.push(`${todo} to sign`);
  if (unread) parts.push(`${unread} to read`);
  if (w4 && !w4.done) parts.push("tax forms to finish");
  const html = [];
  if (d.docs.length || (w4 && !w4.done)) {
    html.push(`<a class="hr-btn${todo ? " has-todo" : ""}" href="/documents.html">${DOC}<span><b>My documents</b><small>${esc(parts.length ? parts.join(" · ") : "Handbook, signed forms and your checklist")}</small></span></a>`);
  }
  if (d.pay.show) {
    html.push(`<a class="hr-btn is-pay" href="${esc(d.pay.url)}" target="_blank" rel="noopener noreferrer">${CARD}<span><b>${esc(d.pay.label)}</b><small>Pay stubs, W-2, W-4 and MI-W4${d.pay.staff_enabled ? "" : " · owners only for now"}</small></span></a>`);
  }
  if (!html.length) return;
  slot.innerHTML = `<div class="hr-card">${html.join("")}</div>`;
  slot.hidden = false;
})();
