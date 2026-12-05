// Servers' phone view: "My open tickets". Read only. Polls every few seconds; the only things on screen that change an order are on the iPads.
import { api, esc, fmtTime, TZ } from "./common.js";

const view = document.getElementById("mtView");
const params = new URLSearchParams(location.search);
let forUser = params.get("user") || "";
let state = null, lastSig = "", lastOk = 0, failing = false, timer = null;

const CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const mins = (iso, now = Date.now()) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

function ageClass(t) {
  if (!state) return "";
  if (t.stage === "ready") { const m = mins(t.ready_at) / 60; return m >= 6 ? "age-late" : m >= 3 ? "age-warn" : ""; }
  const m = mins(t.placed_at) / 60;
  return m >= state.late_min ? "age-late" : m >= state.warn_min ? "age-warn" : "";
}

function itemHtml(i) {
  const sub = [i.variation, ...(i.modifiers || [])].filter(Boolean);
  return `<li class="mt-item${i.done ? " done" : ""}"><span class="mt-box">${CHECK}</span>
    <span class="mt-iname"><span class="mt-qty">${esc(i.quantity)}×</span>${esc(i.name)}${sub.length ? `<span class="mt-isub">${esc(sub.join(" · "))}</span>` : ""}${i.note ? `<span class="mt-isub">${esc(i.note)}</span>` : ""}</span>
    <span class="mt-istate">${i.done ? "DONE" : "COOKING"}</span></li>`;
}

function ticketHtml(t) {
  const who = [t.customer_no ? `Cust #${esc(t.customer_no)}` : "", t.customer_name ? esc(t.customer_name) : "", t.table ? esc(t.table) : ""].filter(Boolean).join(" · ");
  const ready = t.stage === "ready";
  return `<article class="mt-ticket stage-${t.stage} ${ageClass(t)}" aria-label="Order ${t.order_no}, ${esc(t.label)}">
    <div class="mt-head"><div class="mt-order"><small>ORDER</small>${t.order_no}</div>
      <div class="mt-elapsed" data-since="${esc(ready ? t.ready_at : t.placed_at)}"><small>${ready ? "WAITING" : "ELAPSED"}</small><span>0:00</span></div>
      <div class="mt-who2">${who || "No customer number"}</div><div class="mt-status"><span class="mt-pill stage-${t.stage}">${esc(t.label)}</span></div>
      ${t.example ? `<div><span class="mt-example">Example order</span></div>` : ""}</div>
    <div class="mt-bar2" aria-hidden="true"><i style="width:${t.total ? Math.round((t.done / t.total) * 100) : 0}%"></i></div>
    <ul class="mt-items">${t.items.map(itemHtml).join("")}</ul>
    <div class="mt-foot">${ready ? `Ready at ${esc(fmtTime(t.ready_at))}. Pick it up at the pass. Mark it picked up on the iPad.` : `Ordered ${esc(fmtTime(t.placed_at))}. ${t.done} of ${t.total} item${t.total === 1 ? "" : "s"} done.`}</div></article>`;
}

function render() {
  const s = state;
  if (!s) return;
  let html = "";
  if (s.example) html += `<div class="mt-banner">EXAMPLE DATA: these tickets are made up so you can see how the screen works. Real Square orders replace them once Square is connected.</div>`;
  if (s.poll_error) html += `<div class="mt-banner err">${esc(s.poll_error)}</div>`;
  if (s.admin) {
    html += `<div class="mt-picker"><label class="filter-field"><span>Manager view: whose tickets?</span><select class="input-control" id="mtPick"><option value="">Pick a server…</option>${(s.servers || []).map((v) => `<option value="${v.id}"${String(v.id) === String(s.viewing?.id ?? "") ? " selected" : ""}>${esc(v.name)}${v.team_member_id ? ` (${v.open_count} open)` : " (not linked to Square yet)"}</option>`).join("")}</select></label></div>`;
  }
  if (!s.viewing) {
    html += `<div class="empty-state"><strong>Pick a server above</strong>You'll see exactly what that server sees on their phone.</div>`;
  } else if (!s.linked) {
    html += `<div class="empty-state"><strong>${s.viewing.self ? "Your login isn't linked to your Square name yet." : `${esc(s.viewing.name)} isn't linked to a Square name yet.`}</strong>${s.viewing.self ? "Ask a manager to link you on the Staff &amp; Schedules screen." : "Link it under Staff &amp; Schedules → Server phone view."}</div>`;
  } else {
    const ready = s.tickets.filter((t) => t.stage === "ready").length, partial = s.tickets.filter((t) => t.stage === "partial").length, cooking = s.tickets.length - ready - partial;
    html += `<div class="mt-bar"><div class="mt-who">${s.viewing.self ? "Your" : `${esc(s.viewing.name)}'s`} open tickets</div>
      <div class="mt-counts"><span class="mt-count ready">${ready} ready</span><span class="mt-count partial">${partial} partly ready</span><span class="mt-count">${cooking} cooking</span></div></div>
      <p class="mt-note"><span class="mt-live${failing ? " off" : ""}" id="mtLive"><i></i><span id="mtLiveText"></span></span></p>`;
    html += s.tickets.length ? `<div class="mt-list">${s.tickets.map(ticketHtml).join("")}</div>`
      : `<div class="empty-state"><strong>No open tickets</strong>When you ring in food, it shows up here and updates by itself.</div>`;
    html += `<p class="mt-note" style="margin-top:14px">View only. To mark food picked up, use the iPad by the pass, once you have the food in hand.</p>`;
  }
  view.innerHTML = html;
  const pick = document.getElementById("mtPick");
  if (pick) pick.addEventListener("change", () => { forUser = pick.value; history.replaceState(null, "", forUser ? `?user=${encodeURIComponent(forUser)}` : location.pathname); load(); });
  tick();
}

function tick() {
  const now = Date.now();
  view.querySelectorAll("[data-since]").forEach((el) => { el.querySelector("span").textContent = clock(mins(el.dataset.since, now)); });
  const lt = document.getElementById("mtLiveText");
  if (lt) lt.textContent = failing ? "Can't reach the server. Showing the last update." : `Updating live · ${new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", second: "2-digit" }).format(lastOk || now)}`;
}

let inflight = false;
async function load() {
  if (inflight) return; inflight = true;
  try {
    state = await api(`/api/my-tickets${forUser ? `?user=${encodeURIComponent(forUser)}` : ""}`);
    failing = false; lastOk = Date.now();
    document.getElementById("adminBack").hidden = !state.admin;
    // Redraw only when something changed (keeps an open manager picker from snapping shut every 4 seconds).
    const sig = JSON.stringify({ ...state, now: 0 }) + state.tickets.map(ageClass).join();
    if (sig !== lastSig) { lastSig = sig; render(); } else tick();
  } catch (e) {
    if (!state) view.innerHTML = `<div class="empty-state"><strong>${esc(e.message)}</strong>If you are a server and this looks wrong, ask a manager to check your Server group.</div>`;
    else { failing = true; tick(); }
  } finally { inflight = false; }
}

load();
setInterval(() => { if (!document.hidden) load(); }, 4000);
setInterval(tick, 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
