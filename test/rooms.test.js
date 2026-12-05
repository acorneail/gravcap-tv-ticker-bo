import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { overlaps, quoteFor, openHoursPerDay, localFromUtc } from "../src/rooms.js";

const ORIGIN = "https://app.test";
async function setup({ sample = false } = {}) {
  const db = makeDb();
  if (!sample) await db.prepare("INSERT INTO settings (key, value) VALUES ('rooms_sample_loaded', 'removed')").run();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { owner: await mk("o@x.com", "Aaron", "admin"), mgr: await mk("m@x.com", "Maya Manager", "employee"), emp: await mk("e@x.com", "Eli", "employee") };
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", cookie: `gc_session=${tok[who]}` }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { db, env, ids, call };
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const ROOM = { name: "Karaoke 20", capacity: 20, buffer_min: 30, price_mode: "hourly", hourly: "60", deposit: "50", open_time: "16:00", close_time: "24:00" };
const BOOK = (room_id, over = {}) => ({ room_id, guest_name: "Jamie Guest", guest_phone: "2485550111", party_size: 12, starts_local: `${day(3)}T19:00`, ends_local: `${day(3)}T21:00`, status: "confirmed", karafun: true, ...over });

test("helpers: overlap with buffer, hourly and package quotes, open hours, local time", () => {
  const a = { starts_at: "2027-01-01T19:00:00Z", ends_at: "2027-01-01T21:00:00Z" };
  assert.equal(overlaps(a, { starts_at: "2027-01-01T21:00:00Z", ends_at: "2027-01-01T22:00:00Z" }, 0), false);
  assert.equal(overlaps(a, { starts_at: "2027-01-01T21:20:00Z", ends_at: "2027-01-01T22:00:00Z" }, 30), true);
  assert.equal(overlaps(a, { starts_at: "2027-01-01T21:30:00Z", ends_at: "2027-01-01T22:00:00Z" }, 30), false);
  assert.equal(quoteFor({ price_mode: "hourly", hourly_cents: 6000 }, 2.5), 15000);
  assert.equal(quoteFor({ price_mode: "package", package_cents: 30000, package_hours: 3, hourly_cents: 7500 }, 4), 37500);
  assert.equal(quoteFor({ price_mode: "package", package_cents: 30000, package_hours: 3, hourly_cents: 7500 }, 2), 30000);
  assert.equal(openHoursPerDay({ open_time: "16:00", close_time: "24:00" }), 8);
  assert.equal(localFromUtc("2027-01-16T00:00:00.000Z", "America/Detroit"), "2027-01-15T19:00");
});

test("access: owners always, managers only when the owner adds them, other staff never", async () => {
  const t = await setup();
  assert.equal((await t.call("mgr", "GET", "/api/rooms")).status, 403);
  assert.equal((await t.call("mgr", "PUT", `/api/rooms/managers/${t.ids.mgr}`, { manager: true })).status, 403);
  assert.equal((await t.call("owner", "PUT", `/api/rooms/managers/${t.ids.mgr}`, { manager: true })).status, 200);
  assert.equal((await t.call("mgr", "GET", "/api/rooms")).status, 200);
  assert.equal((await t.call("emp", "GET", "/api/rooms")).status, 403);
  const staff = (await t.call("owner", "GET", "/api/rooms/managers")).body.staff;
  assert.equal(staff.find((s) => s.id === t.ids.mgr).manager, true);
});

test("managers see and change no money: prices, quotes, deposits, revenue are stripped and ignored", async () => {
  const t = await setup();
  await t.call("owner", "PUT", `/api/rooms/managers/${t.ids.mgr}`, { manager: true });
  const room = (await t.call("owner", "POST", "/api/rooms", ROOM)).body.room;
  assert.equal(room.hourly_cents, 6000);
  const mRooms = (await t.call("mgr", "GET", "/api/rooms")).body.rooms;
  assert.equal("hourly_cents" in mRooms[0], false);
  assert.equal("deposit_cents" in mRooms[0], false);
  // manager edits capacity; their price change is ignored
  const ed = await t.call("mgr", "PUT", `/api/rooms/${room.id}`, { capacity: 22, hourly: "1", deposit: "0" });
  assert.equal(ed.status, 200);
  const r2 = (await t.db.prepare("SELECT * FROM rooms WHERE id = ?").bind(room.id).first());
  assert.equal(r2.capacity, 22);
  assert.equal(r2.hourly_cents, 6000);
  assert.equal(r2.deposit_cents, 5000);
  const mb = await t.call("mgr", "POST", "/api/rooms/reservations", BOOK(room.id, { quote: "1", deposit: "0" }));
  assert.equal(mb.status, 201, JSON.stringify(mb.body));
  for (const k of ["quote_cents", "deposit_cents", "deposit_paid", "deposit_note"]) assert.equal(k in mb.body.reservation, false, k);
  const row = await t.db.prepare("SELECT * FROM room_reservations").first();
  assert.equal(row.quote_cents, 12000);
  assert.equal(row.deposit_cents, 5000);
  assert.equal(row.deposit_paid, 1); // confirmed = deposit in
  assert.equal(row.karafun, 1);
  assert.equal(row.karafun_status, "not_sent");
  const rep = (await t.call("mgr", "GET", `/api/rooms/report?from=${day(0)}&to=${day(10)}`)).body;
  assert.equal(rep.money, false);
  assert.equal("revenue_cents" in rep.totals, false);
  assert.equal("revenue_cents" in rep.rooms[0], false);
  const own = (await t.call("owner", "GET", `/api/rooms/report?from=${day(0)}&to=${day(10)}`)).body;
  assert.equal(own.totals.revenue_cents, 12000);
  assert.equal(own.totals.deposits_cents, 5000);
});

test("no double booking: overlap and buffer refused; inquiries don't block but are flagged; canceling frees the slot", async () => {
  const t = await setup();
  const room = (await t.call("owner", "POST", "/api/rooms", ROOM)).body.room;
  const other = (await t.call("owner", "POST", "/api/rooms", { ...ROOM, name: "Party 30", capacity: 30 })).body.room;
  const a = await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id));
  assert.equal(a.status, 201);
  const clash = await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { starts_local: `${day(3)}T20:00`, ends_local: `${day(3)}T22:00`, status: "held" }));
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /already booked/);
  const buffer = await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { starts_local: `${day(3)}T21:15`, ends_local: `${day(3)}T23:00` }));
  assert.equal(buffer.status, 409);
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { starts_local: `${day(3)}T21:30`, ends_local: `${day(3)}T23:00` }))).status, 201);
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", BOOK(other.id))).status, 201); // other room is fine
  const inq = await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { status: "inquiry" }));
  assert.equal(inq.status, 201);
  // confirming the inquiry into a taken slot is refused
  assert.equal((await t.call("owner", "PUT", `/api/rooms/reservations/${inq.body.reservation.id}`, { status: "confirmed" })).status, 409);
  assert.equal((await t.call("owner", "POST", `/api/rooms/reservations/${a.body.reservation.id}/cancel`, { reason: "Moved" })).status, 200);
  const ok = await t.call("owner", "PUT", `/api/rooms/reservations/${inq.body.reservation.id}`, { status: "confirmed" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // moving a booking onto another booking is refused too
  const late = (await t.db.prepare("SELECT id FROM room_reservations WHERE starts_local LIKE '%T21:30'").first()).id;
  assert.equal((await t.call("owner", "PUT", `/api/rooms/reservations/${late}`, { starts_local: `${day(3)}T20:00` })).status, 409);
  const flagged = await t.call("owner", "POST", "/api/rooms/reservations", BOOK(other.id, { status: "inquiry", starts_local: `${day(5)}T19:00`, ends_local: `${day(5)}T20:00` }));
  const conf = await t.call("owner", "POST", "/api/rooms/reservations", BOOK(other.id, { starts_local: `${day(5)}T19:30`, ends_local: `${day(5)}T21:00` }));
  assert.equal(conf.status, 201);
  assert.equal(conf.body.inquiry_overlaps[0].id, flagged.body.reservation.id);
});

