import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { weekday } from "../src/lib/time.js";
import {
  nthWeekdayOfMonth, monthDayOf, generateDates, describeRule, rruleString,
  validateSeriesRule, firstMatchingDate, inferNthFromDate, HORIZON
} from "../src/events-recurrence.js";

const ORIGIN = "https://app.test";

test("nth weekday: first Friday and last Saturday of December 2026", () => {
  assert.equal(weekday("2026-12-01"), 2); // Tuesday
  assert.equal(nthWeekdayOfMonth(2026, 12, 5, 1), "2026-12-04"); // first Friday
  assert.equal(nthWeekdayOfMonth(2026, 12, 6, -1), "2026-12-26"); // last Saturday
  assert.equal(inferNthFromDate("2026-12-04"), 1);
  assert.equal(inferNthFromDate("2026-12-26"), -1);
});

test("day of month 31 uses the last day in shorter months", () => {
  assert.equal(monthDayOf(2027, 1, 31), "2027-01-31");
  assert.equal(monthDayOf(2027, 2, 31), "2027-02-28");
  assert.equal(monthDayOf(2028, 2, 31), "2028-02-29");
});

test("weekly dates honor until and the weekday", () => {
  const rule = { freq: "weekly", weekday: 2, interval: 1, dtstart_date: "2026-12-01", until_local: "2026-12-22" };
  assert.deepEqual(generateDates(rule, { limit: 20 }), ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"]);
  assert.match(describeRule(rule), /Every Tuesday.*until Dec 22, 2026/);
  assert.equal(rruleString(rule), "FREQ=WEEKLY;BYDAY=TU;UNTIL=20261222T235959Z");
});

test("monthly first Friday and last Saturday generate the right dates", () => {
  const firstFri = { freq: "monthly", monthly_kind: "nth", weekday: 5, nth: 1, interval: 1, dtstart_date: "2026-12-04", until_local: "2027-03-10" };
  assert.deepEqual(generateDates(firstFri, { limit: 10 }), ["2026-12-04", "2027-01-01", "2027-02-05", "2027-03-05"]);
  assert.match(describeRule(firstFri), /The first Friday of each month/);
  assert.equal(rruleString(firstFri), "FREQ=MONTHLY;BYDAY=1FR;UNTIL=20270310T235959Z");
  const lastSat = { freq: "monthly", monthly_kind: "nth", weekday: 6, nth: -1, interval: 1, dtstart_date: "2026-12-26", until_local: "2027-02-28" };
  assert.deepEqual(generateDates(lastSat, { limit: 10 }), ["2026-12-26", "2027-01-30", "2027-02-27"]);
  assert.equal(rruleString(lastSat), "FREQ=MONTHLY;BYDAY=-1SA;UNTIL=20270228T235959Z");
});

test("monthly day of month, including the 31st in short months; no ICS RRULE for day 31", () => {
  const rule = { freq: "monthly", monthly_kind: "dom", month_day: 31, interval: 1, dtstart_date: "2027-01-31", until_local: "2027-03-31" };
  assert.deepEqual(generateDates(rule, { limit: 10 }), ["2027-01-31", "2027-02-28", "2027-03-31"]);
  assert.equal(rruleString(rule), null);
  const mid = { freq: "monthly", monthly_kind: "dom", month_day: 15, interval: 1, dtstart_date: "2027-01-15", until_local: "2027-03-15" };
  assert.equal(rruleString(mid), "FREQ=MONTHLY;BYMONTHDAY=15;UNTIL=20270315T235959Z");
});

test("validateSeriesRule moves the first night to the next match and rejects a backward end date", () => {
  const { first, dates, label } = validateSeriesRule({ freq: "weekly", weekday: 2 }, "2026-12-03T19:00"); // Thursday → next Tuesday Dec 8
  assert.equal(first, "2026-12-08");
  assert.equal(dates[0], "2026-12-08");
  assert.match(label, /Every Tuesday/);
  assert.throws(() => validateSeriesRule({ freq: "weekly", until_local: "2026-11-01" }, "2026-12-01T19:00"), /end before the first night/);
  assert.equal(firstMatchingDate({ freq: "monthly", monthly_kind: "nth", weekday: 5, nth: 1, dtstart_date: "2026-12-01" }, "2026-12-01"), "2026-12-04");
  assert.ok(HORIZON.max >= 18);
});

async function setup({ mode = "sample" } = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, SQUARE_WEBHOOK_SIGNATURE_KEY: "k", EVENT_TICKETS: mode };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin") };
  const tok = { admin: await createSession(db, ids.admin) };
  let ipN = 0;
  const call = async (who, method, path, payload, headers = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, {
      method, headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": headers.ip || `10.0.0.${(ipN++ % 200) + 1}`, ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...headers },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    }), env);
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body, headers: res.headers };
  };
  return { db, env, ids, call };
}

