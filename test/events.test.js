import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { squareSignature } from "../src/integrations/square-orders.js";
import { squareAuthorizeUrl } from "../src/integrations/square.js";
import { computeTotals, normalizeCode, newTicketCode, validateEventInput, availability, salesState, eventsMode } from "../src/events-core.js";
import { sweepEventOrders } from "../src/events.js";

const ORIGIN = "https://app.test";
const KEY = "test-signature-key";

/** A tiny fake Square: payment links make orders; tests flip an order to paid with sq.pay(orderId). */
function fakeSquare() {
  const orders = new Map(), payments = new Map(), calls = [];
  let n = 0;
  const fn = async (m, p, b) => {
    calls.push([m, p, b]);
    if (m === "GET" && p === "/v2/locations") return { locations: [{ id: "L1", status: "ACTIVE" }] };
    if (m === "POST" && p === "/v2/customers/search") return { customers: b.query.filter.email_address?.exact === "regular@x.com" ? [{ id: "C-REG" }] : [] };
    if (m === "POST" && p === "/v2/customers") return { customer: { id: `C-${++n}` } };
    if (m === "POST" && p === "/v2/online-checkout/payment-links") {
      const id = `O-${++n}`;
      const sub = b.order.line_items.reduce((s, l) => s + l.base_price_money.amount * Number(l.quantity), 0);
      const fee = (b.order.service_charges || []).reduce((s, c) => s + c.amount_money.amount, 0);
      const tax = (b.order.taxes || []).length ? Math.round(sub * 0.06) : 0;
      orders.set(id, { id, state: "OPEN", total_money: { amount: sub + fee + tax }, total_tax_money: { amount: tax }, total_service_charge_money: { amount: fee }, customer_id: b.order.customer_id, tenders: [] });
      return { payment_link: { id: `PL-${n}`, url: `https://square.link/u/${id}`, order_id: id } };
    }
    let mm = /^\/v2\/orders\/(.+)$/.exec(p);
    if (m === "GET" && mm) return { order: orders.get(decodeURIComponent(mm[1])) };
    mm = /^\/v2\/payments\/(.+)$/.exec(p);
    if (m === "GET" && mm) return { payment: payments.get(decodeURIComponent(mm[1])) };
    if (m === "POST" && p === "/v2/refunds") return { refund: { id: `R-${++n}`, status: "PENDING" } };
    if (m === "POST" && p === "/v2/loyalty/accounts/search") return { loyalty_accounts: b.query.customer_ids[0] === "C-REG" ? [{ id: "LA-1" }] : [] };
    if (m === "POST" && /\/accumulate$/.test(p)) return { events: [{ accumulate_points: { points: 3 } }] };
    if (m === "DELETE") return {};
    throw new Error(`unexpected Square call ${m} ${p}`);
  };
  fn.calls = calls;
  fn.orders = orders;
  fn.pay = (orderId) => {
    const o = orders.get(orderId);
    const pid = `P-${orderId}`;
    payments.set(pid, { id: pid, status: "COMPLETED", order_id: orderId, amount_money: { amount: o.total_money.amount } });
    o.tenders = [{ id: pid, payment_id: pid }];
  };
  return fn;
}

async function setup({ mode = "sample", live = false } = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, SQUARE_WEBHOOK_SIGNATURE_KEY: KEY, EVENT_TICKETS: mode };
  let sq = null;
  if (live) { sq = fakeSquare(); env.SQUARE_CALL = sq; }
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), emp: await mk("e@x.com", "Erin Door", "employee") };
  const tok = { admin: await createSession(db, ids.admin), emp: await createSession(db, ids.emp) };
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
  const webhook = async (type, data, sig = null) => {
    const evt = JSON.stringify({ type, data });
    const url = `${ORIGIN}/api/square/webhook`;
    const r = await worker.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-square-hmacsha256-signature": sig || await squareSignature(url, evt, KEY) }, body: evt }), env);
    return r.status;
  };
  return { db, env, ids, call, webhook, sq };
}

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const EVENT = (over = {}) => ({
  title: "Test Night", description: "A test", starts_local: `${day(5)}T19:00`, doors_local: `${day(5)}T18:30`, ends_local: `${day(5)}T22:00`,
  capacity: 10, status: "published", ticket_types: [{ name: "GA", price: "10", qty: 8 }, { name: "VIP", price: "25.50", qty: 2, max_per_order: 2 }], ...over
});
const buyer = { name: "Pat Buyer", email: "pat@example.com", phone: "(248) 555-0100" };

