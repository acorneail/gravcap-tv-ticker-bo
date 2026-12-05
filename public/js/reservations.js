// Party & KaraFun karaoke rooms: calendar, bookings, reports, rooms setup. Owners see money; managers don't
// (the server never sends it to them, this page just doesn't draw the empty spots).
import { api, esc, money, toast } from "./common.js";

const $v = document.getElementById("rvView");
let ME = null, ROOMS = [], weekStart = null;
const STATUS = { inquiry: "Inquiry", held: "Held", confirmed: "Confirmed (deposit in)", completed: "Completed", no_show: "No-show", canceled: "Canceled" };
const SHORT = { inquiry: "Inquiry", held: "Held", confirmed: "Confirmed", completed: "Completed", no_show: "No-show", canceled: "Canceled" };
const PILL = { inquiry: "pill-neutral", held: "pill-warn", confirmed: "pill-ok", completed: "pill-forest", no_show: "pill-alert", canceled: "pill-neutral" };
const TRIVIA_STATUS = { inquiry: "Waitlist / inquiry", held: "Held", confirmed: "Reserved", completed: "Played", no_show: "No-show", canceled: "Canceled" };
const isTrivia = (room) => room?.kind === "trivia";
const tpill = (s) => `<span class="pill ${PILL[s]}">${esc(TRIVIA_STATUS[s] || s)}</span>`;
const pill = (s) => `<span class="pill ${PILL[s]}">${esc(SHORT[s] || s)}</span>`;
const addDays = (d, n) => { const [y, m, dd] = d.split("-").map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10); };
const dayDate = (d) => { const [y, m, dd] = d.split("-").map(Number); return new Date(Date.UTC(y, m - 1, dd, 12)); };
const fmtD = (d, o) => dayDate(d).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
const t12 = (local) => { const [h, mi] = local.slice(11, 16).split(":").map(Number); return `${h % 12 || 12}${mi ? `:${String(mi).padStart(2, "0")}` : ""}${h >= 12 ? "pm" : "am"}`; };
const range = (r) => `${t12(r.starts_local)}–${t12(r.ends_local)}`;
const mondayOf = (d) => { const wd = dayDate(d).getUTCDay(); return addDays(d, wd === 0 ? -6 : 1 - wd); };
const dollars = (c) => (c == null ? "" : (c / 100).toFixed(2).replace(/\.00$/, ""));
function setTab(t) { document.querySelectorAll("#evTabs a[data-tab]").forEach((a) => a.classList.toggle("on", a.dataset.tab === t)); }

async function boot() {
  ME = await api("/api/rooms/me");
  weekStart = mondayOf(ME.today);
  document.querySelectorAll("[data-owner]").forEach((el) => { el.hidden = !ME.owner; });
  document.getElementById("rvEyebrow").textContent = ME.owner ? "GRAVCAP BREWING · Owner view" : "GRAVCAP BREWING · Manager view";
  if (!ME.owner) { const b = document.getElementById("rvBack"); b.href = "/my-schedule.html"; b.textContent = "Home"; }
  const bar = document.getElementById("rvBar");
  bar.hidden = false;
  bar.textContent = ME.money ? "Owner view: prices, deposits and revenue are shown. Managers see the same screens without any money." : "Manager view: bookings, rooms and reports without prices, deposits or revenue.";
  bar.classList.toggle("off", !ME.money);
  window.addEventListener("hashchange", route);
  route();
}
async function loadRooms() { ROOMS = (await api("/api/rooms")).rooms; return ROOMS; }

// ---------------- calendar ----------------
async function calendarView() {
  setTab("calendar");
  await loadRooms();
  const rooms = ROOMS.filter((r) => r.active);
  const to = addDays(weekStart, 6);
  const d = await api(`/api/rooms/reservations?from=${weekStart}&to=${to}`);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const sample = ROOMS.some((r) => r.sample);
  $v.innerHTML = `
    <div class="ev-toolbar">
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-outline btn-sm" data-w="-7" aria-label="Previous week">←</button>
        <button class="btn btn-outline btn-sm" data-w="0">This week</button>
        <button class="btn btn-outline btn-sm" data-w="7" aria-label="Next week">→</button>
        <h2 style="margin-left:6px;font-size:18px">${esc(fmtD(weekStart, { month: "short", day: "numeric" }))} – ${esc(fmtD(to, { month: "short", day: "numeric", year: "numeric" }))}</h2>
      </div>
      <button class="btn btn-primary" id="newBk">+ New booking</button>
    </div>
    ${sample ? '<p class="ev-note" style="margin:-6px 0 10px">Sample rooms and bookings (made-up guests, 555 phone numbers). Edit them freely, or remove them under Rooms setup.</p>' : ""}
    <div class="rv-week" style="--rooms:${rooms.length || 1}">
      <div class="rv-weekrow head"><div></div>${rooms.map((r) => `<div>${esc(r.name)}<small>${isTrivia(r) ? `${r.max_per_night} teams a night · up to ${r.capacity} per team` : `Up to ${r.capacity} guests`}</small></div>`).join("")}</div>
      ${days.map((day) => `<div class="rv-weekrow">
        <div class="rv-day ${day === ME.today ? "today" : ""}"><b>${esc(fmtD(day, { weekday: "short" }))}</b><span>${esc(fmtD(day, { month: "numeric", day: "numeric" }))}</span></div>
        ${rooms.map((room) => {
          const items = d.reservations.filter((r) => r.room_id === room.id && r.starts_local.slice(0, 10) === day);
          if (isTrivia(room)) {
            const taken = items.filter((r) => ["held", "confirmed", "completed"].includes(r.status)).length;
            return `<div class="rv-cell rv-tcell">${items.length ? `<div class="rv-tcount ${taken >= room.max_per_night ? "full" : ""}"><b>${taken} of ${room.max_per_night}</b> tables${taken >= room.max_per_night ? " · full" : ""}</div>` : ""}
              ${items.map((r) => `<button class="rv-chip rv-team ${r.status}" data-id="${r.id}"><b>${esc(r.team_name || r.guest_name)}</b>${r.party_size} players · ${esc(TRIVIA_STATUS[r.status])}</button>`).join("")}
              <button class="rv-add" data-room="${room.id}" data-day="${day}" aria-label="Add a trivia team on ${esc(day)}">+ Team</button></div>`;
          }
          return `<div class="rv-cell">${items.map((r) => `<button class="rv-chip ${r.status}" data-id="${r.id}"><span class="t">${esc(range(r))}</span> · ${r.party_size} ppl${r.karafun ? '<span class="rv-kf" title="KaraFun session">KF</span>' : ""}<b>${esc(r.guest_name)}</b>${esc(SHORT[r.status])}${r.occasion ? ` · ${esc(r.occasion)}` : ""}</button>`).join("")}
            <button class="rv-add" data-room="${room.id}" data-day="${day}" aria-label="New booking in ${esc(room.name)} on ${esc(day)}">+ Book</button></div>`;
        }).join("")}</div>`).join("")}
    </div>
    <div class="rv-legend">${Object.keys(SHORT).map((s) => `<span><i class="st-${s}"></i>${SHORT[s]}</span>`).join("")}<span><span class="rv-kf" style="margin:0 4px 0 0">KF</span>KaraFun session</span></div>`;
  $v.querySelectorAll("[data-w]").forEach((b) => b.addEventListener("click", () => { weekStart = +b.dataset.w ? addDays(weekStart, +b.dataset.w) : mondayOf(ME.today); calendarView(); }));
  $v.querySelectorAll(".rv-chip").forEach((b) => b.addEventListener("click", () => openBooking(+b.dataset.id)));
  $v.querySelectorAll(".rv-add").forEach((b) => b.addEventListener("click", () => openBooking(null, { room_id: +b.dataset.room, day: b.dataset.day })));
  document.getElementById("newBk").addEventListener("click", () => openBooking(null, { room_id: rooms[0]?.id, day: ME.today }));
}