const buyer = { name: "Pat Buyer", email: "pat@example.com", phone: "(248) 555-0100" };
const triviaBody = (over = {}) => ({
  title: "Trivia Night", description: "Teams of six.", starts_local: "2026-12-01T19:00", doors_local: "2026-12-01T18:30", ends_local: "2026-12-01T21:30",
  capacity: 72, status: "published", is_free: true, ticket_types: [],
  recurrence: { freq: "weekly", until_local: "2026-12-22", no_end: false },
  ...over
});
const comedyBody = (over = {}) => ({
  title: "Comedy Night", description: "A monthly night of stand-up.", starts_local: "2026-12-04T20:00", doors_local: "2026-12-04T19:30", ends_local: "2026-12-04T22:00",
  capacity: 80, status: "published", is_free: false,
  ticket_types: [{ name: "GA", price: "20", qty: 80, max_per_order: 20 }],
  recurrence: { freq: "monthly", monthly_kind: "nth", nth: 1, weekday: 5, until_local: "2027-03-10", no_end: false },
  ...over
});

test("weekly free series: four nights, skip one, public list and calendar RRULE + EXDATE", async () => {
  const t = await setup({ mode: "0" });
  const created = await t.call("admin", "POST", "/api/events/admin/events", triviaBody());
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.ok(created.body.series);
  assert.equal(created.body.series.freq, "weekly");
  assert.equal(created.body.series.upcoming_count, 4);
  const nights = created.body.series.nights;
  assert.deepEqual(nights.map((n) => n.occurrence_date), ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"]);
  const skipId = nights.find((n) => n.occurrence_date === "2026-12-08").id;
  const skipped = await t.call("admin", "POST", `/api/events/admin/events/${skipId}/skip`, {});
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body));
  assert.equal(skipped.body.series_edit, "skipped");
  const list = await t.call(null, "GET", "/api/public/events");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.events.map((e) => e.starts_local.slice(0, 10)), ["2026-12-01", "2026-12-15", "2026-12-22"]);
  assert.match(list.body.events[0].repeats, /Every Tuesday/);
  assert.match(list.body.events[0].calendar.google, /recur=RRULE/);
  assert.match(decodeURIComponent(list.body.events[0].calendar.google), /FREQ=WEEKLY;BYDAY=TU/);
  const ics = await t.call(null, "GET", `/api/public/events/${created.body.slug}/calendar.ics`);
  assert.equal(ics.status, 200);
  assert.match(String(ics.body), /RRULE:FREQ=WEEKLY;BYDAY=TU/);
  assert.match(String(ics.body), /EXDATE:/);
  const skipSlug = (await t.db.prepare("SELECT slug FROM events WHERE id = ?").bind(skipId).first()).slug;
  assert.equal((await t.call(null, "GET", `/api/public/events/${skipSlug}`)).status, 404);
  await t.call("admin", "POST", `/api/events/admin/events/${skipId}/unskip`, {});
  const list2 = await t.call(null, "GET", "/api/public/events");
  assert.deepEqual(list2.body.events.map((e) => e.starts_local.slice(0, 10)), ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"]);
});

test("edit this night only vs the whole series", async () => {
  const t = await setup({ mode: "0" });
  const created = await t.call("admin", "POST", "/api/events/admin/events", triviaBody());
  const mid = created.body.series.nights.find((n) => n.occurrence_date === "2026-12-15");
  const only = await t.call("admin", "PUT", `/api/events/admin/events/${mid.id}`, {
    ...triviaBody({ title: "Holiday Trivia", starts_local: "2026-12-15T19:00", doors_local: "2026-12-15T18:30", ends_local: "2026-12-15T21:30" }),
    scope: "this"
  });
  assert.equal(only.status, 200, JSON.stringify(only.body));
  assert.equal(only.body.series_edit, "this_only");
  assert.equal(only.body.title, "Holiday Trivia");
  const seriesEdit = await t.call("admin", "PUT", `/api/events/admin/events/${created.body.id}`, {
    ...triviaBody({ title: "Tuesday Trivia" }),
    scope: "series"
  });
  assert.equal(seriesEdit.status, 200, JSON.stringify(seriesEdit.body));
  const rows = (await t.db.prepare("SELECT occurrence_date, title, series_edit FROM events WHERE series_id = ? ORDER BY occurrence_date").bind(created.body.series_id).all()).results;
  assert.equal(rows.find((r) => r.occurrence_date === "2026-12-15").title, "Holiday Trivia");
  assert.equal(rows.find((r) => r.occurrence_date === "2026-12-15").series_edit, "this_only");
  assert.equal(rows.find((r) => r.occurrence_date === "2026-12-01").title, "Tuesday Trivia");
  assert.equal(rows.find((r) => r.occurrence_date === "2026-12-22").title, "Tuesday Trivia");
});

