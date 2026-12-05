// Party and KaraFun karaoke room reservations (back office). Owners and room managers book, edit, cancel and report.
// Money (prices, quotes, deposits, revenue) is owner-only: it is removed from every response a manager gets, and
// money fields a manager sends are ignored. No double booking: held/confirmed/completed bookings on the same room
// can't overlap, counting the room's buffer (turnover) time on both sides.
// Trivia team tables (kind "trivia") work by night instead of by time: each trivia night takes up to max_per_night
// teams of at most `capacity` players. They're free (no price or deposit) and need no tickets.
import { json, HttpError, readJson } from "./lib/http.js";
import { writeAudit } from "./lib/auth.js";
import { dateInTz, addDays, DEFAULT_TZ } from "./lib/time.js";
import { localTime, dollarsToCents } from "./events-core.js";
import { ensureAllHorizons } from "./events-series.js";

export const STATUSES = ["inquiry", "held", "confirmed", "completed", "no_show", "canceled"];
export const BLOCKING = ["held", "confirmed", "completed"]; // an inquiry doesn't hold the room (it's flagged instead)
const MIN = 60000;
const tz = (env) => env.BUSINESS_TZ || DEFAULT_TZ;

// ---------------- pure helpers ----------------
/** Do two bookings collide once the room's buffer is kept free around each? Times are UTC ISO strings. */
export function overlaps(a, b, bufferMin = 0) {
  const pad = bufferMin * MIN;
  return Date.parse(a.starts_at) < Date.parse(b.ends_at) + pad && Date.parse(a.ends_at) + pad > Date.parse(b.starts_at);
}
export const hoursBetween = (s, e) => Math.round(((Date.parse(e) - Date.parse(s)) / 3600000) * 100) / 100;
/** Price for this room for `hours`: hourly x hours, or the package (extra time beyond the package at the hourly rate). */
export function quoteFor(room, hours) {
  if (room.price_mode === "package") {
    const extra = Math.max(0, hours - (room.package_hours || 0));
    return room.package_cents + Math.round(extra * (room.hourly_cents || 0));
  }
  return Math.round(hours * (room.hourly_cents || 0));
}
const hm = (s) => { const [h, m] = String(s).split(":").map(Number); return h * 60 + (m || 0); };
export const openHoursPerDay = (room) => Math.max(0, (hm(room.close_time) - hm(room.open_time)) / 60);

// ---------------- access ----------------
async function access(env, user) {
  if (!user) throw new HttpError(401, "Please sign in.");
  if (user.device) throw new HttpError(403, "Room bookings open from an owner or manager login.");
  if (user.role === "admin") return { money: true, owner: true, name: user.name };
  const m = await env.DB.prepare("SELECT 1 x FROM room_managers WHERE user_id = ?").bind(user.id).first();
  if (!m) throw new HttpError(403, "Room bookings are for owners and managers.");
  return { money: false, owner: false, name: user.name };
}