async function makeEvent(t, over) {
  const r = await t.call("admin", "POST", "/api/events/admin/events", EVENT(over));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

// ---------------- pure helpers ----------------
test("computeTotals: per-ticket fee on paid tickets only, percent fee, tax on tickets (and fee when taxable)", () => {
  const lines = [{ price_cents: 1000, qty: 2 }, { price_cents: 0, qty: 1 }];
  assert.deepEqual(computeTotals(lines, {}), { subtotal_cents: 2000, fee_cents: 0, tax_cents: 0, total_cents: 2000, qty: 3 });
  const r = computeTotals(lines, { fee_per_ticket_cents: 150, fee_pct: 3, taxes: [{ percentage: "6" }] });
  assert.equal(r.fee_cents, 2 * 150 + 60);
  assert.equal(r.tax_cents, 120);
  assert.equal(r.total_cents, 2000 + 360 + 120);
  assert.equal(computeTotals(lines, { fee_per_ticket_cents: 100, fee_taxable: true, taxes: [{ percentage: "6" }] }).tax_cents, Math.round(2200 * 0.06));
  assert.equal(computeTotals([{ price_cents: 0, qty: 4 }], { fee_per_ticket_cents: 150 }).total_cents, 0);
});

test("ticket codes: 10 Crockford characters; normalizeCode forgives QR prefix, dashes, case and O/I/L mix-ups", () => {
  const c = newTicketCode();
  assert.match(c, /^[0-9A-HJKMNP-TV-Z]{10}$/);
  assert.equal(normalizeCode(`GRAVCAP-T:${c}`), c);
  assert.equal(normalizeCode("abcde-fghjk"), "ABCDEFGHJK");
  assert.equal(normalizeCode("0O1IL-23456"), "00111" + "23456");
  assert.equal(normalizeCode("short"), null);
  assert.equal(normalizeCode("ABCDEFGHJU"), null); // U isn't used
});

test("validateEventInput: times in business time, doors before start, sales end limits, publish needs tickets", () => {
  const v = validateEventInput(EVENT({ starts_local: "2027-01-15T19:00", doors_local: "", ends_local: "" }));
  assert.equal(v.starts_at, "2027-01-16T00:00:00.000Z"); // 7pm Eastern
  assert.equal(v.types[1].price_cents, 2550);
  assert.throws(() => validateEventInput(EVENT({ doors_local: `${day(5)}T19:30` })), /Doors/);
  assert.throws(() => validateEventInput(EVENT({ ends_local: "", sales_end_local: `${day(5)}T20:00` })), /after the event starts/);
  assert.throws(() => validateEventInput(EVENT({ ticket_types: [] })), /at least one ticket type/);
  assert.equal(validateEventInput(EVENT({ ticket_types: [], status: "draft" })).status, "draft");
  assert.throws(() => validateEventInput(EVENT({ ticket_types: [{ name: "A", price: "1", qty: 1 }, { name: "a", price: "2", qty: 1 }] })), /same name/);
  assert.throws(() => validateEventInput(EVENT({ door_pin: "12" })), /4 to 8 digits/);
});

test("availability and salesState", () => {
  const types = [{ id: 1, qty: 5, active: 1 }, { id: 2, qty: 5, active: 1 }, { id: 3, qty: 5, active: 0 }];
  const a = availability(types, new Map([[1, 4], [2, 1]]), 6);
  assert.deepEqual([...a.values()], [1, 1, 0]);
  const ev = { status: "published", starts_at: "2030-01-01T00:00:00Z", sales_start_at: "2029-12-01T00:00:00Z", sales_end_at: null, ends_at: null };
  assert.equal(salesState(ev, { now: "2029-11-01T00:00:00Z" }), "not_yet");
  assert.equal(salesState(ev, { now: "2029-12-15T00:00:00Z" }), "on_sale");
  assert.equal(salesState(ev, { now: "2029-12-15T00:00:00Z", left: 0 }), "sold_out");
  assert.equal(salesState({ ...ev, status: "canceled" }), "canceled");
  assert.equal(eventsMode({}), "off");
  assert.equal(eventsMode({ EVENT_TICKETS: "1" }), "live");
});

// ---------------- owner only ----------------
test("only owners create, edit, duplicate, cancel, report and export; employees and the public get 401/403", async () => {
  const t = await setup();
  assert.equal((await t.call("emp", "POST", "/api/events/admin/events", EVENT())).status, 403);
  assert.equal((await t.call(null, "POST", "/api/events/admin/events", EVENT())).status, 401);
  const ev = await makeEvent(t);
  for (const [m, p] of [["PUT", `/api/events/admin/events/${ev.id}`], ["POST", `/api/events/admin/events/${ev.id}/duplicate`], ["POST", `/api/events/admin/events/${ev.id}/cancel`],
    ["GET", `/api/events/admin/events/${ev.id}/report`], ["GET", `/api/events/admin/events/${ev.id}/attendees.csv`], ["GET", "/api/events/admin/settings"], ["POST", "/api/events/admin/orders/1/refund"]]) {
    assert.equal((await t.call("emp", m, p, m === "GET" ? undefined : EVENT())).status, 403, `${m} ${p}`);
  }
  const dup = await t.call("admin", "POST", `/api/events/admin/events/${ev.id}/duplicate`, {});
  assert.equal(dup.status, 201);
  assert.equal(dup.body.status, "draft");
  assert.equal(dup.body.starts_local.slice(0, 10), day(12));
  assert.equal(dup.body.ticket_types.length, 2);
  const audit = await t.db.prepare("SELECT action FROM security_audit WHERE action LIKE 'event_%' ORDER BY id").all();
  assert.deepEqual(audit.results.map((r) => r.action), ["event_create", "event_duplicate"]);
});

test("public list: sales off by default (empty, no samples); drafts hidden; sample events only in sample mode", async () => {
  const off = await setup({ mode: "0" });
  const empty = (await off.call(null, "GET", "/api/public/events")).body;
  assert.equal(empty.sales, false);
  assert.deepEqual(empty.events, []);
  assert.ok(!/coming soon|not available yet/i.test(JSON.stringify(empty)));
  const t = await setup();
  await makeEvent(t, { title: "Draft Thing", status: "draft", ticket_types: [] });
  const list = (await t.call(null, "GET", "/api/public/events")).body;
  assert.equal(list.sample, true);
  assert.equal(list.events.length, 4);
  assert.ok(list.events.every((e) => e.title.startsWith("SAMPLE") && e.sample));
  const live = await setup({ mode: "1", live: true });
  await live.call(null, "GET", "/api/public/events");
  await makeEvent(live, { title: "Real Night" });
  const l2 = (await live.call(null, "GET", "/api/public/events")).body;
  assert.deepEqual(l2.events.map((e) => e.title), ["Real Night"]);
});

// ---------------- sample checkout, tickets, check-in, refund ----------------
test("sample mode: checkout -> simulated pay -> tickets with QR; door scan ok, already, refunded", async () => {
  const t = await setup();
  const ev = await makeEvent(t);
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 2 }] });
  assert.equal(co.status, 201, JSON.stringify(co.body));
  assert.match(co.body.next, /^\/tickets\/sample-pay\?o=/);
  const before = await t.call(null, "GET", `/api/public/orders/${co.body.order}`);
  assert.equal(before.body.status, "pending");
  assert.equal(before.body.tickets.length, 0);
  const paid = await t.call(null, "POST", `/api/public/orders/${co.body.order}/sample-pay`, { action: "pay" });
  assert.equal(paid.body.status, "paid");
  assert.equal(paid.body.tickets.length, 2);
  assert.match(paid.body.tickets[0].qr, /^data:image\/svg\+xml;base64,/);
  assert.match(paid.body.tickets[0].code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  assert.equal(paid.body.buyer_email, "pa•@example.com");
  // pay again: no duplicate tickets
  await t.call(null, "POST", `/api/public/orders/${co.body.order}/sample-pay`, { action: "pay" });
  assert.equal((await t.db.prepare("SELECT COUNT(*) AS n FROM event_tickets").first()).n, 2);

  const code = paid.body.tickets[0].code;
  const s1 = await t.call("emp", "POST", `/api/events/checkin/${ev.id}/scan`, { code: `GRAVCAP-T:${code.replace("-", "")}` });
  assert.equal(s1.body.result, "ok");
  assert.equal(s1.body.counts.checked_in, 1);
  const s2 = await t.call("emp", "POST", `/api/events/checkin/${ev.id}/scan`, { code: code.toLowerCase() });
  assert.equal(s2.body.result, "already");
  assert.equal(s2.body.ticket.checked_in_by, "Erin Door");
  const other = await makeEvent(t, { title: "Other Night" });
  assert.equal((await t.call("emp", "POST", `/api/events/checkin/${other.id}/scan`, { code })).body.result, "wrong_event");
  assert.equal((await t.call("emp", "POST", `/api/events/checkin/${ev.id}/scan`, { code: "ZZZZZ-ZZZZZ" })).body.result, "not_found");
  const search = await t.call("emp", "GET", `/api/events/checkin/${ev.id}/search?q=pat`);
  assert.equal(search.body.orders[0].tickets.length, 2);
  assert.equal(search.body.orders[0].buyer_email.includes("pat@"), false);

  const orderId = (await t.db.prepare("SELECT id FROM event_orders").first()).id;
  const rf = await t.call("admin", "POST", `/api/events/admin/orders/${orderId}/refund`, { reason: "Asked" });
  assert.equal(rf.body.ok, true);
  assert.equal((await t.call("emp", "POST", `/api/events/checkin/${ev.id}/scan`, { code: paid.body.tickets[1].code })).body.result, "refunded");
  const view = await t.call(null, "GET", `/api/public/orders/${co.body.order}`);
  assert.equal(view.body.status, "refunded");
  assert.equal(view.body.tickets[0].qr, null);
  assert.equal((await t.call(null, "POST", `/api/events/checkin/${ev.id}/scan`, { code })).status, 401);
});