test("monthly paid comedy night: each occurrence has its own tickets; hidden publicly while sales are off", async () => {
  const t = await setup({ mode: "0" });
  const created = await t.call("admin", "POST", "/api/events/admin/events", comedyBody());
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.is_free, false);
  assert.equal(created.body.series.freq, "monthly");
  assert.match(created.body.series.label, /first Friday/);
  const dates = created.body.series.nights.map((n) => n.occurrence_date);
  assert.deepEqual(dates, ["2026-12-04", "2027-01-01", "2027-02-05", "2027-03-05"]);
  // each night got its own 80 GA tickets
  const types = (await t.db.prepare("SELECT event_id, qty FROM event_ticket_types ORDER BY event_id").all()).results;
  assert.equal(types.length, 4);
  assert.ok(types.every((x) => x.qty === 80));
  const ids = [...new Set(types.map((x) => x.event_id))];
  assert.equal(ids.length, 4);
  const publicList = await t.call(null, "GET", "/api/public/events");
  assert.equal(publicList.body.events.length, 0);
  assert.equal((await t.call(null, "GET", `/api/public/events/${created.body.slug}`)).status, 404);
  assert.equal((await t.call(null, "GET", `/api/public/events/${created.body.slug}/calendar.ics`)).status, 404);
  const admin = await t.call("admin", "GET", "/api/events/admin/events");
  assert.ok(admin.body.events.some((e) => e.title === "Comedy Night" && e.series));
});

