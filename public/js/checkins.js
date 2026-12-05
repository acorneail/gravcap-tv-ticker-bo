// Drink check-ins on the server's phone: "Check on Cust 41". They arrive as a phone alert and also show here, so a server who
// hasn't turned alerts on (or has the app open) still sees them. Tapping Checked in only clears the card.
import { api, esc } from "./common.js";

const box = document.getElementById("ciView");
const forUser = new URLSearchParams(location.search).get("user") || "";
let lastSig = "", inflight = false;
const BELL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>`;
const ago = (iso) => Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

function draw(list) {
  box.innerHTML = list.length
    ? `<section class="ci-list" id="checkins" aria-label="Drink check-ins">${list.map((c) => `<article class="ci-card" data-id="${c.id}">
        <div class="ci-ico">${BELL}</div>
        <div class="ci-text"><strong>Check on ${esc(c.tab)}</strong><span>${esc(c.drink_type)} rung in ${ago(c.rung_at)} min ago. Ask if they're ready for another.</span></div>
        <button class="btn btn-primary btn-sm" type="button" data-ack="${c.id}">Checked in</button></article>`).join("")}</section>`
    : "";
  box.querySelectorAll("[data-ack]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await api(`/api/my-checkins/${b.dataset.ack}/ack`, { method: "POST", body: {} }); } catch { /* it comes back on the next refresh */ }
    load();
  }));
}

async function load() {
  if (inflight || !box) return; inflight = true;
  try {
    const r = await api(`/api/my-checkins${forUser ? `?user=${encodeURIComponent(forUser)}` : ""}`);
    const sig = JSON.stringify(r.checkins.map((c) => c.id));
    if (sig !== lastSig) { lastSig = sig; draw(r.checkins); }
  } catch { /* the tickets view shows its own errors; check-ins just stay as they were */ }
  finally { inflight = false; }
}

load();
setInterval(() => { if (!document.hidden) load(); }, 4000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