test("holds stop overselling; an expired hold frees the seats; capacity caps across types", async () => {
  const t = await setup();
  const ev = await makeEvent(t, { capacity: 3 });
  const [ga, vip] = ev.ticket_types;
  const a = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: vip.id, qty: 2 }] });
  assert.equal(a.status, 201);
  const b = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, email: "b@x.com", items: [{ ticket_type_id: vip.id, qty: 1 }] });
  assert.equal(b.status, 409);
  const c = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, email: "c@x.com", items: [{ ticket_type_id: ga.id, qty: 2 }] });
  assert.equal(c.status, 409); // capacity 3, 2 held
  assert.match(c.body.error, /Only 1 GA/);
  await t.db.prepare("UPDATE event_orders SET hold_expires_at = '2000-01-01T00:00:00.000Z'").run();
  await sweepEventOrders(t.env);
  assert.equal((await t.db.prepare("SELECT status FROM event_orders").first()).status, "expired");
  const d = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, email: "d@x.com", items: [{ ticket_type_id: vip.id, qty: 2 }] });
  assert.equal(d.status, 201);
  // owner can't drop the quantity below what's held
  const put = await t.call("admin", "PUT", `/api/events/admin/events/${ev.id}`, EVENT({ capacity: 3, ticket_types: [{ id: ga.id, name: "GA", price: "10", qty: 8 }, { id: vip.id, name: "VIP", price: "25.50", qty: 1 }] }));
  assert.equal(put.status, 400);
});