test("validation: party over capacity, end before start, statuses", async () => {
  const t = await setup();
  const room = (await t.call("owner", "POST", "/api/rooms", ROOM)).body.room;
  assert.match((await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { party_size: 25 }))).body.error, /over Karaoke 20's capacity of 20/);
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { ends_local: `${day(3)}T18:00` }))).status, 400);
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { status: "bogus" }))).status, 400);
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id, { status: "canceled" }))).status, 400);
  const b = (await t.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id))).body.reservation;
  assert.equal((await t.call("owner", "PUT", `/api/rooms/${room.id}`, { capacity: 10 })).status, 400); // upcoming party of 12
  assert.equal((await t.call("owner", "PUT", `/api/rooms/reservations/${b.id}`, { status: "no_show" })).status, 200);
});

test("report: utilization, party sizes, no-shows; sample data loads with both rooms and clearly sample bookings", async () => {
  const t = await setup({ sample: true });
  const rooms = (await t.call("owner", "GET", "/api/rooms")).body.rooms;
  assert.deepEqual(rooms.map((r) => [r.name, r.capacity, r.sample]), [["Karaoke Room (20)", 20, true], ["Party Room (30)", 30, true], ["Trivia team tables", 6, true]]);
  const n = (await t.db.prepare("SELECT COUNT(*) AS n FROM room_reservations WHERE is_sample = 1").first()).n;
  assert.ok(n >= 15);
  const rep = (await t.call("owner", "GET", `/api/rooms/report?from=${day(-25)}&to=${day(20)}`)).body;
  assert.equal(rep.totals.no_shows, 2);
  assert.ok(rep.rooms[0].utilization_pct > 0 && rep.rooms[0].utilization_pct < 100);
  assert.equal(rep.party_sizes.reduce((s, b) => s + b.n, 0) > 0, true);
  assert.ok(rep.upcoming.length >= 5);
  assert.ok(rep.upcoming.every((r) => ["inquiry", "held", "confirmed"].includes(r.status)));
  // exact utilization on controlled data
  const t2 = await setup();
  const room = (await t2.call("owner", "POST", "/api/rooms", ROOM)).body.room; // 8 open hours a day
  await t2.call("owner", "POST", "/api/rooms/reservations", BOOK(room.id));     // 2 hours
  const r2 = (await t2.call("owner", "GET", `/api/rooms/report?from=${day(3)}&to=${day(3)}`)).body;
  assert.equal(r2.rooms[0].hours_booked, 2);
  assert.equal(r2.rooms[0].utilization_pct, 25);
  assert.equal(r2.rooms[0].avg_party, 12);
  assert.equal(r2.rooms[0].fill_pct, 60);
  await t.call("owner", "POST", "/api/rooms/sample", { action: "remove" });
  assert.equal((await t.db.prepare("SELECT COUNT(*) AS n FROM rooms").first()).n, 0);
  assert.equal((await t.call("owner", "GET", "/api/rooms")).body.rooms.length, 0); // not re-seeded
});