// ---------------- booking editor ----------------
async function openBooking(id, pre = {}) {
  if (!ROOMS.length) await loadRooms();
  const r = id ? (await api(`/api/rooms/reservations/${id}`)).reservation : null;
  const room0 = ROOMS.find((x) => x.id === (r?.room_id || pre.room_id)) || ROOMS[0];
  const day = pre.day || ME.today;
  if (isTrivia(room0)) return openTeam(r, room0, pre);
  const v = r || { room_id: room0?.id, status: "inquiry", party_size: "", starts_local: `${day}T19:00`, ends_local: `${day}T${String(19 + Math.max(2, Math.ceil(room0?.min_hours || 2))).padStart(2, "0")}:00`, karafun: true };
  const m = document.createElement("div");
  m.className = "ev-modal";
  m.innerHTML = `<form class="ev-modal-card ev-form" role="dialog" aria-label="Booking" novalidate>
    <h3>${id ? "Booking" : "New booking"} ${r ? pill(r.status) : ""} ${r?.sample ? '<span class="pill pill-warn">Sample</span>' : ""}</h3>
    <div class="ev-grid2">
      <label class="ev-f"><span>Room</span><select name="room_id">${ROOMS.filter((x) => x.active || x.id === v.room_id).map((x) => `<option value="${x.id}" ${x.id === v.room_id ? "selected" : ""}>${esc(x.name)} (up to ${x.capacity})</option>`).join("")}</select></label>
      <label class="ev-f"><span>Status</span><select name="status">${Object.entries(STATUS).filter(([k]) => k !== "canceled" || v.status === "canceled").map(([k, l]) => `<option value="${k}" ${k === v.status ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="ev-f"><span>Starts</span><input type="datetime-local" name="starts_local" value="${esc(v.starts_local)}" /></label>
      <label class="ev-f"><span>Ends</span><input type="datetime-local" name="ends_local" value="${esc(v.ends_local)}" /></label>
      <label class="ev-f"><span>Guest name</span><input name="guest_name" value="${esc(v.guest_name || "")}" maxlength="80" autocomplete="off" /></label>
      <label class="ev-f"><span>Phone</span><input name="guest_phone" type="tel" value="${esc(v.guest_phone || "")}" /></label>
      <label class="ev-f"><span>Party size</span><input name="party_size" inputmode="numeric" value="${esc(v.party_size)}" /></label>
      <label class="ev-f"><span>Occasion <small>(optional)</small></span><input name="occasion" value="${esc(v.occasion || "")}" maxlength="80" placeholder="Birthday, work party…" /></label>
      <label class="ev-f"><span>Email <small>(optional)</small></span><input name="guest_email" type="email" value="${esc(v.guest_email || "")}" /></label>
      <label class="ev-f" data-held ${v.status === "held" ? "" : "hidden"}><span>Hold until <small>(deposit due by)</small></span><input type="datetime-local" name="held_until" value="${esc(v.held_until || "")}" /></label>
    </div>
    <label class="ev-f"><span>Notes</span><textarea name="notes" maxlength="1000" style="min-height:70px">${esc(v.notes || "")}</textarea></label>
    <div class="card" style="padding:12px;background:var(--stone-50)">
      <label class="ev-check"><input type="checkbox" name="karafun" ${v.karafun ? "checked" : ""} /> <span><b>KaraFun karaoke session</b><br><span class="muted" style="font-size:12.5px">Stored now; the app can create the session on the room's KaraFun player once KaraFun is connected.</span></span></label>
      <div class="ev-grid2" style="margin-top:8px">
        <label class="ev-f"><span>KaraFun device <small>(blank = the room's)</small></span><input name="karafun_device_id" value="${esc(v.karafun_device_id || "")}" maxlength="80" /></label>
        <label class="ev-f"><span>KaraFun session ID</span><input name="karafun_session_id" value="${esc(v.karafun_session_id || "")}" maxlength="80" placeholder="${v.karafun ? esc(v.karafun_status === "not_sent" || !v.karafun_status ? "Not created yet" : v.karafun_status) : ""}" /></label>
      </div>
    </div>
    ${ME.money ? `<div class="card" style="padding:12px">
      <div class="ev-sect">Money <span class="muted" style="font-weight:600;font-size:12px">(owners only)</span></div>
      <div class="ev-grid2">
        <label class="ev-f"><span>Price ($) <small>${r ? "" : "blank = from the room's price"}</small></span><input name="quote" inputmode="decimal" value="${r ? dollars(r.quote_cents) : ""}" placeholder="auto" /></label>
        <label class="ev-f"><span>Deposit ($)</span><input name="deposit" inputmode="decimal" value="${r ? dollars(r.deposit_cents) : dollars(room0?.deposit_cents)}" /></label>
        <label class="ev-check"><input type="checkbox" name="deposit_paid" ${r?.deposit_paid ? "checked" : ""} /> Deposit received</label>
        <label class="ev-f"><span>Deposit note</span><input name="deposit_note" value="${esc(r?.deposit_note || "")}" maxlength="200" placeholder="Square receipt, cash…" /></label>
      </div></div>` : ""}
    <div id="bkErr"></div>
    ${r ? `<p class="ev-note">Created by ${esc(r.created_by_name || "")} · last change by ${esc(r.updated_by_name || "")}${r.cancel_reason ? ` · canceled: ${esc(r.cancel_reason)}` : ""}</p>` : ""}
    <div class="ev-sticky rv-modal-foot">
      ${r && r.status !== "canceled" ? '<button type="button" class="btn btn-outline" id="bkCancel" style="color:var(--alert-text);margin-right:auto">Cancel booking</button>' : ""}
      <button type="button" class="btn btn-outline" id="bkClose">Close</button><button class="btn btn-forest" type="submit">${id ? "Save" : "Add booking"}</button>
    </div></form>`;
  document.body.appendChild(m);
  const f = m.querySelector("form");
  f.room_id.addEventListener("change", () => { const nr = ROOMS.find((x) => x.id === +f.room_id.value); if (isTrivia(nr) && !r) { m.remove(); openTeam(null, nr, { day: f.starts_local.value.slice(0, 10) || day }); } });
  let quoteDirty = false;
  f.quote?.addEventListener("input", () => { quoteDirty = true; });
  f.status.addEventListener("change", () => { m.querySelector("[data-held]").hidden = f.status.value !== "held"; if (f.status.value === "confirmed" && f.deposit_paid) f.deposit_paid.checked = true; });
  m.querySelector("#bkClose").addEventListener("click", () => m.remove());
  m.addEventListener("click", (e) => { if (e.target === m) m.remove(); });
  m.querySelector("#bkCancel")?.addEventListener("click", async () => {
    const reason = prompt("Cancel this booking? Reason (optional):", "");
    if (reason === null) return;
    await api(`/api/rooms/reservations/${id}/cancel`, { method: "POST", body: { reason } });
    m.remove(); toast("Booking canceled."); route();
  });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {};
    for (const k of ["room_id", "status", "starts_local", "ends_local", "guest_name", "guest_phone", "party_size", "occasion", "guest_email", "held_until", "notes", "karafun_device_id", "karafun_session_id"]) body[k] = f[k].value;
    body.room_id = +body.room_id; body.party_size = Number(body.party_size); body.karafun = f.karafun.checked;
    if (ME.money) {
      if (quoteDirty || !r) { if (f.quote.value.trim()) body.quote = f.quote.value.trim(); }
      body.deposit = f.deposit.value.trim(); body.deposit_paid = f.deposit_paid.checked; body.deposit_note = f.deposit_note.value;
    }
    try {
      const out = await api(id ? `/api/rooms/reservations/${id}` : "/api/rooms/reservations", { method: id ? "PUT" : "POST", body });
      m.remove();
      toast(out.inquiry_overlaps?.length ? `Saved. Heads up: ${out.inquiry_overlaps.length} inquiry overlaps this time (${out.inquiry_overlaps.map((x) => x.guest_name).join(", ")}).` : "Saved.");
      route();
    } catch (ex) { const el = m.querySelector("#bkErr"); el.innerHTML = `<div class="ev-err">${esc(ex.message)}</div>`; el.scrollIntoView({ block: "center" }); }
  });
}

// ---------------- trivia team table ----------------
let NIGHTS = null;
async function openTeam(r, room, pre = {}) {
  if (!NIGHTS) NIGHTS = (await api("/api/rooms/trivia-nights").catch(() => ({ nights: [] }))).nights;
  const day = r ? r.starts_local.slice(0, 10) : pre.day || ME.today;
  const match = NIGHTS.find((n) => (r?.event_id ? n.id === r.event_id : n.starts_local.slice(0, 10) === day));
  const nightOpts = NIGHTS.map((n) => `<option value="e${n.id}" ${match && match.id === n.id ? "selected" : ""}>${esc(fmtD(n.starts_local.slice(0, 10), { weekday: "short", month: "short", day: "numeric" }))} · ${esc(n.title)} · ${esc(t12(n.starts_local))}</option>`).join("");
  const v = r || { status: "confirmed", party_size: "" };
  const m = document.createElement("div");
  m.className = "ev-modal";
  m.innerHTML = `<form class="ev-modal-card ev-form" role="dialog" aria-label="Trivia team" novalidate>
    <h3>${r ? "Trivia team" : "Add a trivia team"} ${r ? tpill(r.status) : ""} ${r?.sample ? '<span class="pill pill-warn">Sample</span>' : ""}</h3>
    <p class="rv-free">Free: no deposit, no tickets. ${esc(room.name)} takes up to ${room.max_per_night} teams a night, ${room.capacity} players per team.</p>
    <div class="ev-grid2">
      <label class="ev-f"><span>Trivia night</span><select name="night_pick">${nightOpts}<option value="date" ${match ? "" : "selected"}>Another date…</option></select></label>
      <label class="ev-f" data-date ${match ? "hidden" : ""}><span>Date</span><input type="date" name="night" value="${esc(day)}" /></label>
      <label class="ev-f"><span>Team name</span><input name="team_name" value="${esc(v.team_name || "")}" maxlength="60" autocomplete="off" placeholder="Quizzly Bears" /></label>
      <label class="ev-f"><span>Team size <small>(up to ${room.capacity})</small></span><input name="party_size" inputmode="numeric" value="${esc(v.party_size)}" /></label>
      <label class="ev-f"><span>Captain name</span><input name="guest_name" value="${esc(v.guest_name || "")}" maxlength="80" autocomplete="off" /></label>
      <label class="ev-f"><span>Captain phone</span><input name="guest_phone" type="tel" value="${esc(v.guest_phone || "")}" /></label>
      <label class="ev-f"><span>Status</span><select name="status">${Object.entries(TRIVIA_STATUS).filter(([k]) => k !== "canceled" || v.status === "canceled").map(([k, l]) => `<option value="${k}" ${k === v.status ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="ev-f"><span>Email <small>(optional)</small></span><input name="guest_email" type="email" value="${esc(v.guest_email || "")}" /></label>
    </div>
    <label class="ev-f"><span>Notes</span><textarea name="notes" maxlength="1000" style="min-height:60px">${esc(v.notes || "")}</textarea></label>
    <div id="bkErr"></div>
    ${r ? `<p class="ev-note">Added by ${esc(r.created_by_name || "")} · last change by ${esc(r.updated_by_name || "")}${r.cancel_reason ? ` · canceled: ${esc(r.cancel_reason)}` : ""}</p>` : ""}
    <div class="ev-sticky rv-modal-foot">
      ${r && r.status !== "canceled" ? '<button type="button" class="btn btn-outline" id="bkCancel" style="color:var(--alert-text);margin-right:auto">Cancel team</button>' : ""}
      <button type="button" class="btn btn-outline" id="bkClose">Close</button><button class="btn btn-forest" type="submit">${r ? "Save" : "Add team"}</button>
    </div></form>`;
  document.body.appendChild(m);
  const f = m.querySelector("form");
  f.night_pick.addEventListener("change", () => { m.querySelector("[data-date]").hidden = f.night_pick.value !== "date"; });
  m.querySelector("#bkClose").addEventListener("click", () => m.remove());
  m.addEventListener("click", (e) => { if (e.target === m) m.remove(); });
  m.querySelector("#bkCancel")?.addEventListener("click", async () => {
    const reason = prompt("Cancel this team's table? Reason (optional):", "");
    if (reason === null) return;
    await api(`/api/rooms/reservations/${r.id}/cancel`, { method: "POST", body: { reason } });
    m.remove(); toast("Team canceled."); route();
  });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pick = f.night_pick.value;
    const body = { room_id: room.id, team_name: f.team_name.value, guest_name: f.guest_name.value, guest_phone: f.guest_phone.value, guest_email: f.guest_email.value,
      party_size: Number(f.party_size.value), status: f.status.value, notes: f.notes.value, event_id: pick.startsWith("e") ? +pick.slice(1) : null, night: pick === "date" ? f.night.value : "" };
    try {
      const out = await api(r ? `/api/rooms/reservations/${r.id}` : "/api/rooms/reservations", { method: r ? "PUT" : "POST", body });
      m.remove();
      toast(out.night ? `Saved. ${out.night.taken} of ${out.night.cap} tables taken that night.` : "Saved.");
      route();
    } catch (ex) { const el = m.querySelector("#bkErr"); el.innerHTML = `<div class="ev-err">${esc(ex.message)}</div>`; el.scrollIntoView({ block: "center" }); }
  });
}

// ---------------- list ----------------
async function listView() {
  setTab("list");
  const q = new URLSearchParams(location.hash.split("?")[1] || "");
  const status = q.get("status") || "";
  const past = q.get("when") === "past";
  const from = past ? addDays(ME.today, -90) : ME.today, to = past ? addDays(ME.today, -1) : addDays(ME.today, 90);
  const d = await api(`/api/rooms/reservations?from=${from}&to=${to}${status ? `&status=${status}` : ""}`);
  const rows = past ? d.reservations.reverse() : d.reservations;
  $v.innerHTML = `
    <div class="ev-toolbar"><div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      <div class="ev-seg"><button data-when="" class="${past ? "" : "on"}">Upcoming</button><button data-when="past" class="${past ? "on" : ""}">Past 90 days</button></div>
      <select id="stFilter" class="btn btn-outline btn-sm" aria-label="Status"><option value="">All statuses</option>${Object.entries(SHORT).map(([k, l]) => `<option value="${k}" ${k === status ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <button class="btn btn-primary" id="newBk">+ New booking</button></div>
    <div class="card"><div class="ev-scroll"><table class="ev-table"><thead><tr><th>When</th><th>Room</th><th>Guest</th><th class="num">Party</th><th>Status</th><th>KaraFun</th>${ME.money ? '<th class="num">Price</th><th class="num">Deposit</th>' : ""}</tr></thead>
    <tbody>${rows.map((r) => `<tr data-id="${r.id}" style="cursor:pointer"><td><b>${esc(fmtD(r.starts_local.slice(0, 10), { weekday: "short", month: "short", day: "numeric" }))}</b><br><span class="muted">${esc(range(r))}</span></td>
      <td>${esc(r.room_name)}</td><td>${r.room_kind === "trivia" ? `<b>${esc(r.team_name || "")}</b>${r.sample ? ' <span class="pill pill-warn">Sample</span>' : ""}<br><span class="muted" style="font-size:12px">Captain ${esc(r.guest_name)} · ${esc(r.guest_phone || "")}</span>` : `<b>${esc(r.guest_name)}</b>${r.sample ? ' <span class="pill pill-warn">Sample</span>' : ""}<br><span class="muted" style="font-size:12px">${esc(r.guest_phone || "")}${r.occasion ? ` · ${esc(r.occasion)}` : ""}</span>`}</td>
      <td class="num">${r.party_size}</td><td>${r.room_kind === "trivia" ? tpill(r.status) : pill(r.status)}${r.status === "held" && r.held_until ? `<br><span class="muted" style="font-size:12px">until ${esc(fmtD(r.held_until.slice(0, 10), { month: "short", day: "numeric" }))}</span>` : ""}</td>
      <td>${r.karafun ? `<span class="rv-kf" style="margin:0">KF</span> <span class="muted" style="font-size:12px">${esc(r.karafun_session_id ? "session set" : "not created yet")}</span>` : ""}</td>
      ${ME.money ? (r.room_kind === "trivia" ? '<td class="num muted">Free</td><td class="num muted">—</td>' : `<td class="num">${money(r.quote_cents)}</td><td class="num">${money(r.deposit_cents)}<br><span class="muted" style="font-size:12px">${r.deposit_paid ? "received" : "not yet"}</span></td>`) : ""}</tr>`).join("") || `<tr><td colspan="8" class="muted">No bookings.</td></tr>`}</tbody></table></div></div>`;
  $v.querySelectorAll("[data-when]").forEach((b) => b.addEventListener("click", () => { location.hash = `#list?when=${b.dataset.when}&status=${status}`; }));
  document.getElementById("stFilter").addEventListener("change", (e) => { location.hash = `#list?when=${past ? "past" : ""}&status=${e.target.value}`; });
  $v.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => openBooking(+tr.dataset.id)));
  document.getElementById("newBk").addEventListener("click", () => openBooking(null, {}));
}

// ---------------- reports ----------------
async function reportView() {
  setTab("report");
  const q = new URLSearchParams(location.hash.split("?")[1] || "");
  const preset = q.get("p") || "last30";
  const ranges = { last30: [addDays(ME.today, -29), ME.today, "Last 30 days"], next30: [ME.today, addDays(ME.today, 29), "Next 30 days"], month: [ME.today.slice(0, 8) + "01", ME.today, "This month"], last90: [addDays(ME.today, -89), ME.today, "Last 90 days"] };
  const [from, to] = ranges[preset] || ranges.last30;
  const r = await api(`/api/rooms/report?from=${from}&to=${to}`);
  const T = r.totals;
  const maxN = Math.max(1, ...r.party_sizes.map((b) => b.n));
  $v.innerHTML = `
    <div class="ev-toolbar"><div class="ev-seg">${Object.entries(ranges).map(([k, v]) => `<button data-p="${k}" class="${k === preset ? "on" : ""}">${v[2]}</button>`).join("")}</div>
      <span class="muted">${esc(fmtD(from, { month: "short", day: "numeric" }))} – ${esc(fmtD(to, { month: "short", day: "numeric", year: "numeric" }))}</span></div>
    <div class="ev-kpis">
      <div class="card kpi-card"><div class="kpi-label">Bookings</div><div class="kpi-value">${T.bookings}</div><div class="kpi-meta">${T.inquiries} open inquiries</div></div>
      <div class="card kpi-card"><div class="kpi-label">Hours booked</div><div class="kpi-value">${T.hours_booked}</div><div class="kpi-meta">confirmed + completed</div></div>
      <div class="card kpi-card"><div class="kpi-label">Guests</div><div class="kpi-value">${T.guests}</div><div class="kpi-meta">avg party ${T.avg_party ?? "—"}</div></div>
      <div class="card kpi-card"><div class="kpi-label">No-shows</div><div class="kpi-value">${T.no_shows}</div><div class="kpi-meta">${T.no_show_rate_pct == null ? "—" : `${T.no_show_rate_pct}% of finished bookings`}</div></div>
      ${ME.money ? `<div class="card kpi-card"><div class="kpi-label">Room revenue</div><div class="kpi-value rv-money">${money(T.revenue_cents)}</div><div class="kpi-meta">${money(T.pipeline_cents)} more in held/inquiries</div></div>
      <div class="card kpi-card"><div class="kpi-label">Deposits in</div><div class="kpi-value rv-money">${money(T.deposits_cents)}</div><div class="kpi-meta">${money(T.no_show_deposits_cents)} kept from no-shows</div></div>` : ""}
    </div>
    <div class="card" style="margin-bottom:14px"><div class="card-header"><div><h3 class="card-title">By room</h3><p class="card-subtitle">Utilization = confirmed and completed hours ÷ the room's bookable hours (Rooms setup) over the period.</p></div></div><div class="ev-scroll">
      <table class="ev-table"><thead><tr><th>Room</th><th class="num">Bookings</th><th class="num">Hours</th><th class="num">Utilization</th><th class="num">Avg party</th><th class="num">Room filled</th><th class="num">No-shows</th><th class="num">KaraFun</th>${ME.money ? '<th class="num">Revenue</th><th class="num">Deposits</th>' : ""}</tr></thead>
      <tbody>${r.rooms.filter((x) => x.kind !== "trivia").map((x) => `<tr><td><b>${esc(x.room)}</b><br><span class="muted" style="font-size:12px">up to ${x.capacity}</span></td><td class="num">${x.bookings}</td><td class="num">${x.hours_booked} <span class="muted">/ ${x.open_hours}</span></td>
        <td class="num"><b>${x.utilization_pct == null ? "—" : `${x.utilization_pct}%`}</b></td><td class="num">${x.avg_party ?? "—"}</td><td class="num">${x.fill_pct == null ? "—" : `${x.fill_pct}%`}</td><td class="num">${x.no_shows}</td><td class="num">${x.karafun_sessions}</td>
        ${ME.money ? `<td class="num">${money(x.revenue_cents)}</td><td class="num">${money(x.deposits_cents)}</td>` : ""}</tr>`).join("")}</tbody></table></div></div>
    ${r.trivia ? `<div class="card" style="margin-bottom:14px"><div class="card-header"><div><h3 class="card-title">Trivia team tables</h3><p class="card-subtitle">Tables filled = teams ÷ (trivia nights with bookings × teams allowed per night). Free, so no money.</p></div></div>
      <div class="ev-kpis rv-tkpis">
        <div class="kpi-card"><div class="kpi-label">Teams</div><div class="kpi-value">${r.trivia.teams}</div><div class="kpi-meta">${r.trivia.inquiries} on the waitlist</div></div>
        <div class="kpi-card"><div class="kpi-label">Trivia nights</div><div class="kpi-value">${r.trivia.nights}</div><div class="kpi-meta">with team bookings</div></div>
        <div class="kpi-card"><div class="kpi-label">Tables filled</div><div class="kpi-value">${r.trivia.tables_filled_pct == null ? "—" : `${r.trivia.tables_filled_pct}%`}</div><div class="kpi-meta">${r.rooms.filter((x) => x.kind === "trivia").map((x) => `${x.max_per_night} per night`).join(", ")}</div></div>
        <div class="kpi-card"><div class="kpi-label">Players</div><div class="kpi-value">${r.trivia.players}</div><div class="kpi-meta">${r.trivia.teams ? `avg ${Math.round((r.trivia.players / r.trivia.teams) * 10) / 10} per team` : "—"}</div></div>
        <div class="kpi-card"><div class="kpi-label">No-shows</div><div class="kpi-value">${r.trivia.no_shows}</div><div class="kpi-meta">teams</div></div>
      </div></div>` : ""}
    <div class="ev-grid2" style="margin-bottom:14px">
      <div class="card"><div class="card-header"><h3 class="card-title">Party sizes</h3></div><div class="rv-bars">${r.party_sizes.map((b) => `<div class="rv-bar"><span>${b.label}</span><div><i style="width:${Math.round((b.n / maxN) * 100)}%"></i></div><b>${b.n}</b></div>`).join("")}</div></div>
      <div class="card"><div class="card-header"><h3 class="card-title">No-shows</h3></div>${r.no_shows.length ? `<table class="ev-table"><tbody>${r.no_shows.map((x) => `<tr><td>${esc(fmtD(x.starts_local.slice(0, 10), { month: "short", day: "numeric" }))}</td><td><b>${esc(x.guest_name)}</b>${x.team_name ? ` · ${esc(x.team_name)}` : ""}<br><span class="muted" style="font-size:12px">${esc(x.room_name || "")} · ${x.party_size} ppl · ${esc(x.guest_phone || "")}</span></td>${ME.money ? `<td class="num">${x.team_name ? "Free" : `${money(x.deposit_cents)} kept`}</td>` : ""}</tr>`).join("")}</tbody></table>` : '<p class="muted">None in this period.</p>'}</div>
    </div>
    <div class="card"><div class="card-header"><h3 class="card-title">Upcoming</h3></div><div class="ev-scroll"><table class="ev-table"><thead><tr><th>When</th><th>Room</th><th>Guest</th><th class="num">Party</th><th>Status</th>${ME.money ? '<th class="num">Price</th>' : ""}</tr></thead>
      <tbody>${r.upcoming.map((x) => `<tr data-id="${x.id}" style="cursor:pointer"><td>${esc(fmtD(x.starts_local.slice(0, 10), { weekday: "short", month: "short", day: "numeric" }))} · ${esc(range(x))}</td><td>${esc(x.room_name)}</td><td>${x.room_kind === "trivia" ? `<b>${esc(x.team_name || "")}</b> <span class="muted">(${esc(x.guest_name)})</span>` : esc(x.guest_name)}${x.karafun ? '<span class="rv-kf">KF</span>' : ""}</td><td class="num">${x.party_size}</td><td>${x.room_kind === "trivia" ? tpill(x.status) : pill(x.status)}</td>${ME.money ? `<td class="num">${x.room_kind === "trivia" ? "Free" : money(x.quote_cents)}</td>` : ""}</tr>`).join("") || '<tr><td colspan="6" class="muted">Nothing booked yet.</td></tr>'}</tbody></table></div></div>`;
  $v.querySelectorAll("[data-p]").forEach((b) => b.addEventListener("click", () => { location.hash = `#report?p=${b.dataset.p}`; }));
  $v.querySelectorAll("tr[data-id]").forEach((tr) => tr.addEventListener("click", () => openBooking(+tr.dataset.id)));
}

// ---------------- rooms setup ----------------
async function roomsView() {
  setTab("rooms");
  await loadRooms();
  $v.innerHTML = `
    <div class="ev-toolbar"><h2>Rooms</h2><div style="display:flex;gap:6px;flex-wrap:wrap">${ME.owner && !ROOMS.some(isTrivia) ? '<button class="btn btn-outline" id="addTrivia">+ Add trivia tables</button>' : ""}<button class="btn btn-primary" id="addRoom">+ Add room</button></div></div>
    <div class="rv-rooms">${ROOMS.map((r) => `<div class="card rv-room">
      <div class="card-header" style="margin:0"><div><h3>${esc(r.name)} ${r.sample ? '<span class="pill pill-warn">Sample</span>' : ""} ${r.active ? "" : '<span class="pill pill-neutral">Hidden</span>'}</h3><p class="card-subtitle">${isTrivia(r) ? `Trivia team tables · up to ${r.capacity} players per team` : `Up to ${r.capacity} guests`}</p></div><button class="btn btn-outline btn-sm" data-edit="${r.id}">Edit</button></div>
      ${isTrivia(r) ? `<div class="rv-facts"><div><span>Teams per night</span>${r.max_per_night}</div><div><span>Max team size</span>${r.capacity} players</div><div><span>Trivia hours</span>${esc(r.open_time)}–${esc(r.close_time)}</div><div><span>Price</span>Free, no deposit</div><div><span>Tickets</span>None needed</div></div>` : `<div class="rv-facts">
        <div><span>Bookable hours</span>${esc(r.open_time)}–${esc(r.close_time)}</div><div><span>Buffer between bookings</span>${r.buffer_min} min</div><div><span>Minimum booking</span>${r.min_hours} h</div>
        ${ME.money ? `<div><span>Pricing</span>${r.price_mode === "package" ? `Package ${money(r.package_cents)} for ${r.package_hours} h` : `${money(r.hourly_cents)} / hour`}</div>
          <div><span>Extra hour</span>${money(r.hourly_cents)}</div><div><span>Deposit</span>${money(r.deposit_cents)}</div>` : ""}
        <div><span>KaraFun device</span>${esc(r.karafun_device_id || "Not set")}</div>
      </div>`}
      ${r.notes ? `<p class="ev-note">${esc(r.notes)}</p>` : ""}
    </div>`).join("") || '<div class="card">No rooms yet.</div>'}</div>
    ${!ME.money ? '<p class="rv-lock" style="margin-top:12px">Prices and deposits are set by the owners.</p>' : ""}
    ${ME.owner && ROOMS.some((r) => r.sample) ? '<p style="margin-top:14px"><button class="btn btn-outline btn-sm" id="rmSample">Remove all sample rooms and bookings</button></p>' : ""}`;
  document.getElementById("addRoom").addEventListener("click", () => roomDialog(null));
  document.getElementById("addTrivia")?.addEventListener("click", () => triviaDialog(null));
  $v.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => { const r = ROOMS.find((x) => x.id === +b.dataset.edit); (isTrivia(r) ? triviaDialog : roomDialog)(r); }));
  document.getElementById("rmSample")?.addEventListener("click", async () => {
    if (!confirm("Remove the sample rooms and every sample booking?")) return;
    await api("/api/rooms/sample", { method: "POST", body: { action: "remove" } });
    toast("Sample data removed."); roomsView();
  });
}
function roomDialog(r) {
  const v = r || { capacity: 20, buffer_min: 30, min_hours: 2, open_time: "16:00", close_time: "23:00", price_mode: "hourly", active: true };
  const m = document.createElement("div");
  m.className = "ev-modal";
  m.innerHTML = `<form class="ev-modal-card ev-form" novalidate><h3>${r ? "Edit room" : "Add room"}</h3>
    <div class="ev-grid2">
      <label class="ev-f"><span>Name</span><input name="name" value="${esc(v.name || "")}" maxlength="60" /></label>
      <label class="ev-f"><span>Capacity (guests)</span><input name="capacity" inputmode="numeric" value="${v.capacity}" /></label>
      <label class="ev-f"><span>Opens for bookings</span><input type="time" name="open_time" value="${esc(v.open_time)}" /></label>
      <label class="ev-f"><span>Closes <small>(24:00 = midnight)</small></span><input name="close_time" value="${esc(v.close_time)}" placeholder="23:00" /></label>
      <label class="ev-f"><span>Buffer between bookings (min)</span><input name="buffer_min" inputmode="numeric" value="${v.buffer_min}" /></label>
      <label class="ev-f"><span>Minimum booking (hours)</span><input name="min_hours" inputmode="decimal" value="${v.min_hours}" /></label>
      <label class="ev-f"><span>KaraFun device ID <small>(optional)</small></span><input name="karafun_device_id" value="${esc(v.karafun_device_id || "")}" /></label>
      <label class="ev-check" style="align-self:end"><input type="checkbox" name="active" ${v.active ? "checked" : ""} /> Bookable (show on the calendar)</label>
    </div>
    ${ME.money ? `<div class="card" style="padding:12px"><div class="ev-sect">Price <span class="muted" style="font-weight:600;font-size:12px">(owners only)</span></div><div class="ev-grid2">
      <label class="ev-f"><span>Pricing</span><select name="price_mode"><option value="hourly" ${v.price_mode !== "package" ? "selected" : ""}>Hourly</option><option value="package" ${v.price_mode === "package" ? "selected" : ""}>Package</option></select></label>
      <label class="ev-f"><span>Hourly / extra hour ($)</span><input name="hourly" inputmode="decimal" value="${dollars(v.hourly_cents) || ""}" /></label>
      <label class="ev-f"><span>Package price ($)</span><input name="package" inputmode="decimal" value="${dollars(v.package_cents) || ""}" /></label>
      <label class="ev-f"><span>Package length (hours)</span><input name="package_hours" inputmode="decimal" value="${v.package_hours ?? 2}" /></label>
      <label class="ev-f"><span>Deposit ($)</span><input name="deposit" inputmode="decimal" value="${dollars(v.deposit_cents) || ""}" /></label></div></div>` : '<p class="rv-lock">Prices and deposits are set by the owners.</p>'}
    <label class="ev-f"><span>Notes</span><input name="notes" value="${esc(v.notes || "")}" maxlength="500" /></label>
    <div id="rmErr"></div>
    <div class="ev-sticky rv-modal-foot"><button type="button" class="btn btn-outline" id="rmClose">Close</button><button class="btn btn-forest">Save room</button></div></form>`;
  document.body.appendChild(m);
  const f = m.querySelector("form");
  m.querySelector("#rmClose").addEventListener("click", () => m.remove());
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { name: f.name.value, capacity: Number(f.capacity.value), open_time: f.open_time.value, close_time: f.close_time.value, buffer_min: Number(f.buffer_min.value), min_hours: Number(f.min_hours.value), karafun_device_id: f.karafun_device_id.value, active: f.active.checked, notes: f.notes.value };
    if (ME.money) Object.assign(body, { price_mode: f.price_mode.value, hourly: f.hourly.value || "0", package: f.package.value || "0", package_hours: Number(f.package_hours.value), deposit: f.deposit.value || "0" });
    try { await api(r ? `/api/rooms/${r.id}` : "/api/rooms", { method: r ? "PUT" : "POST", body }); m.remove(); toast("Room saved."); roomsView(); }
    catch (ex) { const el = m.querySelector("#rmErr"); el.innerHTML = `<div class="ev-err">${esc(ex.message)}</div>`; el.scrollIntoView({ block: "center" }); }
  });
}