test("public anti-abuse: honeypot, per-order limits, rate limit per IP", async () => {
  const t = await setup();
  const ev = await makeEvent(t);
  const ga = ev.ticket_types[0].id;
  assert.equal((await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, website: "http://spam", items: [{ ticket_type_id: ga, qty: 1 }] })).status, 400);
  assert.equal((await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[1].id, qty: 3 }] })).status, 400);
  assert.equal((await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, email: "nope", items: [{ ticket_type_id: ga, qty: 1 }] })).status, 400);
  let last;
  for (let i = 0; i < 9; i++) last = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, email: `r${i}@x.com`, items: [] }, { ip: "9.9.9.9" });
  assert.equal(last.status, 429);
  assert.equal((await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ga, qty: 1 }] }, { origin: "https://evil.test" })).status, 403);
});

test("free tickets are issued right away without Square", async () => {
  const t = await setup({ mode: "1", live: true });
  const ev = await makeEvent(t, { ticket_types: [{ name: "RSVP", price: "0", qty: 50 }] });
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 2 }] });
  assert.equal(co.status, 201);
  assert.match(co.body.next, /^\/tickets\/order\?o=/);
  assert.equal((await t.call(null, "GET", `/api/public/orders/${co.body.order}`)).body.tickets.length, 2);
  assert.equal(t.sq.calls.filter(([, p]) => p.includes("payment-links")).length, 0);
});

// ---------------- live Square ----------------
test("live: payment link carries fee, catalog tax, customer, redirect; tickets only after Square confirms (webhook), once", async () => {
  const t = await setup({ mode: "1", live: true });
  await t.call("admin", "PUT", "/api/events/admin/settings", { fee_per_ticket_cents: 100, fee_name: "Ticket fee", taxes: [{ id: "TAX-MI", name: "Sales tax", percentage: "6" }] });
  const ev = await makeEvent(t);
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, email: "regular@x.com", items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 2 }] });
  assert.equal(co.status, 201, JSON.stringify(co.body));
  assert.match(co.body.next, /^https:\/\/square\.link\/u\/O-/);
  const body = t.sq.calls.find(([, p]) => p === "/v2/online-checkout/payment-links")[2];
  assert.equal(body.order.customer_id, "C-REG");
  assert.equal(body.order.location_id, "L1");
  assert.deepEqual(body.order.taxes, [{ uid: "tax-0", catalog_object_id: "TAX-MI", scope: "ORDER" }]);
  assert.equal(body.order.service_charges[0].amount_money.amount, 200);
  assert.equal(body.order.line_items[0].quantity, "2");
  assert.match(body.checkout_options.redirect_url, new RegExp(`^${ORIGIN}/tickets/order\\?o=${co.body.order}&back=1$`));
  assert.equal(body.pre_populated_data.buyer_email, "regular@x.com");

  const orderId = (await t.db.prepare("SELECT square_order_id FROM event_orders").first()).square_order_id;
  // the buyer comes back before paying: nothing issued
  const r1 = await t.call(null, "GET", `/api/public/orders/${co.body.order}`);
  assert.equal(r1.body.status, "pending");
  assert.match(r1.body.checkout_url, /square\.link/);
  // a forged webhook is refused; a webhook body claiming "paid" is not trusted on its own
  assert.equal(await t.webhook("payment.updated", { object: { payment: { order_id: orderId, status: "COMPLETED" } } }, "bad"), 403);
  assert.equal(await t.webhook("payment.updated", { object: { payment: { order_id: orderId, status: "COMPLETED" } } }), 200);
  assert.equal((await t.db.prepare("SELECT status FROM event_orders").first()).status, "pending");
  t.sq.pay(orderId);
  assert.equal(await t.webhook("payment.updated", { object: { payment: { order_id: orderId, status: "COMPLETED" } } }), 200);
  assert.equal(await t.webhook("order.updated", { id: orderId, object: { order_updated: { order_id: orderId } } }), 200);
  const row = await t.db.prepare("SELECT * FROM event_orders").first();
  assert.equal(row.status, "paid");
  assert.equal(row.total_cents, 2000 + 200 + 120); // Square's total
  assert.equal(row.square_payment_id, `P-${orderId}`);
  assert.equal(row.loyalty_note, "3 reward points added.");
  assert.equal((await t.db.prepare("SELECT COUNT(*) AS n FROM event_tickets").first()).n, 2);
  // kitchen never saw it
  assert.equal((await t.db.prepare("SELECT COUNT(*) AS n FROM kitchen_tickets").first()).n, 0);

  // owner refund goes to Square and voids tickets
  const rf = await t.call("admin", "POST", `/api/events/admin/orders/${row.id}/refund`, { reason: "Can't make it" });
  assert.equal(rf.status, 200, JSON.stringify(rf.body));
  const refundCall = t.sq.calls.find(([, p]) => p === "/v2/refunds")[2];
  assert.equal(refundCall.payment_id, `P-${orderId}`);
  assert.equal(refundCall.amount_money.amount, 2320);
  assert.equal((await t.db.prepare("SELECT COUNT(*) AS n FROM event_tickets WHERE status = 'void'").first()).n, 2);
  const rep = await t.call("admin", "GET", `/api/events/admin/events/${ev.id}/report`);
  assert.equal(rep.body.totals.refunded_cents, 2320);
  assert.equal(rep.body.by_type[0].refunded, 2);
});