test("paid series: selling out one night leaves the next night's tickets", async () => {
  const t = await setup({ mode: "sample" });
  const created = await t.call("admin", "POST", "/api/events/admin/events", comedyBody());
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const first = created.body;
  const second = first.series.nights.find((n) => n.occurrence_date === "2027-01-01");
  const secondFull = (await t.call("admin", "GET", `/api/events/admin/events/${second.id}`)).body;
  const co = await t.call(null, "POST", `/api/public/events/${first.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: first.ticket_types[0].id, qty: 20 }] });
  assert.equal(co.status, 201, JSON.stringify(co.body));
  await t.call(null, "POST", `/api/public/orders/${co.body.order}/sample-pay`, { action: "pay" });
  const firstAfter = (await t.call("admin", "GET", `/api/events/admin/events/${first.id}`)).body;
  const secondAfter = (await t.call("admin", "GET", `/api/events/admin/events/${second.id}`)).body;
  assert.equal(firstAfter.tickets_sold, 20);
  assert.equal(firstAfter.ticket_types[0].left, 60);
  assert.equal(secondAfter.tickets_sold, 0);
  assert.equal(secondAfter.ticket_types[0].left, 80);
  assert.equal(secondAfter.ticket_types[0].id, secondFull.ticket_types[0].id);
  assert.notEqual(firstAfter.ticket_types[0].id, secondAfter.ticket_types[0].id);
  // skip is blocked once tickets are sold
  const skip = await t.call("admin", "POST", `/api/events/admin/events/${first.id}/skip`, {});
  assert.equal(skip.status, 409);
  assert.match(JSON.stringify(skip.body), /already has tickets/i);
});

test("recurrence preview and turning a standalone night into a weekly series", async () => {
  const t = await setup({ mode: "0" });
  const preview = await t.call("admin", "POST", "/api/events/admin/recurrence/preview", {
    starts_local: "2026-12-04T20:00", recurrence: { freq: "monthly", monthly_kind: "nth", nth: 1, weekday: 5, no_end: true }
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.first, "2026-12-04");
  assert.equal(preview.body.dates[0], "2026-12-04");
  assert.ok(preview.body.count >= 4);
  const one = await t.call("admin", "POST", "/api/events/admin/events", {
    title: "Open Mic", description: "", starts_local: "2026-12-02T19:00", ends_local: "2026-12-02T21:00",
    status: "published", is_free: true, ticket_types: []
  });
  assert.equal(one.status, 201);
  const wrapped = await t.call("admin", "PUT", `/api/events/admin/events/${one.body.id}`, {
    title: "Open Mic", description: "", starts_local: "2026-12-02T19:00", ends_local: "2026-12-02T21:00",
    status: "published", is_free: true, ticket_types: [],
    recurrence: { freq: "weekly", until_local: "2026-12-16" }
  });
  assert.equal(wrapped.status, 200, JSON.stringify(wrapped.body));
  assert.ok(wrapped.body.series_id);
  assert.deepEqual(wrapped.body.series.nights.map((n) => n.occurrence_date), ["2026-12-02", "2026-12-09", "2026-12-16"]);
});

test("sell one at a time is off by default; later nights stay on sale", async () => {
  const t = await setup({ mode: "sample" });
  const created = await t.call("admin", "POST", "/api/events/admin/events", comedyBody());
  assert.equal(created.body.series.sell_one_at_a_time, false);
  const list = await t.call(null, "GET", "/api/public/events");
  const nights = list.body.events.filter((e) => e.title === "Comedy Night");
  assert.equal(nights.length, 4);
  assert.ok(nights.every((e) => e.state === "on_sale"));
  assert.ok(nights.every((e) => !e.tickets_open_after_label));
});

test("sell one at a time: only the current show is for sale; later nights open after it ends", async () => {
  const t = await setup({ mode: "sample" });
  const created = await t.call("admin", "POST", "/api/events/admin/events", comedyBody({ sell_one_at_a_time: true }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.series.sell_one_at_a_time, true);
  const nights = created.body.series.nights;
  const first = (await t.call("admin", "GET", `/api/events/admin/events/${nights[0].id}`)).body;
  const second = (await t.call("admin", "GET", `/api/events/admin/events/${nights[1].id}`)).body;
  const third = (await t.call("admin", "GET", `/api/events/admin/events/${nights[2].id}`)).body;
  assert.equal(first.state, "on_sale");
  assert.equal(first.sell_one_gated, false);
  assert.equal(second.state, "not_yet");
  assert.equal(second.sell_one_gated, true);
  assert.match(second.tickets_open_after_label, /Dec 4/);
  assert.equal(third.state, "not_yet");
  assert.match(third.tickets_open_after_label, /Jan 1/);

  const pub = await t.call(null, "GET", "/api/public/events");
  const cards = pub.body.events.filter((e) => e.title === "Comedy Night");
  assert.equal(cards[0].state, "on_sale");
  assert.equal(cards[1].state, "not_yet");
  assert.match(cards[1].tickets_open_after_label, /Dec 4/);
  assert.ok(!JSON.stringify(pub.body).toLowerCase().includes("coming soon"));

  const page = await t.call(null, "GET", `/api/public/events/${second.slug}`);
  assert.equal(page.body.event.state, "not_yet");
  assert.match(page.body.event.tickets_open_after_label, /Dec 4/);

  const blocked = await t.call(null, "POST", `/api/public/events/${second.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: second.ticket_types[0].id, qty: 1 }] });
  assert.equal(blocked.status, 409);
  assert.match(JSON.stringify(blocked.body), /open after the .*Dec 4.*show ends/i);
  assert.ok(!JSON.stringify(blocked.body).toLowerCase().includes("coming soon"));

  const ok = await t.call(null, "POST", `/api/public/events/${first.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: first.ticket_types[0].id, qty: 1 }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));

  // After the Dec 4 show has ended, January goes on sale and February still waits.
  await t.db.prepare("UPDATE events SET starts_at = '2026-11-01T00:00:00.000Z', ends_at = '2026-11-01T03:00:00.000Z' WHERE id = ?").bind(first.id).run();
  const secondAfter = (await t.call("admin", "GET", `/api/events/admin/events/${second.id}`)).body;
  const thirdAfter = (await t.call("admin", "GET", `/api/events/admin/events/${third.id}`)).body;
  assert.equal(secondAfter.state, "on_sale");
  assert.equal(secondAfter.sell_one_gated, false);
  assert.equal(thirdAfter.state, "not_yet");
  assert.match(thirdAfter.tickets_open_after_label, /Jan 1/);
  const laterOk = await t.call(null, "POST", `/api/public/events/${second.slug}/checkout`, { ...buyer, email: "jan@example.com", items: [{ ticket_type_id: second.ticket_types[0].id, qty: 1 }] });
  assert.equal(laterOk.status, 201, JSON.stringify(laterOk.body));
  const stillBlocked = await t.call(null, "POST", `/api/public/events/${third.slug}/checkout`, { ...buyer, email: "feb@example.com", items: [{ ticket_type_id: third.ticket_types[0].id, qty: 1 }] });
  assert.equal(stillBlocked.status, 409);
});

test("sell one at a time: paid nights stay hidden while ticket sales are off", async () => {
  const t = await setup({ mode: "0" });
  const created = await t.call("admin", "POST", "/api/events/admin/events", comedyBody({ sell_one_at_a_time: true }));
  assert.equal(created.status, 201);
  const list = await t.call(null, "GET", "/api/public/events");
  assert.equal(list.body.events.length, 0);
  assert.equal((await t.call(null, "GET", `/api/public/events/${created.body.slug}`)).status, 404);
  assert.ok(!JSON.stringify(list.body).toLowerCase().includes("coming soon"));
});