function triviaDialog(r) {
  const v = r || { name: "Trivia team tables", capacity: 6, max_per_night: 12, open_time: "19:00", close_time: "21:30", active: true };
  const lock = !ME.owner;
  const m = document.createElement("div");
  m.className = "ev-modal";
  m.innerHTML = `<form class="ev-modal-card ev-form" novalidate><h3>${r ? "Edit trivia tables" : "Add trivia tables"}</h3>
    <p class="rv-free">Teams reserve a table for a trivia night. Free: no price, deposit or tickets.</p>
    <div class="ev-grid2">
      <label class="ev-f"><span>Name</span><input name="name" value="${esc(v.name || "")}" maxlength="60" /></label>
      <label class="ev-f"><span>Teams per night <small>(tables)</small></span><input name="max_per_night" inputmode="numeric" value="${v.max_per_night}" ${lock ? "disabled" : ""} /></label>
      <label class="ev-f"><span>Max players per team</span><input name="capacity" inputmode="numeric" value="${v.capacity}" ${lock ? "disabled" : ""} /></label>
      <label class="ev-check" style="align-self:end"><input type="checkbox" name="active" ${v.active ? "checked" : ""} /> Bookable (show on the calendar)</label>
      <label class="ev-f"><span>Trivia starts <small>(for dates without a trivia event)</small></span><input type="time" name="open_time" value="${esc(v.open_time)}" /></label>
      <label class="ev-f"><span>Trivia ends</span><input name="close_time" value="${esc(v.close_time)}" placeholder="21:30" /></label>
    </div>
    ${lock ? '<p class="rv-lock">Teams per night and team size are set by the owners.</p>' : ""}
    <label class="ev-f"><span>Notes</span><input name="notes" value="${esc(v.notes || "")}" maxlength="500" /></label>
    <div id="rmErr"></div>
    <div class="ev-sticky rv-modal-foot"><button type="button" class="btn btn-outline" id="rmClose">Close</button><button class="btn btn-forest">Save</button></div></form>`;
  document.body.appendChild(m);
  const f = m.querySelector("form");
  m.querySelector("#rmClose").addEventListener("click", () => m.remove());
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { kind: "trivia", name: f.name.value, open_time: f.open_time.value, close_time: f.close_time.value, buffer_min: 0, min_hours: 1, active: f.active.checked, notes: f.notes.value };
    if (!lock) Object.assign(body, { capacity: Number(f.capacity.value), max_per_night: Number(f.max_per_night.value) });
    try { await api(r ? `/api/rooms/${r.id}` : "/api/rooms", { method: r ? "PUT" : "POST", body }); m.remove(); toast("Saved."); roomsView(); }
    catch (ex) { const el = m.querySelector("#rmErr"); el.innerHTML = `<div class="ev-err">${esc(ex.message)}</div>`; }
  });
}