test("live: returning to the confirmation page confirms with Square; a Dashboard refund voids tickets; an unpaid hold expires and its link is deleted", async () => {
  const t = await setup({ mode: "1", live: true });
  const ev = await makeEvent(t);
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 1 }] });
  const row = await t.db.prepare("SELECT * FROM event_orders").first();
  t.sq.pay(row.square_order_id);
  const back = await t.call(null, "GET", `/api/public/orders/${co.body.order}`);
  assert.equal(back.body.status, "paid");
  assert.equal(back.body.tickets.length, 1);
  assert.equal(await t.webhook("refund.updated", { object: { refund: { id: "R-X", payment_id: `P-${row.square_order_id}`, status: "COMPLETED", amount_money: { amount: 1000 } } } }), 200);
  assert.equal((await t.db.prepare("SELECT status FROM event_orders WHERE id = ?").bind(row.id).first()).status, "refunded");

  const co2 = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, email: "late@x.com", items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 1 }] });
  assert.equal(co2.status, 201);
  await t.db.prepare("UPDATE event_orders SET hold_expires_at = '2000-01-01T00:00:00.000Z' WHERE status = 'pending'").run();
  await sweepEventOrders(t.env);
  assert.equal((await t.db.prepare("SELECT status FROM event_orders WHERE buyer_email = 'late@x.com'").first()).status, "expired");
  assert.ok(t.sq.calls.some(([m, p]) => m === "DELETE" && p.startsWith("/v2/online-checkout/payment-links/")));
});

test("live without Square connected: checkout refused and the hold released", async () => {
  const t = await setup({ mode: "1" });
  const ev = await makeEvent(t);
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 1 }] });
  assert.equal(co.status, 503);
  assert.equal((await t.db.prepare("SELECT COUNT(*) AS n FROM event_orders").first()).n, 0);
});

test("Square scopes: EVENT_TICKETS=1 adds checkout, customer and loyalty permissions (no duplicates)", () => {
  const env = { SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "id", SQUARE_CLIENT_SECRET: "s", APP_BASE_URL: ORIGIN, EVENT_TICKETS: "1", POS_ORDERING: "1" };
  const scopes = new URL(squareAuthorizeUrl(env, "st")).searchParams.get("scope").split(" ");
  for (const s of ["ORDERS_WRITE", "PAYMENTS_WRITE", "CUSTOMERS_READ", "CUSTOMERS_WRITE", "LOYALTY_WRITE"]) assert.ok(scopes.includes(s), s);
  assert.equal(scopes.length, new Set(scopes).size);
  const off = new URL(squareAuthorizeUrl({ ...env, EVENT_TICKETS: "sample", POS_ORDERING: "0" }, "st")).searchParams.get("scope");
  assert.ok(!off.includes("CUSTOMERS_WRITE"));
});

// ---------------- door PIN, cancel, CSV ----------------
test("door PIN: wrong PIN refused, right PIN unlocks only that event", async () => {
  const t = await setup();
  const ev = await makeEvent(t, { door_pin: "4321", starts_local: `${day(0)}T23:30`, doors_local: "", ends_local: "" });
  const other = await makeEvent(t, { title: "Other" });
  assert.equal((await t.call(null, "GET", "/api/public/events")).status, 200);
  const doorEvents = await t.call(null, "GET", "/api/events/checkin/door-events");
  assert.deepEqual(doorEvents.body.events.map((e) => e.id), [ev.id]);
  assert.equal((await t.call(null, "POST", "/api/events/checkin/door", { event_id: ev.id, pin: "1111" })).status, 401);
  const ok = await t.call(null, "POST", "/api/events/checkin/door", { event_id: ev.id, pin: "4321", label: "Front" });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get("set-cookie");
  assert.match(cookie, /gc_door=.+; Path=\/api\/events\/checkin; HttpOnly; Secure; SameSite=Strict/);
  const c = cookie.split(";")[0];
  const sum = await t.call(null, "GET", `/api/events/checkin/${ev.id}/summary`, undefined, { cookie: c });
  assert.equal(sum.status, 200);
  assert.equal(sum.body.who, "Door: Front");
  assert.equal((await t.call(null, "GET", `/api/events/checkin/${other.id}/summary`, undefined, { cookie: c })).status, 403);
  assert.equal((await t.call(null, "GET", `/api/events/admin/events/${ev.id}/report`, undefined, { cookie: c })).status, 401);
  const view = await t.call("admin", "GET", `/api/events/admin/events/${ev.id}`);
  assert.equal(view.body.has_door_pin, true);
  assert.equal("door_pin_hash" in view.body, false);
});