// ---------------- sample data ----------------
const SAMPLE_ROOMS = [
  { name: "Karaoke Room (20)", capacity: 20, price_mode: "hourly", hourly_cents: 6000, package_cents: 0, package_hours: 2, deposit_cents: 5000, buffer_min: 30, min_hours: 2, open_time: "16:00", close_time: "24:00", notes: "SAMPLE room settings. Change the prices, deposit and hours to the real ones." },
  { name: "Party Room (30)", capacity: 30, price_mode: "package", hourly_cents: 7500, package_cents: 30000, package_hours: 3, deposit_cents: 10000, buffer_min: 30, min_hours: 3, open_time: "12:00", close_time: "24:00", notes: "SAMPLE room settings. Package = 3 hours; extra time at the hourly rate." },
  { name: "Trivia team tables", kind: "trivia", capacity: 6, max_per_night: 12, price_mode: "hourly", hourly_cents: 0, package_cents: 0, package_hours: 2, deposit_cents: 0, buffer_min: 0, min_hours: 1, open_time: "19:00", close_time: "21:30", notes: "SAMPLE trivia setup: up to 12 teams a night, 6 players per team. Free, no deposit or tickets." }
];
// [roomIndex (0 karaoke, 1 party), dayOffset, start, hours, guest, party, status, occasion, karafun]
const SAMPLE_BOOKINGS = [
  [0, -20, "19:00", 2, "Jordan Miller", 14, "completed", "Birthday", 1],
  [1, -18, "18:00", 3, "Priya Shah", 26, "completed", "Work party", 1],
  [0, -15, "20:00", 2, "Marcus Lee", 12, "no_show", "Birthday", 1],
  [1, -13, "13:00", 3, "Hannah Kowalski", 22, "completed", "Baby shower", 0],
  [0, -11, "18:30", 3, "Tyler Brooks", 18, "completed", "Bachelor party", 1],
  [1, -8, "19:00", 4, "Oxford Rotary (sample)", 30, "completed", "Club social", 1],
  [0, -6, "21:00", 2, "Alexis Romero", 9, "no_show", "Night out", 1],
  [0, -3, "19:00", 2, "Sam Patel", 16, "completed", "Birthday", 1],
  [1, -2, "17:00", 3, "Grace Nowak", 24, "completed", "Retirement", 0],
  [0, 1, "19:00", 2, "Chris Daniels", 15, "confirmed", "Birthday", 1],
  [1, 2, "18:00", 3, "Megan O'Neil", 28, "confirmed", "Holiday party", 1],
  [0, 3, "20:00", 3, "Devon Carter", 20, "held", "Bachelorette", 1],
  [1, 5, "14:00", 3, "Lauren Fisher", 18, "inquiry", "Kids' party (parents only karaoke)", 0],
  [0, 6, "18:00", 2, "Noah Bennett", 11, "confirmed", "Team night", 1],
  [1, 9, "19:00", 4, "Kim Tran", 30, "held", "Company party", 1],
  [0, 12, "21:00", 2, "Riley Adams", 8, "inquiry", "Birthday", 1],
  [1, 16, "18:00", 3, "Ethan Clark", 25, "confirmed", "Engagement party", 1]
];
// Trivia team tables on weekly sample trivia nights (+4 days matches the sample "Trivia Night" event).
// [dayOffset, team, captain, players, status]
const SAMPLE_TRIVIA = [
  [-10, "Quizzly Bears", "Dana Whitfield", 5, "completed"], [-10, "Brew-ski Brainiacs", "Leo Martins", 6, "completed"], [-10, "The Usual Suspects", "Ivy Chen", 4, "no_show"],
  [-3, "Quizzly Bears", "Dana Whitfield", 6, "completed"], [-3, "Les Quizerables", "Omar Haddad", 5, "completed"], [-3, "Trivia Newton-John", "Beth Lawson", 4, "completed"], [-3, "Hops & Answers", "Ray Duncan", 6, "completed"],
  [4, "Quizzly Bears", "Dana Whitfield", 6, "confirmed"], [4, "Les Quizerables", "Omar Haddad", 5, "confirmed"], [4, "Hops & Answers", "Ray Duncan", 4, "confirmed"],
  [4, "Brew-ski Brainiacs", "Leo Martins", 6, "held"], [4, "Oxford Know-It-Alls", "Tess Rinaldi", 3, "inquiry"],
  [11, "Trivia Newton-John", "Beth Lawson", 5, "confirmed"], [11, "Quizzly Bears", "Dana Whitfield", 6, "inquiry"]
];
export async function ensureSampleRooms(env) {
  const db = env.DB;
  if (await db.prepare("SELECT value FROM settings WHERE key = 'rooms_sample_loaded'").first()) return;
  if ((await db.prepare("SELECT COUNT(*) AS n FROM rooms").first()).n) return;
  const ids = [];
  for (const [i, r] of SAMPLE_ROOMS.entries()) {
    const res = await db.prepare(`INSERT INTO rooms (name, capacity, price_mode, hourly_cents, package_cents, package_hours, deposit_cents, buffer_min, min_hours, open_time, close_time, notes, sort, is_sample, kind, max_per_night)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(r.name, r.capacity, r.price_mode, r.hourly_cents, r.package_cents, r.package_hours, r.deposit_cents, r.buffer_min, r.min_hours, r.open_time, r.close_time, r.notes, i, r.kind || "room", r.max_per_night ?? null).run();
    ids.push({ id: res.meta.last_row_id, ...r });
  }
  const today = dateInTz(new Date(), tz(env));
  for (const [k, [ri, day, start, hours, guest, party, status, occasion, kf]] of SAMPLE_BOOKINGS.entries()) {
    const room = ids[ri];
    const d = addDays(today, day);
    const s = localTime(`${d}T${start}`, "start", { tz: tz(env) });
    const endMs = Date.parse(s.utc) + hours * 3600000;
    const endLocal = localFromUtc(new Date(endMs).toISOString(), tz(env));
    const confirmed = ["confirmed", "completed", "no_show"].includes(status);
    await db.prepare(`INSERT INTO room_reservations (room_id, guest_name, guest_phone, guest_email, party_size, occasion, starts_local, starts_at, ends_local, ends_at, status,
        held_until, quote_cents, deposit_cents, deposit_paid, notes, karafun, karafun_device_id, karafun_status, created_by_name, updated_by_name, is_sample)
      VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'Sample data', 'Sample data', 1)`)
      .bind(room.id, `${guest}`, `(248) 555-01${String(10 + k).padStart(2, "0")}`, party, occasion, s.local, s.utc, endLocal, new Date(endMs).toISOString(), status,
        status === "held" ? `${addDays(d, -2)}T17:00` : null, quoteFor(room, hours), room.deposit_cents, confirmed ? 1 : 0,
        status === "no_show" ? "SAMPLE: didn't arrive; deposit kept." : "SAMPLE booking for testing.", kf, kf ? "not_sent" : null).run();
  }
  const tri = ids.find((r) => r.kind === "trivia");
  for (const [k, [day, team, captain, players, status]] of SAMPLE_TRIVIA.entries()) {
    const d = addDays(today, day);
    const s = localTime(`${d}T${tri.open_time}`, "start", { tz: tz(env) }), e = localTime(`${d}T${tri.close_time}`, "end", { tz: tz(env) });
    const ev = await db.prepare("SELECT id FROM events WHERE substr(starts_local, 1, 10) = ? AND title LIKE '%Trivia%' AND status != 'canceled' LIMIT 1").bind(d).first().catch(() => null);
    await db.prepare(`INSERT INTO room_reservations (room_id, guest_name, guest_phone, party_size, starts_local, starts_at, ends_local, ends_at, status, held_until, quote_cents, deposit_cents, deposit_paid,
        notes, karafun, team_name, event_id, created_by_name, updated_by_name, is_sample) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 0, ?, ?, 'Sample data', 'Sample data', 1)`)
      .bind(tri.id, captain, `(248) 555-01${String(40 + k).padStart(2, "0")}`, players, s.local, s.utc, e.local, e.utc, status, status === "held" ? `${addDays(d, -1)}T17:00` : null,
        status === "inquiry" ? "SAMPLE: waitlist / not confirmed yet." : "SAMPLE trivia team.", team, ev?.id ?? null).run();
  }
  await db.prepare("INSERT INTO settings (key, value) VALUES ('rooms_sample_loaded', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
}
async function removeSampleRooms(db) {
  await db.prepare("DELETE FROM room_reservations WHERE is_sample = 1 OR room_id IN (SELECT id FROM rooms WHERE is_sample = 1)").run();
  await db.prepare("DELETE FROM rooms WHERE is_sample = 1").run();
  await db.prepare("INSERT INTO settings (key, value) VALUES ('rooms_sample_loaded', 'removed') ON CONFLICT(key) DO UPDATE SET value = 'removed'").run();
}
/** UTC ISO -> 'YYYY-MM-DDTHH:MM' wall time in tz. */
export function localFromUtc(iso, zone = DEFAULT_TZ) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// ---------------- views ----------------
const ROOM_MONEY = ["hourly_cents", "package_cents", "deposit_cents"];
const RES_MONEY = ["quote_cents", "deposit_cents", "deposit_note"];
function roomView(r, a) {
  const out = { ...r, active: !!r.active, sample: !!r.is_sample };
  if (!a.money) for (const k of ROOM_MONEY) delete out[k];
  return out;
}
function resView(r, a) {
  const out = { ...r, karafun: !!r.karafun, deposit_paid: !!r.deposit_paid, sample: !!r.is_sample, hours: hoursBetween(r.starts_at, r.ends_at) };
  if (!a.money) { for (const k of RES_MONEY) delete out[k]; delete out.deposit_paid; }
  return out;
}

// ---------------- validation ----------------
const txt = (v, name, max, req = false) => {
  const s = String(v ?? "").trim();
  if (req && !s) throw new HttpError(400, `${name} is required.`);
  if (s.length > max) throw new HttpError(400, `${name} is too long.`);
  return s || null;
};
function validateRoom(b, a, cur = {}) {
  const name = txt(b.name ?? cur.name, "Room name", 60, true);
  const kind = cur.kind || (b.kind === "trivia" ? "trivia" : "room");
  if (kind === "trivia" && !a.owner && cur.id && ((b.capacity !== undefined && Number(b.capacity) !== cur.capacity) || (b.max_per_night !== undefined && Number(b.max_per_night) !== cur.max_per_night))) {
    throw new HttpError(403, "The team size limit and teams per night are set by the owners.");
  }
  if (kind === "trivia" && !a.owner && !cur.id) throw new HttpError(403, "Owners set up trivia tables.");
  const capacity = Number(b.capacity ?? cur.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) throw new HttpError(400, kind === "trivia" ? "Max team size must be a whole number from 1 to 500." : "Capacity must be a whole number from 1 to 500.");
  const perNight = kind === "trivia" ? Number(b.max_per_night ?? cur.max_per_night ?? 10) : null;
  if (kind === "trivia" && (!Number.isInteger(perNight) || perNight < 1 || perNight > 200)) throw new HttpError(400, "Teams per night must be a whole number from 1 to 200.");
  const buffer = Number(b.buffer_min ?? cur.buffer_min ?? 30);
  if (!Number.isInteger(buffer) || buffer < 0 || buffer > 240) throw new HttpError(400, "Buffer must be 0 to 240 minutes.");
  const minH = Number(b.min_hours ?? cur.min_hours ?? 1);
  if (!(minH >= 0.5 && minH <= 12)) throw new HttpError(400, "Minimum booking must be 0.5 to 12 hours.");
  const tm = (v, n) => { const s = String(v); if (!/^([01]\d|2[0-4]):[0-5]\d$/.test(s) || hm(s) > 1440) throw new HttpError(400, `${n} must be a time like 16:00.`); return s; };
  const open = tm(b.open_time ?? cur.open_time ?? "16:00", "Opens"), close = tm(b.close_time ?? cur.close_time ?? "23:00", "Closes");
  if (hm(close) <= hm(open)) throw new HttpError(400, "Closing time has to be after opening time.");
  const v = {
    name, capacity, buffer_min: buffer, min_hours: minH, open_time: open, close_time: close,
    karafun_device_id: txt(b.karafun_device_id !== undefined ? b.karafun_device_id : cur.karafun_device_id, "KaraFun device", 80),
    notes: txt(b.notes !== undefined ? b.notes : cur.notes, "Notes", 500),
    active: b.active === undefined ? (cur.active ?? 1) : (b.active ? 1 : 0),
    price_mode: cur.price_mode || "hourly", hourly_cents: cur.hourly_cents || 0, package_cents: cur.package_cents || 0, package_hours: cur.package_hours || 2, deposit_cents: cur.deposit_cents || 0,
    kind, max_per_night: perNight
  };
  if (kind === "trivia") { // free: never priced, no turnover buffer
    Object.assign(v, { price_mode: "hourly", hourly_cents: 0, package_cents: 0, deposit_cents: 0, buffer_min: 0 });
    return v;
  }
  if (a.money) { // owners only; a manager's money fields are ignored
    if (b.price_mode !== undefined) v.price_mode = b.price_mode === "package" ? "package" : "hourly";
    if (b.hourly !== undefined) v.hourly_cents = dollarsToCents(b.hourly || 0, "Hourly price");
    if (b.package !== undefined) v.package_cents = dollarsToCents(b.package || 0, "Package price");
    if (b.package_hours !== undefined) { const ph = Number(b.package_hours); if (!(ph >= 0.5 && ph <= 12)) throw new HttpError(400, "Package hours must be 0.5 to 12."); v.package_hours = ph; }
    if (b.deposit !== undefined) v.deposit_cents = dollarsToCents(b.deposit || 0, "Deposit");
  }
  return v;
}

async function findConflicts(db, { room, starts_at, ends_at, excludeId = 0 }) {
  const pad = room.buffer_min * MIN;
  const lo = new Date(Date.parse(starts_at) - pad - 24 * 3600000).toISOString(), hi = new Date(Date.parse(ends_at) + pad).toISOString();
  const rows = (await db.prepare(
    `SELECT id, guest_name, status, starts_local, ends_local, starts_at, ends_at FROM room_reservations
      WHERE room_id = ? AND id != ? AND status IN ('inquiry','held','confirmed','completed') AND starts_at < ? AND ends_at > ?`
  ).bind(room.id, excludeId, hi, lo).all()).results;
  const hits = rows.filter((r) => overlaps({ starts_at, ends_at }, r, room.buffer_min));
  return { blocking: hits.filter((r) => BLOCKING.includes(r.status)), inquiries: hits.filter((r) => r.status === "inquiry") };
}
const t12 = (l) => { const [h, mi] = l.slice(11, 16).split(":").map(Number); return `${h % 12 || 12}${mi ? `:${String(mi).padStart(2, "0")}` : ""}${h >= 12 && h < 24 ? "pm" : "am"}`; };
const dayLabel = (l) => { const [y, m, d] = l.slice(0, 10).split("-").map(Number); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }); };
const conflictMsg = (room, c) => `${room.name} is already booked then: ${c.guest_name}, ${t12(c.starts_local)}–${t12(c.ends_local)} on ${dayLabel(c.starts_local)} (${c.status})${room.buffer_min ? `, plus ${room.buffer_min} min turnover between bookings` : ""}.`;

async function saveReservation(env, a, b, id = 0) {
  const db = env.DB;
  const cur = id ? await db.prepare("SELECT * FROM room_reservations WHERE id = ?").bind(id).first() : null;
  if (id && !cur) throw new HttpError(404, "Booking not found.");
  const pick = (k) => (b[k] !== undefined ? b[k] : cur?.[k]);
  const room = await db.prepare("SELECT * FROM rooms WHERE id = ?").bind(Number(pick("room_id")) || 0).first();
  if (!room) throw new HttpError(400, "Choose a room.");
  const trivia = room.kind === "trivia";
  const guest = txt(pick("guest_name"), trivia ? "Captain name" : "Guest name", 80, true);
  const team = trivia ? txt(pick("team_name"), "Team name", 60, true) : null;
  let phone = String(pick("guest_phone") || "").replace(/\D/g, "");
  if (phone.length === 11 && phone[0] === "1") phone = phone.slice(1);
  if (phone && phone.length !== 10) throw new HttpError(400, "Phone needs 10 digits.");
  const email = txt(pick("guest_email"), "Email", 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new HttpError(400, "That email doesn't look right.");
  const party = Number(pick("party_size"));
  if (!Number.isInteger(party) || party < 1) throw new HttpError(400, "Party size must be a whole number.");
  if (party > room.capacity) throw new HttpError(400, trivia ? `Teams can have up to ${room.capacity} players.` : `A party of ${party} is over ${room.name}'s capacity of ${room.capacity}.`);
  // Trivia: pick the night (a trivia event, or just a date); the table is held for that night's hours.
  let eventId = trivia ? (Number(pick("event_id")) || null) : null;
  let night = trivia ? String(pick("night") || pick("starts_local") || "").slice(0, 10) : null;
  if (trivia && eventId) {
    const ev = await db.prepare("SELECT id, starts_local, ends_local, status FROM events WHERE id = ?").bind(eventId).first();
    if (!ev) throw new HttpError(400, "That trivia night isn't set up any more. Pick another night.");
    if (ev.status === "canceled" && (!cur || cur.event_id !== ev.id)) throw new HttpError(400, "That trivia night was canceled.");
    night = ev.starts_local.slice(0, 10);
    b = { ...b, starts_local: ev.starts_local, ends_local: ev.ends_local || `${night}T${room.close_time === "24:00" ? "23:59" : room.close_time}` };
  } else if (trivia) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(night || "")) throw new HttpError(400, "Pick the trivia night.");
    b = { ...b, starts_local: `${night}T${room.open_time}`, ends_local: `${night}T${room.close_time === "24:00" ? "23:59" : room.close_time}` };
  }
  const s = localTime(trivia ? b.starts_local : pick("starts_local"), "Start", { required: true, tz: tz(env) });
  const e = localTime(trivia ? b.ends_local : pick("ends_local"), "End", { required: true, tz: tz(env) });
  if (e.utc <= s.utc) throw new HttpError(400, "End has to be after start.");
  const hours = hoursBetween(s.utc, e.utc);
  if (hours > 12) throw new HttpError(400, "A booking can be 12 hours at most.");
  let status = String(pick("status") || "inquiry");
  if (!STATUSES.includes(status)) throw new HttpError(400, "Unknown status.");
  if (status === "canceled" && (!cur || cur.status !== "canceled")) throw new HttpError(400, "Use Cancel booking to cancel.");
  const held = localTime(pick("held_until"), "Hold until", { tz: tz(env) });
  const v = {
    room_id: room.id, guest_name: guest, team_name: team, event_id: eventId, guest_phone: phone ? `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` : null, guest_email: email,
    party_size: party, occasion: txt(pick("occasion"), "Occasion", 80), starts_local: s.local, starts_at: s.utc, ends_local: e.local, ends_at: e.utc,
    status, held_until: status === "held" ? held.local : null, notes: txt(pick("notes"), "Notes", 1000),
    karafun: pick("karafun") ? 1 : 0, karafun_device_id: txt(pick("karafun_device_id"), "KaraFun device", 80) || (pick("karafun") ? room.karafun_device_id : null),
    karafun_session_id: txt(pick("karafun_session_id"), "KaraFun session", 80), karafun_status: pick("karafun") ? (cur?.karafun_status || "not_sent") : null,
    quote_cents: cur?.quote_cents ?? quoteFor(room, hours), deposit_cents: cur?.deposit_cents ?? room.deposit_cents, deposit_paid: cur?.deposit_paid ?? 0, deposit_note: cur?.deposit_note ?? null
  };
  if (cur && (cur.room_id !== room.id || cur.starts_at !== s.utc || cur.ends_at !== e.utc)) v.quote_cents = quoteFor(room, hours); // new time or room: new price
  if (trivia) {
    Object.assign(v, { quote_cents: 0, deposit_cents: 0, deposit_paid: 0, deposit_note: null, karafun: 0, karafun_device_id: null, karafun_session_id: null, karafun_status: null });
    return saveTrivia(env, a, { v, cur, id, room, night, status });
  }
  if (a.money) {
    if (b.quote !== undefined && b.quote !== "" && b.quote !== null) v.quote_cents = dollarsToCents(b.quote, "Price");
    if (b.deposit !== undefined) v.deposit_cents = b.deposit === "" ? room.deposit_cents : dollarsToCents(b.deposit, "Deposit");
    if (b.deposit_paid !== undefined) v.deposit_paid = b.deposit_paid ? 1 : 0;
    if (b.deposit_note !== undefined) v.deposit_note = txt(b.deposit_note, "Deposit note", 200);
  }
  if (status === "confirmed") v.deposit_paid = 1; // "confirmed" means the deposit is in
  const checkTime = BLOCKING.includes(status) && !(cur && cur.status === "completed" && status === "completed" && cur.starts_at === s.utc && cur.ends_at === e.utc && cur.room_id === room.id);
  if (checkTime) {
    const c = await findConflicts(db, { room, starts_at: s.utc, ends_at: e.utc, excludeId: id });
    if (c.blocking.length) throw new HttpError(409, conflictMsg(room, c.blocking[0]));
  }
  const cols = Object.keys(v);
  let rid = id;
  if (id) {
    await db.prepare(`UPDATE room_reservations SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`).bind(...cols.map((k) => v[k]), a.name, id).run();
  } else {
    rid = (await db.prepare(`INSERT INTO room_reservations (${cols.join(", ")}, created_by_name, updated_by_name) VALUES (${cols.map(() => "?").join(", ")}, ?, ?)`).bind(...cols.map((k) => v[k]), a.name, a.name).run()).meta.last_row_id;
  }
  // Written, now check again: two people booking the same slot at the same moment can't both keep it.
  if (checkTime) {
    const c2 = await findConflicts(db, { room, starts_at: s.utc, ends_at: e.utc, excludeId: rid });
    const earlier = c2.blocking.find((x) => x.id < rid);
    if (earlier) {
      if (id) await db.prepare(`UPDATE room_reservations SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...cols.map((k) => cur[k]), id).run();
      else await db.prepare("DELETE FROM room_reservations WHERE id = ?").bind(rid).run();
      throw new HttpError(409, conflictMsg(room, earlier));
    }
  }
  const warn = BLOCKING.includes(status) ? (await findConflicts(db, { room, starts_at: s.utc, ends_at: e.utc, excludeId: rid })).inquiries : [];
  const row = await db.prepare("SELECT r.*, rm.name AS room_name, rm.kind AS room_kind FROM room_reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.id = ?").bind(rid).first();
  return { reservation: resView(row, a), inquiry_overlaps: warn.map((w) => ({ id: w.id, guest_name: w.guest_name, starts_local: w.starts_local, ends_local: w.ends_local })) };
}

/** Trivia tables: no time overlap check; instead each night takes at most room.max_per_night teams (held/confirmed/completed). */
async function saveTrivia(env, a, { v, cur, id, room, night, status }) {
  const db = env.DB;
  const cap = room.max_per_night || 0;
  const count = async (exclude) => (await db.prepare(
    "SELECT COUNT(*) AS n FROM room_reservations WHERE room_id = ? AND id != ? AND substr(starts_local, 1, 10) = ? AND status IN ('held','confirmed','completed')"
  ).bind(room.id, exclude, night).first()).n;
  const blocking = BLOCKING.includes(status);
  const sameNight = cur && cur.room_id === room.id && String(cur.starts_local).slice(0, 10) === night && BLOCKING.includes(cur.status);
  const full = (n) => new HttpError(409, `Trivia on ${dayLabel(`${night}T00:00`)} is full: ${n} of ${cap} team tables are reserved. Add them as an inquiry (waitlist), or raise the teams-per-night limit.`);
  if (blocking && !sameNight) { const n = await count(id); if (n >= cap) throw full(n); }
  const cols = Object.keys(v);
  let rid = id;
  if (id) await db.prepare(`UPDATE room_reservations SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`).bind(...cols.map((k) => v[k]), a.name, id).run();
  else rid = (await db.prepare(`INSERT INTO room_reservations (${cols.join(", ")}, created_by_name, updated_by_name) VALUES (${cols.map(() => "?").join(", ")}, ?, ?)`).bind(...cols.map((k) => v[k]), a.name, a.name).run()).meta.last_row_id;
  if (blocking) { // written, now recount: two people taking the last table at once can't both keep it
    const rows = (await db.prepare("SELECT id FROM room_reservations WHERE room_id = ? AND substr(starts_local, 1, 10) = ? AND status IN ('held','confirmed','completed') ORDER BY id").bind(room.id, night).all()).results;
    if (rows.length > cap && rows.findIndex((r) => r.id === rid) >= cap) {
      if (id) await db.prepare(`UPDATE room_reservations SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...cols.map((k) => cur[k]), id).run();
      else await db.prepare("DELETE FROM room_reservations WHERE id = ?").bind(rid).run();
      throw full(cap);
    }
  }
  const row = await db.prepare("SELECT r.*, rm.name AS room_name, rm.kind AS room_kind FROM room_reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.id = ?").bind(rid).first();
  const taken = await count(0);
  return { reservation: resView(row, a), inquiry_overlaps: [], night: { date: night, taken, cap, left: Math.max(0, cap - taken) } };
}