test("trivia team tables: free, team name required, team size limit, per-night cap, linked to a trivia night, managers book but owners set limits", async () => {
  const t = await setup();
  await t.call("owner", "PUT", `/api/rooms/managers/${t.ids.mgr}`, { manager: true });
  assert.equal((await t.call("mgr", "POST", "/api/rooms", { name: "Trivia", kind: "trivia", capacity: 6, max_per_night: 2, open_time: "19:00", close_time: "21:30" })).status, 403);
  const room = (await t.call("owner", "POST", "/api/rooms", { name: "Trivia tables", kind: "trivia", capacity: 6, max_per_night: 2, hourly: "60", deposit: "50", open_time: "19:00", close_time: "21:30" })).body.room;
  assert.equal(room.kind, "trivia");
  assert.equal(room.max_per_night, 2);
  assert.equal(room.deposit_cents, 0);
  assert.equal(room.hourly_cents, 0);
  const T = (over = {}) => ({ room_id: room.id, team_name: "Quizzly Bears", guest_name: "Dana W", guest_phone: "2485550100", party_size: 5, night: day(4), status: "confirmed", ...over });
  assert.match((await t.call("owner", "POST", "/api/rooms/reservations", T({ team_name: "" }))).body.error, /Team name/);
  assert.match((await t.call("owner", "POST", "/api/rooms/reservations", T({ party_size: 7 }))).body.error, /up to 6 players/);
  const a = await t.call("mgr", "POST", "/api/rooms/reservations", T());
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.reservation.team_name, "Quizzly Bears");
  assert.equal(a.body.reservation.starts_local, `${day(4)}T19:00`);
  assert.equal(a.body.reservation.ends_local, `${day(4)}T21:30`);
  assert.equal(a.body.reservation.quote_cents, undefined); // managers never see money
  assert.deepEqual(a.body.night, { date: day(4), taken: 1, cap: 2, left: 1 });
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", T({ team_name: "Les Quizerables" }))).status, 201); // same time, no overlap check
  const full = await t.call("owner", "POST", "/api/rooms/reservations", T({ team_name: "Third Team" }));
  assert.equal(full.status, 409);
  assert.match(full.body.error, /full: 2 of 2 team tables/);
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", T({ team_name: "Waitlist Team", status: "inquiry" }))).status, 201); // waitlist ok
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", T({ team_name: "Other night", night: day(11) }))).status, 201);
  const own = (await t.call("owner", "GET", `/api/rooms/reservations?from=${day(0)}&to=${day(14)}`)).body.reservations;
  assert.ok(own.every((r) => r.quote_cents === 0 && r.deposit_cents === 0 && !r.karafun));
  // owners set limits; managers can't change them
  assert.equal((await t.call("mgr", "PUT", `/api/rooms/${room.id}`, { max_per_night: 20 })).status, 403);
  assert.equal((await t.call("owner", "PUT", `/api/rooms/${room.id}`, { max_per_night: 3 })).status, 200);
  assert.equal((await t.call("owner", "POST", "/api/rooms/reservations", T({ team_name: "Third Team" }))).status, 201);
  // linked to a trivia night set up under Events
  const ev = (await t.db.prepare("INSERT INTO events (slug, title, starts_local, starts_at, ends_local, ends_at, status, is_free) VALUES ('trivia-x', 'Trivia Night', ?, ?, ?, ?, 'published', 1)")
    .bind(`${day(18)}T19:30`, `${day(18)}T23:30:00.000Z`, `${day(18)}T22:00`, `${day(19)}T02:00:00.000Z`).run()).meta.last_row_id;
  const nights = (await t.call("mgr", "GET", "/api/rooms/trivia-nights")).body.nights;
  assert.ok(nights.some((n) => n.id === ev));
  const linked = (await t.call("owner", "POST", "/api/rooms/reservations", T({ event_id: ev, night: "" }))).body.reservation;
  assert.equal(linked.event_id, ev);
  assert.equal(linked.starts_local, `${day(18)}T19:30`);
  // report: trivia line, not mixed into room totals
  const rep = (await t.call("owner", "GET", `/api/rooms/report?from=${day(0)}&to=${day(20)}`)).body;
  assert.equal(rep.totals.bookings, 0);
  assert.equal(rep.trivia.teams, 5);
  assert.equal(rep.trivia.nights, 3);
  const row = rep.rooms.find((r) => r.kind === "trivia");
  assert.equal(row.utilization_pct, Math.round((5 / (3 * 3)) * 1000) / 10);
  assert.equal(row.revenue_cents, 0);
  const mrep = (await t.call("mgr", "GET", `/api/rooms/report?from=${day(0)}&to=${day(20)}`)).body;
  assert.equal(mrep.rooms.find((r) => r.kind === "trivia").revenue_cents, undefined);
  assert.equal(mrep.trivia.teams, 5);
});