test("cancel with refund-all; attendee CSV export", async () => {
  const t = await setup();
  const ev = await makeEvent(t);
  for (const email of ["one@x.com", "two@x.com"]) {
    const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, name: `=cmd ${email}`, email, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 1 }] });
    await t.call(null, "POST", `/api/public/orders/${co.body.order}/sample-pay`, { action: "pay" });
  }
  const csv = await t.call("admin", "GET", `/api/events/admin/events/${ev.id}/attendees.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type"), /text\/csv/);
  const lines = csv.body.trim().split(/\r\n/);
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^[0-9A-Z]{5}-[0-9A-Z]{5},GA,1 of 1,"'=cmd/); // spreadsheet formula injection neutralized
  const cancel = await t.call("admin", "POST", `/api/events/admin/events/${ev.id}/cancel`, { reason: "Weather", refund_all: true });
  assert.equal(cancel.body.refunded, 2);
  const pub = await t.call(null, "GET", `/api/public/events/${ev.slug}`);
  assert.equal(pub.body.event.state, "canceled");
  assert.equal((await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 1 }] })).status, 409);
  assert.equal((await t.call("admin", "PUT", `/api/events/admin/events/${ev.id}`, EVENT())).status, 409);
});

// ---------------- free events (no tickets) ----------------
test("free events: no tickets, checkout refused, calendar links + .ics, hidden from door check-in", async () => {
  const t = await setup();
  const ev = await makeEvent(t, { title: "Euchre Night", is_free: true, capacity: 50, ticket_types: [{ name: "GA", price: "5", qty: 9 }], door_pin: "1234" });
  assert.equal(ev.is_free, true);
  assert.equal(ev.capacity, null);
  assert.equal(ev.ticket_types.length, 0);
  assert.equal(ev.has_door_pin, false);
  const pub = (await t.call(null, "GET", `/api/public/events/${ev.slug}`)).body.event;
  assert.equal(pub.is_free, true);
  assert.equal(pub.state, "free");
  assert.deepEqual(pub.ticket_types, []);
  assert.match(pub.calendar.google, /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE&text=Euchre\+Night&dates=\d{8}T\d{6}Z%2F\d{8}T\d{6}Z/);
  assert.match(pub.calendar.google, /location=GravCap\+Brewing%2C\+14\+N\.\+Washington/);
  assert.match(pub.calendar.outlook_web, /^https:\/\/outlook\.live\.com\/calendar\/0\/deeplink\/compose\?/);
  const ics = await t.call(null, "GET", pub.calendar.ics);
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get("content-type"), /^text\/calendar/);
  assert.match(ics.headers.get("content-disposition"), /attachment; filename=".+\.ics"/);
  assert.match(ics.body, /BEGIN:VEVENT\r\n/);
  assert.match(ics.body, /SUMMARY:Euchre Night\r\n/);
  assert.match(ics.body, /LOCATION:GravCap Brewing\\, 14 N\. Washington Street\\, Oxford\\, MI 48371\r\n/);
  assert.match(ics.body, /DTSTART:\d{8}T\d{6}Z\r\n/);
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [] });
  assert.equal(co.status, 409);
  assert.match(co.body.error, /free/i);
  const list = (await t.call(null, "GET", "/api/public/events")).body.events.find((e) => e.slug === ev.slug);
  assert.equal(list.is_free, true);
  assert.equal(list.from_cents, null);
  const door = (await t.call("emp", "GET", "/api/events/checkin/events")).body.events;
  assert.ok(!door.some((e) => e.id === ev.id));
  // a ticketed event with sold tickets can't be switched to free
  const paidEv = await makeEvent(t, { title: "Band" });
  const o = await t.call(null, "POST", `/api/public/events/${paidEv.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: paidEv.ticket_types[0].id, qty: 1 }] });
  await t.call(null, "POST", `/api/public/orders/${o.body.order}/sample-pay`, { action: "pay" });
  const flip = await t.call("admin", "PUT", `/api/events/admin/events/${paidEv.id}`, EVENT({ title: "Band", is_free: true }));
  assert.equal(flip.status, 409);
  // sample data: Trivia and Euchre are free; the others are ticketed
  const samples = (await t.call(null, "GET", "/api/public/events")).body.events.filter((e) => e.sample);
  assert.deepEqual(samples.filter((e) => e.is_free).map((e) => e.title).sort(), ["SAMPLE: Euchre Night", "SAMPLE: Trivia Night"]);
});

