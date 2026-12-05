// Kitchen iPad: Square food tickets, oldest first, with a big checklist and a Ready button.
import { bootDevice, kapi, esc, clockText, elapsedText, CHECK_SVG, kToast, startWake, poller } from "./kiosk-common.js";
import { cookBody } from "./cook-view.js";
import { watchBtn } from "./shared/watch-video.js";

const $ = (id) => document.getElementById(id);
const toastEl = $("kToast");
let state = { tickets: [], cooks: [], warn_min: 8, late_min: 15, example: false, ready_count: 0 };
let offset = 0;                 // server clock minus this iPad's clock
let inflight = 0;               // taps being saved: don't let a refresh overwrite them
let lastSig = "";
let cook = localStorage.getItem("gc_cook") || "";      // who's on: "u:12" or "t:SQUAREID"
const cookName = () => (state.cooks.find((c) => c.key === cook) || {}).name || "";

const now = () => Date.now() + offset;
const ageMin = (t) => (now() - Date.parse(t.placed_at)) / 60000;
const ageClass = (t) => { const m = ageMin(t); return m >= state.late_min ? "age-late" : m >= state.warn_min ? "age-warn" : "age-ok"; };

function itemHtml(t, i) {
  const sub = [i.variation, ...(i.modifiers || [])].filter(Boolean);
  const video = watchBtn(i.video, i.name);
  return `<div class="k-item-wrap${video ? " has-video" : ""}"><button type="button" class="k-item${i.done ? " is-done" : ""}" data-t="${esc(t.id)}" data-i="${esc(i.uid)}" aria-pressed="${i.done}" aria-label="${esc(`${i.quantity} ${i.name}`)}">
    <span class="k-check">${CHECK_SVG}</span>
    <span><span class="k-iname"><span class="k-qty">${i.quantity}×</span>${esc(i.name)}</span>
    ${sub.length ? `<span class="k-isub">${esc(sub.join(" · "))}</span>` : ""}${i.note ? `<span class="k-note">${esc(i.note)}</span>` : ""}
    ${i.done && i.done_by ? `<span class="k-who">✓ ${esc(i.done_by)}</span>` : ""}</span></button>${video}</div>`;
}

function ticketHtml(t) {
  const done = t.items.filter((i) => i.done).length, left = t.items.length - done;
  const who = [t.customer_no ? `Cust #${esc(t.customer_no)}` : "", t.customer_name ? esc(t.customer_name) : "", t.table ? esc(t.table) : ""].filter(Boolean).join(" · ");
  return `<section class="k-ticket ${ageClass(t)}" data-ticket="${esc(t.id)}" aria-label="Order ${t.order_no}">
    <div class="k-thead"><div class="k-trow"><div class="k-order"><small>ORDER</small>${t.order_no}</div><div class="k-elapsed" data-placed="${esc(t.placed_at)}">0:00</div></div>
      ${who ? `<div class="k-cust">${who}</div>` : ""}
      <div class="k-meta"><span class="k-server">${esc(t.server_name || "not set")}</span></div>
      ${t.example ? `<span class="k-example">Example order</span>` : ""}</div>
    <div class="k-progress"><i style="width:${t.items.length ? Math.round((done / t.items.length) * 100) : 0}%"></i></div>
    <div class="k-items">${t.items.map((i) => itemHtml(t, i)).join("")}</div>
    <div class="k-foot"><button type="button" class="k-ready" data-ready="${esc(t.id)}" ${left ? "disabled" : ""}>${left ? `Check off ${left} more item${left === 1 ? "" : "s"}` : "READY"}</button></div></section>`;
}

function render() {
  const sig = JSON.stringify([state.tickets.map((t) => [t.id, t.server_name, t.customer_name, t.items.map((i) => [i.uid, i.done, i.name, i.note, i.done_by, i.video && i.video.url])]), state.example, state.poll_error]);
  $("statCooking").textContent = state.tickets.length;
  $("statReady").textContent = state.ready_count;
  $("cookName").textContent = cookName() || "nobody picked";
  $("banner").innerHTML = (state.example ? `<div class="k-banner">EXAMPLE DATA: these orders are made up so you can see how the screen works. Real Square orders replace them once Square is connected.</div>` : "")
    + (state.poll_error ? `<div class="k-banner err">${esc(state.poll_error)}</div>` : "");
  if (sig === lastSig) return;
  lastSig = sig;
  $("board").innerHTML = state.tickets.length ? state.tickets.map(ticketHtml).join("")
    : `<div class="k-empty"><strong>No orders right now</strong><span>New food orders from Square show up here by themselves.</span></div>`;
  tickTimers();
}