// ---------------- reports ----------------
export async function roomsReport(env, a, { from, to }) {
  const db = env.DB;
  const rooms = (await db.prepare("SELECT * FROM rooms ORDER BY sort, id").all()).results;
  const fromUtc = localTime(`${from}T00:00`, "From", { tz: tz(env) }).utc, toUtc = localTime(`${addDays(to, 1)}T00:00`, "To", { tz: tz(env) }).utc;
  const res = (await db.prepare("SELECT * FROM room_reservations WHERE starts_at >= ? AND starts_at < ?").bind(fromUtc, toUtc).all()).results;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const per = rooms.map((room) => {
    const mine = res.filter((r) => r.room_id === room.id);
    const booked = mine.filter((r) => ["held", "confirmed", "completed"].includes(r.status));
    const used = mine.filter((r) => ["confirmed", "completed"].includes(r.status));
    const hours = used.reduce((s, r) => s + hoursBetween(r.starts_at, r.ends_at), 0);
    const open = openHoursPerDay(room) * days;
    const parties = mine.filter((r) => ["confirmed", "completed", "no_show"].includes(r.status));
    const out = {
      room_id: room.id, room: room.name, capacity: room.capacity, sample: !!room.is_sample,
      bookings: booked.length, inquiries: mine.filter((r) => r.status === "inquiry").length, canceled: mine.filter((r) => r.status === "canceled").length,
      no_shows: mine.filter((r) => r.status === "no_show").length, completed: mine.filter((r) => r.status === "completed").length,
      hours_booked: Math.round(hours * 10) / 10, open_hours: Math.round(open * 10) / 10, utilization_pct: open ? Math.round((hours / open) * 1000) / 10 : null,
      avg_party: parties.length ? Math.round((parties.reduce((s, r) => s + r.party_size, 0) / parties.length) * 10) / 10 : null,
      guests: used.reduce((s, r) => s + r.party_size, 0),
      fill_pct: parties.length ? Math.round((parties.reduce((s, r) => s + r.party_size, 0) / (parties.length * room.capacity)) * 1000) / 10 : null,
      karafun_sessions: used.filter((r) => r.karafun).length, kind: room.kind || "room"
    };
    if (room.kind === "trivia") { // by night: tables filled out of the nightly limit, on nights that had trivia bookings
      const nights = [...new Set(mine.filter((r) => r.status !== "canceled").map((r) => r.starts_local.slice(0, 10)))];
      const seated = mine.filter((r) => ["held", "confirmed", "completed"].includes(r.status));
      Object.assign(out, {
        nights: nights.length, max_per_night: room.max_per_night, teams: seated.length, players: seated.reduce((s, r) => s + r.party_size, 0),
        bookings: seated.length, hours_booked: null, open_hours: null,
        utilization_pct: nights.length && room.max_per_night ? Math.round((seated.length / (nights.length * room.max_per_night)) * 1000) / 10 : null,
        guests: seated.reduce((s, r) => s + r.party_size, 0)
      });
      if (a.money) Object.assign(out, { revenue_cents: 0, deposits_cents: 0, no_show_deposits_cents: 0, pipeline_cents: 0 });
    }
    if (a.money) {
      out.revenue_cents = used.reduce((s, r) => s + (r.quote_cents || 0), 0);
      out.deposits_cents = mine.filter((r) => r.deposit_paid && r.status !== "canceled").reduce((s, r) => s + (r.deposit_cents || 0), 0);
      out.no_show_deposits_cents = mine.filter((r) => r.status === "no_show" && r.deposit_paid).reduce((s, r) => s + (r.deposit_cents || 0), 0);
      out.pipeline_cents = mine.filter((r) => ["held", "inquiry"].includes(r.status)).reduce((s, r) => s + (r.quote_cents || 0), 0);
    }
    return out;
  });
  const partyRooms = new Set(rooms.filter((r) => r.kind !== "trivia").map((r) => r.id)); // party-size chart: rooms only, not trivia teams
  const sizes = res.filter((r) => partyRooms.has(r.room_id) && ["confirmed", "completed", "no_show"].includes(r.status)).map((r) => r.party_size);
  const buckets = [["1–10", 1, 10], ["11–20", 11, 20], ["21–30", 21, 30], ["31+", 31, 9999]].map(([label, lo, hi]) => ({ label, n: sizes.filter((s) => s >= lo && s <= hi).length }));
  const nowUtc = new Date().toISOString();
  const upcoming = (await db.prepare(
    "SELECT r.*, rm.name AS room_name, rm.kind AS room_kind FROM room_reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.ends_at >= ? AND r.status IN ('inquiry','held','confirmed') ORDER BY r.starts_at LIMIT 25"
  ).bind(nowUtc).all()).results.map((r) => resView(r, a));
  const noShows = res.filter((r) => r.status === "no_show").sort((x, y) => (x.starts_at < y.starts_at ? 1 : -1)).map((r) => ({ ...resView(r, a), room_name: rooms.find((m) => m.id === r.room_id)?.name }));
  const roomRows = per.filter((p) => p.kind !== "trivia"), triviaRows = per.filter((p) => p.kind === "trivia"); // totals are party/karaoke rooms; trivia has its own line
  const tot = (k) => roomRows.reduce((s, p) => s + (p[k] || 0), 0);
  const decided = tot("completed") + tot("no_shows");
  const totals = { bookings: tot("bookings"), hours_booked: Math.round(tot("hours_booked") * 10) / 10, guests: tot("guests"), no_shows: tot("no_shows"), no_show_rate_pct: decided ? Math.round((tot("no_shows") / decided) * 1000) / 10 : null, inquiries: tot("inquiries"), avg_party: sizes.length ? Math.round((sizes.reduce((s, n) => s + n, 0) / sizes.length) * 10) / 10 : null };
  if (a.money) Object.assign(totals, { revenue_cents: tot("revenue_cents"), deposits_cents: tot("deposits_cents"), no_show_deposits_cents: tot("no_show_deposits_cents"), pipeline_cents: tot("pipeline_cents") });
  const trivia = triviaRows.length ? {
    teams: triviaRows.reduce((s, p) => s + p.teams, 0), players: triviaRows.reduce((s, p) => s + p.players, 0), nights: Math.max(...triviaRows.map((p) => p.nights)),
    no_shows: triviaRows.reduce((s, p) => s + p.no_shows, 0), inquiries: triviaRows.reduce((s, p) => s + p.inquiries, 0),
    tables_filled_pct: triviaRows[0].utilization_pct
  } : null;
  return { from, to, days, money: a.money, rooms: per, totals, trivia, party_sizes: buckets, upcoming, no_shows: noShows };
}

