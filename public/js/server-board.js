// Server iPad: orders the kitchen has marked Ready, oldest first. Tap Picked up when the food leaves the pass.
import { bootDevice, kapi, esc, clockText, elapsedText, kToast, startWake, poller } from "./kiosk-common.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("kToast");
let state = { tickets: [], cooking: 0, example: false };
let offset = 0, inflight = 0, lastSig = "";
const WARN_MIN = 3, LATE_MIN = 6;   // minutes a finished order may sit before it turns amber, then red
const now = () => Date.now() + offset;
const waitMin = (t) => (now() - Date.parse(t.ready_at)) / 60000;
const cls = (t) => { const m = waitMin(t); return m >= LATE_MIN ? "ready-late" : m >= WARN_MIN ? "ready-warn" : "ready-ok"; };
const timeText = (iso) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Detroit", hour: "numeric", minute: "2-digit" });

function ticketHtml(t) {
  const who = [t.customer_no ? `Cust #${esc(t.customer_no)}` : "", t.customer_name ? esc(t.customer_name) : ""].filter(Boolean).join(" · ");
  return `<section class="k-ticket ${cls(t)}" data-ticket="${esc(t.id)}" aria-label="Order ${t.order_no} is ready">
    <div class="k-thead"><div class="k-trow"><div class="k-order"><small>ORDER</small>${t.order_no}</div><div class="k-elapsed" data-ready-at="${esc(t.ready_at)}">0:00</div></div>
      ${who ? `<div class="k-cust">${who}</div>` : ""}
      <div class="k-meta"><span class="k-server">${esc(t.server_name || "not set")}</span>${t.table ? `<span>${esc(t.table)}</span>` : ""}</div>
      <div class="k-readyline">Ready at ${esc(timeText(t.ready_at))}${t.ready_by ? ` · cooked by ${esc(t.ready_by)}` : ""}</div>
      ${t.example ? `<span class="k-example">Example order</span>` : ""}</div>
    <div class="k-sum">${t.items.map((i) => `<div><span class="k-qty">${i.quantity}×</span><span>${esc(i.name)}${i.variation ? ` (${esc(i.variation)})` : ""}</span></div>`).join("")}</div>
    <div class="k-foot"><button type="button" class="k-pick" data-pick="${esc(t.id)}">PICKED UP</button></div></section>`;
}

function render() {
  $("statReady").textContent = state.tickets.length;
  $("statCooking").textContent = state.cooking;
  $("banner").innerHTML = state.example ? `<div class="k-banner">EXAMPLE DATA: these orders are made up so you can see how the screen works. Real Square orders replace them once Square is connected.</div>` : "";
  const sig = JSON.stringify([state.tickets.map((t) => [t.id, t.ready_at, t.server_name, t.items.length]), state.example]);
  if (sig === lastSig) return;
  lastSig = sig;
  $("board").innerHTML = state.tickets.length ? state.tickets.map(ticketHtml).join("")
    : `<div class="k-empty"><strong>Nothing waiting</strong><span>When the kitchen marks an order Ready, it shows up here.</span></div>`;
  tick();
}

function tick() {
  $("clock").textContent = clockText();
  for (const el of document.querySelectorAll("[data-ready-at]")) {
    const t = state.tickets.find((x) => x.ready_at === el.dataset.readyAt);
    el.textContent = elapsedText(now() - Date.parse(el.dataset.readyAt));
    const card = el.closest(".k-ticket");
    if (t && card) { const c = cls(t); if (!card.classList.contains(c)) { card.classList.remove("ready-ok", "ready-warn", "ready-late"); card.classList.add(c); } }
  }
}

async function load() {
  if (inflight) return;
  try {
    const b = await kapi("/api/server/board");
    if (inflight) return;
    offset = Date.parse(b.now) - Date.now();
    state = { ...state, ...b };
    const chip = $("syncChip"); chip.className = "k-chip"; chip.innerHTML = `<i></i>${b.example ? "Example orders" : "Live from Square"} · updated ${new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;
    render();
  } catch { const chip = $("syncChip"); chip.className = "k-chip off"; chip.innerHTML = `<i></i>No connection. Retrying…`; }
}

$("board").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-pick]"); if (!b) return;
  const id = b.dataset.pick, t = state.tickets.find((x) => x.id === id);
  b.disabled = true; inflight++;
  try {
    await kapi(`/api/server/tickets/${encodeURIComponent(id)}/picked-up`, { method: "POST", body: {} });
    state.tickets = state.tickets.filter((x) => x.id !== id); render();
    kToast(toastEl, `Order ${t ? t.order_no : ""} picked up`);
  } catch (ex) { kToast(toastEl, ex.message); b.disabled = false; }
  finally { inflight--; await load(); }
});

(async () => {
  const me = await bootDevice("server");
  if (!me) return;
  startWake($("wakeChip"));
  $("clock").textContent = clockText();
  setInterval(tick, 1000);
  poller(load, 4000);
})();