// ---------------- ticket email ----------------
test("ticket email: sample mode saves a preview (never sends) with the event header, QR pictures and view link", async () => {
  const t = await setup();
  let sent = 0; t.env.EMAIL_FETCH = async () => { sent++; return new Response("{}"); };
  t.env.BREVO_API_KEY = "k";
  await t.call("admin", "PUT", "/api/events/admin/settings", { email_provider: "brevo", email_from: "tickets@gravcapbrewing.com", venue_floor: "Upstairs event room" });
  const img = await t.call("admin", "POST", "/api/events/admin/images", { data_url: "data:image/png;base64,iVBORw0KGgo=" });
  const ev = await makeEvent(t, { email_header_image_id: img.body.image_id, email_headline: "See you at Test Night!" });
  assert.match(ev.email_header_url, /\/api\/public\/event-images\/\d+$/);
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 2 }] });
  await t.call(null, "POST", `/api/public/orders/${co.body.order}/sample-pay`, { action: "pay" });
  assert.equal(sent, 0, "sample mode never sends");
  const em = await t.db.prepare("SELECT * FROM event_emails").first();
  assert.equal(em.status, "preview");
  assert.equal(em.kind, "tickets");
  assert.equal(em.to_email, "pat@example.com");
  assert.match(em.subject, /^\[SAMPLE\] Your tickets: Test Night, /);
  assert.ok(em.html.includes(`${ORIGIN}/api/public/event-images/${img.body.image_id}`), "event header picture");
  assert.ok(em.html.includes("See you at Test Night!"));
  assert.ok(em.html.includes("Upstairs event room"));
  assert.ok(em.html.includes(`${ORIGIN}/tickets/order?o=${co.body.order}`), "view my tickets link");
  const qrs = [...em.html.matchAll(/src="(https:\/\/app\.test\/api\/public\/qr\/([0-9A-Z]{10})\.png\?k=([0-9a-zA-Z_-]+))"/g)];
  assert.equal(qrs.length, 2);
  const png = await t.call(null, "GET", qrs[0][1].replace(ORIGIN, "").replace(/&amp;/g, "&"));
  assert.equal(png.status, 200);
  assert.equal(png.headers.get("content-type"), "image/png");
  assert.equal(png.headers.get("cross-origin-resource-policy"), "cross-origin");
  assert.equal((await t.call(null, "GET", `/api/public/qr/${qrs[0][2]}.png?k=wrong`)).status, 404);
  assert.match(em.text_body, /View my tickets \(with QR codes\): https:\/\/app\.test\/tickets\/order\?o=/);
  const order = (await t.call(null, "GET", `/api/public/orders/${co.body.order}`)).body;
  assert.equal(order.email_status, "preview");
  // owners can open the saved email; nobody else can
  assert.equal((await t.call("admin", "GET", `/api/events/admin/emails/${em.id}`)).status, 200);
  assert.equal((await t.call("emp", "GET", `/api/events/admin/emails/${em.id}`)).status, 403);
  assert.equal((await t.call(null, "GET", `/api/events/admin/emails/${em.id}`)).status, 401);
  // the header picture is public once the event is published (email apps load it)
  assert.equal((await t.call(null, "GET", `/api/public/event-images/${img.body.image_id}`)).status, 200);
});