// ---------------- routes ----------------
export function registerRoomRoutes(route) {
  route("GET", "/api/rooms/me", "any", async ({ env, user }) => {
    const a = await access(env, user);
    await ensureSampleRooms(env);
    return json({ owner: a.owner, money: a.money, name: a.name, timezone: tz(env), today: dateInTz(new Date(), tz(env)), statuses: STATUSES });
  });
  route("GET", "/api/rooms", "any", async ({ env, user }) => {
    const a = await access(env, user);
    await ensureSampleRooms(env);
    const rooms = (await env.DB.prepare("SELECT * FROM rooms ORDER BY sort, id").all()).results;
    return json({ rooms: rooms.map((r) => roomView(r, a)), money: a.money });
  });
  route("POST", "/api/rooms", "any", async ({ env, user, request }) => {
    const a = await access(env, user);
    const v = validateRoom(await readJson(request, 10_000), a);
    const sort = (await env.DB.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM rooms").first()).n;
    const cols = Object.keys(v);
    const id = (await env.DB.prepare(`INSERT INTO rooms (${cols.join(", ")}, sort) VALUES (${cols.map(() => "?").join(", ")}, ?)`).bind(...cols.map((k) => v[k]), sort).run()).meta.last_row_id;
    await writeAudit(env.DB, { actor: user, action: "room_create", detail: `#${id} ${v.name}` });
    return json({ room: roomView(await env.DB.prepare("SELECT * FROM rooms WHERE id = ?").bind(id).first(), a) }, 201);
  });
  route("PUT", "/api/rooms/:id", "any", async ({ env, user, request, params }) => {
    const a = await access(env, user);
    const cur = await env.DB.prepare("SELECT * FROM rooms WHERE id = ?").bind(+params.id).first();
    if (!cur) throw new HttpError(404, "Room not found.");
    const v = validateRoom(await readJson(request, 10_000), a, cur);
    const big = (await env.DB.prepare("SELECT MAX(party_size) AS n FROM room_reservations WHERE room_id = ? AND status IN ('inquiry','held','confirmed') AND ends_at > ?").bind(cur.id, new Date().toISOString()).first()).n;
    if (big && v.capacity < big) throw new HttpError(400, `An upcoming booking has ${big} guests, so capacity can't go below ${big}.`);
    const cols = Object.keys(v);
    await env.DB.prepare(`UPDATE rooms SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...cols.map((k) => v[k]), cur.id).run();
    await writeAudit(env.DB, { actor: user, action: "room_edit", detail: `#${cur.id} ${v.name}` });
    return json({ room: roomView(await env.DB.prepare("SELECT * FROM rooms WHERE id = ?").bind(cur.id).first(), a) });
  });
  // Upcoming trivia nights set up under Events (title contains "trivia"), to link team tables to.
  route("GET", "/api/rooms/trivia-nights", "any", async ({ env, user }) => {
    const a = await access(env, user);
    void a;
    await ensureAllHorizons(env);
    const from = new Date(Date.now() - 12 * 3600000).toISOString();
    const rows = (await env.DB.prepare("SELECT id, title, starts_local, ends_local, status, is_sample FROM events WHERE title LIKE '%trivia%' AND status = 'published' AND series_edit != 'skipped' AND starts_at > ? ORDER BY starts_at LIMIT 40").bind(from).all()).results
      .filter((e) => env.EVENT_TICKETS === "sample" || !e.is_sample);
    return json({ nights: rows.map((e) => ({ id: e.id, title: e.title, starts_local: e.starts_local, ends_local: e.ends_local })) });
  });
  route("GET", "/api/rooms/reservations", "any", async ({ env, user, url }) => {
    const a = await access(env, user);
    await ensureSampleRooms(env);
    const from = url.searchParams.get("from"), to = url.searchParams.get("to");
    const re = /^\d{4}-\d{2}-\d{2}$/;
    const today = dateInTz(new Date(), tz(env));
    const f = re.test(from || "") ? from : addDays(today, -7), t = re.test(to || "") ? to : addDays(today, 30);
    const status = url.searchParams.get("status");
    const rows = (await env.DB.prepare(
      `SELECT r.*, rm.name AS room_name, rm.kind AS room_kind FROM room_reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.starts_local >= ? AND r.starts_local < ? ${STATUSES.includes(status) ? "AND r.status = ?" : ""} ORDER BY r.starts_at`
    ).bind(f, addDays(t, 1), ...(STATUSES.includes(status) ? [status] : [])).all()).results;
    return json({ from: f, to: t, reservations: rows.map((r) => resView(r, a)), money: a.money });
  });
  route("POST", "/api/rooms/reservations", "any", async ({ env, user, request }) => {
    const a = await access(env, user);
    const out = await saveReservation(env, a, await readJson(request, 20_000));
    await writeAudit(env.DB, { actor: user, action: "room_booking_create", detail: `#${out.reservation.id} ${out.reservation.guest_name} ${out.reservation.starts_local} (${out.reservation.status})` });
    return json(out, 201);
  });
  route("GET", "/api/rooms/reservations/:id", "any", async ({ env, user, params }) => {
    const a = await access(env, user);
    const r = await env.DB.prepare("SELECT r.*, rm.name AS room_name, rm.kind AS room_kind FROM room_reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.id = ?").bind(+params.id).first();
    if (!r) throw new HttpError(404, "Booking not found.");
    return json({ reservation: resView(r, a) });
  });
  route("PUT", "/api/rooms/reservations/:id", "any", async ({ env, user, request, params }) => {
    const a = await access(env, user);
    const out = await saveReservation(env, a, await readJson(request, 20_000), +params.id);
    await writeAudit(env.DB, { actor: user, action: "room_booking_edit", detail: `#${params.id} ${out.reservation.guest_name} (${out.reservation.status})` });
    return json(out);
  });
  route("POST", "/api/rooms/reservations/:id/cancel", "any", async ({ env, user, request, params }) => {
    const a = await access(env, user);
    const b = await readJson(request, 5000);
    const r = await env.DB.prepare("UPDATE room_reservations SET status = 'canceled', cancel_reason = ?, canceled_at = datetime('now'), updated_by_name = ?, updated_at = datetime('now') WHERE id = ? AND status != 'canceled'")
      .bind(String(b.reason || "").trim().slice(0, 300) || null, a.name, +params.id).run();
    if (!r.meta.changes) throw new HttpError(404, "Booking not found or already canceled.");
    await writeAudit(env.DB, { actor: user, action: "room_booking_cancel", detail: `#${params.id}` });
    return json({ ok: true });
  });
  route("GET", "/api/rooms/report", "any", async ({ env, user, url }) => {
    const a = await access(env, user);
    await ensureSampleRooms(env);
    const re = /^\d{4}-\d{2}-\d{2}$/;
    const today = dateInTz(new Date(), tz(env));
    const from = re.test(url.searchParams.get("from") || "") ? url.searchParams.get("from") : addDays(today, -29);
    const to = re.test(url.searchParams.get("to") || "") ? url.searchParams.get("to") : today;
    if (to < from || Date.parse(to) - Date.parse(from) > 400 * 86400000) throw new HttpError(400, "Pick a range up to about a year.");
    return json(await roomsReport(env, a, { from, to }));
  });
  // Owner only: who counts as a room manager, and sample data.
  route("GET", "/api/rooms/managers", "admin", async ({ env }) => {
    const staff = (await env.DB.prepare("SELECT u.id, u.name, u.email, u.role, (SELECT 1 FROM room_managers m WHERE m.user_id = u.id) AS manager FROM users u WHERE u.disabled = 0 OR u.disabled IS NULL ORDER BY u.role = 'admin' DESC, u.name").all()).results;
    return json({ staff: staff.map((s) => ({ ...s, manager: s.role === "admin" || !!s.manager, owner: s.role === "admin" })) });
  });
  route("PUT", "/api/rooms/managers/:id", "admin", async ({ env, user, request, params }) => {
    const b = await readJson(request, 1000);
    const u = await env.DB.prepare("SELECT id, name, role FROM users WHERE id = ?").bind(+params.id).first();
    if (!u) throw new HttpError(404, "Not found.");
    if (u.role === "admin") throw new HttpError(400, "Owners always have access.");
    if (b.manager) await env.DB.prepare("INSERT OR IGNORE INTO room_managers (user_id, granted_by_name) VALUES (?, ?)").bind(u.id, user.name).run();
    else await env.DB.prepare("DELETE FROM room_managers WHERE user_id = ?").bind(u.id).run();
    await writeAudit(env.DB, { actor: user, action: b.manager ? "room_manager_add" : "room_manager_remove", target: u, detail: u.name });
    return json({ ok: true });
  });
  route("POST", "/api/rooms/sample", "admin", async ({ env, request }) => {
    const b = await readJson(request, 1000);
    if (b.action === "remove") { await removeSampleRooms(env.DB); return json({ ok: true }); }
    await env.DB.prepare("DELETE FROM settings WHERE key = 'rooms_sample_loaded'").run();
    if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM rooms").first()).n) throw new HttpError(409, "Sample data loads only when there are no rooms yet.");
    await ensureSampleRooms(env);
    return json({ ok: true });
  });
}