function tickTimers() {
  $("clock").textContent = clockText();
  for (const el of document.querySelectorAll("[data-placed]")) {
    const t = state.tickets.find((x) => x.placed_at === el.dataset.placed);
    el.textContent = elapsedText(now() - Date.parse(el.dataset.placed));
    const card = el.closest(".k-ticket");
    if (t && card) { const c = ageClass(t); if (!card.classList.contains(c)) { card.classList.remove("age-ok", "age-warn", "age-late"); card.classList.add(c); } }
  }
}

async function load() {
  if (inflight) return;
  try {
    const b = await kapi("/api/kitchen/board");
    if (inflight) return;
    offset = Date.parse(b.now) - Date.now();
    state = { ...state, ...b };
    const chip = $("syncChip"); chip.className = "k-chip"; chip.innerHTML = `<i></i>${b.example ? "Example orders" : "Live from Square"} · updated ${new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;
    render();
  } catch (e) {
    const chip = $("syncChip"); chip.className = "k-chip off"; chip.innerHTML = `<i></i>No connection. Retrying…`;
  }
}

// ---- taps ----
async function tapItem(tid, uid) {
  const t = state.tickets.find((x) => x.id === tid); const i = t && t.items.find((x) => x.uid === uid);
  if (!i) return;
  const done = !i.done;
  const who = cookName() || "";
  i.done = done; i.done_by = done ? (who || "This iPad") : null; render();
  inflight++;
  try { await kapi(`/api/kitchen/tickets/${encodeURIComponent(tid)}/items/${encodeURIComponent(uid)}`, { method: "POST", body: { done, cook: cook || undefined } }); }
  catch (e) { kToast(toastEl, e.message); }
  finally { inflight--; await load(); }
}

async function tapReady(tid) {
  const t = state.tickets.find((x) => x.id === tid);
  if (!t) return;
  inflight++;
  try {
    await kapi(`/api/kitchen/tickets/${encodeURIComponent(tid)}/ready`, { method: "POST", body: { cook: cook || undefined } });
    state.tickets = state.tickets.filter((x) => x.id !== tid); state.ready_count++; render();
    kToast(toastEl, `Order ${t.order_no} sent to the servers`, { label: "UNDO", run: async () => { try { await kapi(`/api/kitchen/tickets/${encodeURIComponent(tid)}/reopen`, { method: "POST", body: {} }); } catch (e) { kToast(toastEl, e.message); } await load(); } });
  } catch (e) { kToast(toastEl, e.message); }
  finally { inflight--; await load(); }
}

$("board").addEventListener("click", (e) => {
  const item = e.target.closest("[data-i]"); if (item) return tapItem(item.dataset.t, item.dataset.i);
  const ready = e.target.closest("[data-ready]"); if (ready && !ready.disabled) return tapReady(ready.dataset.ready);
});

// ---- who's on ----
function openCooks() {
  const list = state.cooks;
  $("overlay").innerHTML = `<div class="k-overlay" role="dialog" aria-label="Who's on"><div class="k-sheet"><h2>Who's on?</h2><p>Pick your name and every check mark you tap is saved under it. You can skip this: ticks are then saved under “this iPad”.</p>
    <div class="k-cooks">${list.map((c) => `<button type="button" class="k-btn k-cook${c.key === cook ? " is-on" : ""}" data-cook="${esc(c.key)}">${esc(c.name)}${c.example ? " (example)" : ""}</button>`).join("") || `<p>No cooks are set up yet. A manager adds people to the Cook group in the back office.</p>`}</div>
    <div class="k-sheet-actions"><button type="button" class="k-btn" data-cook="">Nobody / skip</button><button type="button" class="k-btn primary" id="cooksClose">Done</button></div></div></div>`;
  $("overlay").querySelector(".k-sheet").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cook]");
    if (b) { cook = b.dataset.cook; localStorage.setItem("gc_cook", cook); $("overlay").innerHTML = ""; lastSig = ""; render(); }
    if (e.target.id === "cooksClose") $("overlay").innerHTML = "";
  });
}
$("cookBtn").addEventListener("click", openCooks);

// ---- recipes (view only) ----
async function openRecipes() {
  $("overlay").innerHTML = `<div class="k-overlay"><div class="k-sheet light"><p>Loading recipes…</p></div></div>`;
  const sheet = () => $("overlay").querySelector(".k-sheet");
  try {
    const d = await kapi("/api/cook-recipes");
    let cat = "All", q = "";
    const cats = ["All", ...d.categories.filter((c) => d.recipes.some((r) => r.category === c))];
    const list = () => {
      sheet().innerHTML = `<div class="k-sheet-actions" style="margin:0 0 8px;justify-content:space-between"><h2 style="margin:0">Recipes</h2><button type="button" class="k-btn primary" id="rClose">Back to tickets</button></div>
        <p>View only. Ask a manager to change a recipe. <span class="example-badge">Example starters</span></p>
        <input class="input-control rb-search" id="rQ" type="search" placeholder="Search dishes" value="${esc(q)}" aria-label="Search dishes" style="margin-bottom:10px" />
        <div class="rb-cats" role="group" style="margin-bottom:12px">${cats.map((c) => `<button type="button" class="rb-cat${c === cat ? " active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}</div>
        <div class="rb-grid">${d.recipes.filter((r) => (cat === "All" || r.category === cat) && (!q || `${r.title} ${r.ingredients.join(" ")}`.toLowerCase().includes(q.toLowerCase()))).map((r) => `<button type="button" class="rb-card" data-r="${r.id}" style="text-align:left;cursor:pointer"><div class="rb-card-top"><h3>${esc(r.title)}</h3></div><div class="rb-card-meta">${esc(r.category)} · ${esc(r.portion || "")}</div><p>${esc(r.summary || "")}</p></button>`).join("")}</div>`;
      const qEl = sheet().querySelector("#rQ"); qEl.addEventListener("input", (e) => { q = e.target.value; const pos = e.target.selectionStart; list(); const n = sheet().querySelector("#rQ"); n.focus(); n.setSelectionRange(pos, pos); });
      sheet().querySelector("#rClose").addEventListener("click", () => { $("overlay").innerHTML = ""; });
      sheet().querySelector(".rb-cats").addEventListener("click", (e) => { const b = e.target.closest("[data-cat]"); if (b) { cat = b.dataset.cat; list(); } });
      sheet().querySelector(".rb-grid").addEventListener("click", (e) => { const b = e.target.closest("[data-r]"); if (b) detail(+b.dataset.r); });
    };
    const detail = async (id) => {
      sheet().innerHTML = `<p>Loading…</p>`;
      const r = await kapi(`/api/cook-recipes/${id}`);
      sheet().innerHTML = `<div class="k-sheet-actions" style="margin:0 0 8px;justify-content:space-between"><button type="button" class="k-btn" id="rBack">‹ All recipes</button><button type="button" class="k-btn primary" id="rClose">Back to tickets</button></div>
        <h2>${esc(r.title)}</h2><p>${esc(r.data.summary || "")} <span class="rb-ver">v${r.version}</span> ${r.is_seed && r.version === 1 ? `<span class="example-badge">Example starter</span>` : ""}</p><div class="rb-body">${cookBody(r.data)}</div>`;
      sheet().querySelector("#rBack").addEventListener("click", list);
      sheet().querySelector("#rClose").addEventListener("click", () => { $("overlay").innerHTML = ""; });
      sheet().scrollTop = 0;
    };
    list();
  } catch (e) { sheet().innerHTML = `<p>${esc(e.message)}</p><button type="button" class="k-btn primary" id="rClose">Close</button>`; sheet().querySelector("#rClose").addEventListener("click", () => { $("overlay").innerHTML = ""; }); }
}
$("recipesBtn").addEventListener("click", openRecipes);

// ---- go ----
(async () => {
  const me = await bootDevice("kitchen");
  if (!me) return;
  startWake($("wakeChip"));
  $("clock").textContent = clockText();
  setInterval(tickTimers, 1000);
  poller(load, 4000);
})();