test("ticket email: live + Brevo sends once on payment; resend and test email; failures are recorded, tickets still issued", async () => {
  const t = await setup({ mode: "1", live: true });
  const sends = [];
  let fail = false;
  t.env.EMAIL_FETCH = async (url, init) => { sends.push({ url, init, body: JSON.parse(init.body) }); return fail ? new Response(JSON.stringify({ message: "sender not verified" }), { status: 400 }) : new Response(JSON.stringify({ messageId: `<m${sends.length}@brevo>` }), { status: 201 }); };
  // provider chosen but no key yet: nothing is sent, the status says so
  await t.call("admin", "PUT", "/api/events/admin/settings", { email_provider: "brevo", email_from: "tickets@gravcapbrewing.com", email_from_name: "GravCap Brewing", email_reply_to: "aaron@example.com" });
  const s0 = (await t.call("admin", "GET", "/api/events/admin/settings")).body.email;
  assert.equal(s0.live, false);
  assert.match(s0.reason, /BREVO_API_KEY/);
  t.env.BREVO_API_KEY = "xkeysib-test";
  assert.equal((await t.call("admin", "GET", "/api/events/admin/settings")).body.email.live, true);
  const ev = await makeEvent(t);
  const co = await t.call(null, "POST", `/api/public/events/${ev.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: ev.ticket_types[0].id, qty: 1 }] });
  const sqOrder = (await t.db.prepare("SELECT square_order_id FROM event_orders").first()).square_order_id;
  t.sq.pay(sqOrder);
  await t.webhook("payment.updated", { object: { payment: { order_id: sqOrder, status: "COMPLETED" } } });
  await t.webhook("payment.updated", { object: { payment: { order_id: sqOrder, status: "COMPLETED" } } }); // duplicate webhook: no second email
  assert.equal(sends.length, 1);
  assert.equal(sends[0].url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(sends[0].init.headers["api-key"], "xkeysib-test");
  assert.deepEqual(sends[0].body.sender, { name: "GravCap Brewing", email: "tickets@gravcapbrewing.com" });
  assert.deepEqual(sends[0].body.to, [{ email: "pat@example.com", name: "Pat Buyer" }]);
  assert.deepEqual(sends[0].body.replyTo, { email: "aaron@example.com" });
  assert.match(sends[0].body.subject, /^Your tickets: Test Night/);
  assert.ok(sends[0].body.htmlContent.includes("View my tickets") && sends[0].body.textContent.length > 50);
  const row = await t.db.prepare("SELECT id, email_status, email_sent_at FROM event_orders").first();
  assert.equal(row.email_status, "sent");
  assert.ok(row.email_sent_at);
  // resend (owner only)
  assert.equal((await t.call("emp", "POST", `/api/events/admin/orders/${row.id}/resend`, {})).status, 403);
  const re = await t.call("admin", "POST", `/api/events/admin/orders/${row.id}/resend`, {});
  assert.equal(re.body.status, "sent");
  assert.equal(sends.length, 2);
  // a failure is recorded and shown, not thrown
  fail = true;
  const bad = await t.call("admin", "POST", `/api/events/admin/orders/${row.id}/resend`, {});
  assert.equal(bad.status, 200);
  assert.equal(bad.body.status, "failed");
  assert.match(bad.body.error, /sender not verified/);
  fail = false;
  // test email goes to the typed address with made-up tickets and a TEST banner
  const te = await t.call("admin", "POST", "/api/events/admin/email-test", { to: "owner@example.com", event_id: ev.id });
  assert.equal(te.body.status, "sent");
  const last = sends[sends.length - 1].body;
  assert.deepEqual(last.to.map((x) => x.email), ["owner@example.com"]);
  assert.match(last.subject, /^\[TEST\] /);
  assert.ok(last.htmlContent.includes("TESTT-ICKT1"));
  const list = (await t.call("admin", "GET", `/api/events/admin/orders/${row.id}/emails`)).body.emails;
  assert.deepEqual(list.map((e) => e.status), ["failed", "sent", "sent"]);
});

// ---------------- sales off (EVENT_TICKETS = "0"): free events public, paid events hidden ----------------
test("sales off: free events listed with calendar buttons; paid events hidden from list, page, .ics, images and checkout", async () => {
  const t = await setup({ mode: "0" });
  const free = await makeEvent(t, { title: "Euchre Night", is_free: true, ticket_types: [] });
  const paid = await makeEvent(t, { title: "Comedy Show" });
  await makeEvent(t, { title: "Free Draft", is_free: true, status: "draft", ticket_types: [] });
  const list = await t.call(null, "GET", "/api/public/events");
  assert.equal(list.status, 200);
  assert.equal(list.body.sales, false);
  assert.deepEqual(list.body.events.map((e) => e.title), ["Euchre Night"]);
  const e = list.body.events[0];
  assert.equal(e.is_free, true);
  assert.match(e.calendar.google, /^https:\/\/calendar\.google\.com\//);
  assert.match(e.calendar.outlook_web, /outlook\.live\.com/);
  assert.equal(e.calendar.ics, `/api/public/events/${free.slug}/calendar.ics`);
  assert.ok(!JSON.stringify(list.body).includes("Comedy"));
  // the free event's page and calendar file work
  const page = await t.call(null, "GET", `/api/public/events/${free.slug}`);
  assert.equal(page.status, 200);
  assert.equal(page.body.event.state, "free");
  const ics = await t.call(null, "GET", `/api/public/events/${free.slug}/calendar.ics`);
  assert.equal(ics.status, 200);
  assert.match(String(ics.body), /BEGIN:VEVENT/);
  // the paid event is invisible: page, calendar file and checkout all 404 with no "coming soon" wording
  for (const [m, path, body] of [["GET", `/api/public/events/${paid.slug}`], ["GET", `/api/public/events/${paid.slug}/calendar.ics`],
    ["POST", `/api/public/events/${paid.slug}/checkout`, { ...buyer, items: [{ ticket_type_id: paid.ticket_types[0].id, qty: 1 }] }]]) {
    const r = await t.call(null, m, path, body);
    assert.equal(r.status, 404, path);
    assert.ok(!/coming soon|not available yet/i.test(JSON.stringify(r.body)), path);
  }
  // checkout on the free event is still refused (no tickets)
  const co = await t.call(null, "POST", `/api/public/events/${free.slug}/checkout`, { ...buyer, items: [] });
  assert.ok(co.status >= 400);
  // no orders were created
  assert.equal((await t.db.prepare("SELECT COUNT(*) n FROM event_orders").first()).n, 0);
});

test("sales off: a paid event's picture isn't served publicly; a free event's is", async () => {
  const t = await setup({ mode: "0" });
  const png = "data:image/png;base64," + Buffer.from("\x89PNG fake").toString("base64");
  const up = async () => (await t.call("admin", "POST", "/api/events/admin/images", { data_url: png })).body.image_id;
  const freeImg = await up(), paidImg = await up();
  await makeEvent(t, { title: "Trivia", is_free: true, ticket_types: [], image_id: freeImg });
  await makeEvent(t, { title: "Concert", image_id: paidImg });
  assert.equal((await t.call(null, "GET", `/api/public/event-images/${freeImg}`)).status, 200);
  assert.equal((await t.call(null, "GET", `/api/public/event-images/${paidImg}`)).status, 404);
  assert.equal((await t.call("admin", "GET", `/api/public/event-images/${paidImg}`)).status, 200);
});