// ---------------- manager access (owners) ----------------
async function accessView() {
  setTab("access");
  if (!ME.owner) { location.hash = "#calendar"; return; }
  const d = await api("/api/rooms/managers");
  $v.innerHTML = `<div class="card"><div class="card-header"><div><h3 class="card-title">Who can manage room bookings</h3><p class="card-subtitle">Managers can book, edit, cancel and see reports, but never prices, deposits or revenue. Owners always have full access.</p></div></div>
    <table class="ev-table"><tbody>${d.staff.map((s) => `<tr><td><b>${esc(s.name)}</b><br><span class="muted" style="font-size:12px">${esc(s.email)}</span></td><td>${s.owner ? '<span class="pill pill-forest">Owner</span>' : `<label class="ev-check"><input type="checkbox" data-u="${s.id}" ${s.manager ? "checked" : ""} /> Room manager</label>`}</td></tr>`).join("")}</tbody></table></div>`;
  $v.querySelectorAll("[data-u]").forEach((c) => c.addEventListener("change", async () => {
    try { await api(`/api/rooms/managers/${c.dataset.u}`, { method: "PUT", body: { manager: c.checked } }); toast(c.checked ? "Added as a room manager." : "Removed."); }
    catch (e) { toast(e.message); c.checked = !c.checked; }
  }));
}

async function route() {
  const name = (location.hash.slice(1) || "calendar").split("?")[0];
  try {
    if (name === "list") await listView();
    else if (name === "report") await reportView();
    else if (name === "rooms") await roomsView();
    else if (name === "access") await accessView();
    else await calendarView();
  } catch (e) { $v.innerHTML = `<div class="card">${esc(e.message)}</div>`; }
}
boot().catch((e) => { $v.innerHTML = `<div class="card">${esc(e.message)}</div>`; });
