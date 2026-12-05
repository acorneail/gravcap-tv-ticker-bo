import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { sampleSquare, SAMPLE_CATALOG } from "../src/data/posSample.js";
import { squareSignature } from "../src/integrations/square-orders.js";
import { squareAuthorizeUrl } from "../src/integrations/square.js";

const ORIGIN = "https://app.test";
const KEY = "test-signature-key";
let n = 0;
const crid = () => `test-request-${String(++n).padStart(6, "0")}-abcdef`;

async function setup({ live = false, failOrders = {}, failCalls = null, sampleTerminals = false } = {}) {
  const db = makeDb();
  // sample mode ships two made-up Terminals; most tests here pair their own, so they start without them
  if (!sampleTerminals) await db.prepare("INSERT INTO settings (key, value) VALUES ('pos_sample_terminals_seeded', '1')").run();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, SQUARE_WEBHOOK_SIGNATURE_KEY: KEY };
  const calls = [];
  if (live) {
    const sq = sampleSquare(env);
    env.SQUARE_CALL = async (m, p, b) => {
      calls.push([m, p, b]);
      if (failOrders.value && m !== "GET") throw new Error("Square API /v2/orders: boom");
      if (failCalls && failCalls(m, p, b)) throw new Error(failCalls(m, p, b));
      return sq(m, p, b);
    };
  }
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee"), amy: await mk("amy@x.com", "Amy Server", "employee"), bar: await mk("bar@x.com", "Bea Bartender", "employee"), cook: await mk("cook@x.com", "Cy Cook", "employee") };
  const grant = (id, g) => db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, g).run();
  await grant(ids.sam, "server"); await grant(ids.amy, "server"); await grant(ids.bar, "bartender"); await grant(ids.cook, "cook");
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload, headers = {}) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...headers }, body: payload === undefined ? undefined : typeof payload === "string" ? payload : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  await call("admin", "PUT", "/api/pos/config", { enabled: true });
  const webhook = async (type, data) => { const evt = JSON.stringify({ type, data }); const url = `${ORIGIN}/api/square/webhook`; const r = await worker.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-square-hmacsha256-signature": await squareSignature(url, evt, KEY) }, body: evt }), env); return r.status; };
  return { db, env, ids, call, calls, webhook };
}
const line = (variation_id, quantity = 1, extra = {}) => ({ variation_id, quantity, ...extra });
const BURGER = line("V-burger", 2, { modifier_ids: ["MO-med", "MO-bacon", "MO-fries"], note: "one no onion" });
const IPA = line("V-ipa-16", 2);
const send = (call, who, body) => call(who, "POST", "/api/pos/orders", { client_request_id: crid(), ...body });
const count = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).first()).n;


const pair = async (call, name = "Bar Terminal", db = null) => {
  const made = await call("admin", "POST", "/api/pos/terminals", { name });
  assert.equal(made.status, 200);
  if (db) {   // a real (live) Terminal signs in by itself; the test plays that part
    await db.prepare("UPDATE pos_terminals SET status = 'PAIRED', device_id = ? WHERE id = ?").bind(`EX-TERM-${made.body.id}`, made.body.id).run();
    return { id: made.body.id, ready: true };
  }
  const paired = await call("admin", "POST", `/api/pos/terminals/${made.body.id}/simulate-pair`, {});
  assert.equal(paired.body.ready, true);
  return paired.body;
};
const open = async (call, who = "sam", items = [BURGER, IPA]) => (await send(call, who, { tab_name: "Pat", table: "6", items })).body;

test("terminals: a manager starts pairing (gets a sign-in code), the Terminal signs in, then it's ready; others can't manage them", async () => {
  const { call } = await setup();
  const made = await call("admin", "POST", "/api/pos/terminals", { name: "Bar counter" });
  assert.equal(made.status, 200);
  assert.equal(made.body.status, "UNPAIRED");
  assert.match(made.body.code, /^[A-Z0-9]{6}$/);
  assert.equal(made.body.ready, false);
  assert.equal((await call("admin", "POST", `/api/pos/terminals/${made.body.id}/refresh`)).body.status, "UNPAIRED");   // nobody typed the code yet
  assert.equal((await call("sam", "POST", "/api/pos/terminals", { name: "x" })).status, 403);
  assert.equal((await call("bar", "POST", `/api/pos/terminals/${made.body.id}/refresh`)).status, 403);
  // servers only see Terminals that are ready, and never the pairing details
  assert.equal((await call("sam", "GET", "/api/pos/terminals")).body.terminals.length, 0);
  const ready = (await call("admin", "POST", `/api/pos/terminals/${made.body.id}/simulate-pair`, {})).body;
  assert.equal(ready.status, "PAIRED"); assert.equal(ready.ready, true);
  const seen = (await call("sam", "GET", "/api/pos/terminals")).body.terminals;
  assert.equal(seen.length, 1); assert.equal(seen[0].code, undefined); assert.equal(seen[0].device_id, undefined);
  // turning it off hides it from servers; renaming works; removing works
  await call("admin", "POST", `/api/pos/terminals/${made.body.id}/update`, { enabled: false, name: "Patio" });
  assert.equal((await call("sam", "GET", "/api/pos/terminals")).body.terminals.length, 0);
  assert.equal((await call("admin", "GET", "/api/pos/terminals")).body.terminals[0].name, "Patio");
  assert.equal((await call("admin", "POST", `/api/pos/terminals/${made.body.id}/remove`, {})).status, 200);
  assert.equal((await call("admin", "GET", "/api/pos/terminals")).body.terminals.length, 0);
});

test("orders ask Square to apply the catalog's taxes, so the order total (what the Terminal collects) is the real total", async () => {
  const { call, calls } = await setup({ live: true });
  const t = await open(call);
  const post = calls.find(([m, p]) => m === "POST" && p === "/v2/orders")[2];
  assert.deepEqual(post.order.pricing_options, { auto_apply_taxes: true, auto_apply_discounts: true });
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  assert.equal(tab.subtotal_cents, 4800);                       // 2 burgers with bacon + 2 pints
  assert.equal(tab.tax_cents, Math.round(tab.subtotal_cents * 0.06));
  assert.equal(tab.total_cents, tab.subtotal_cents + tab.tax_cents);
  assert.equal(t.tab.total_cents, tab.total_cents);
});

test("Pay on Terminal: checkout is tied to the tab's order, amount equals the order total, then pending -> in progress -> paid closes the tab", async () => {
  const { db, call, calls } = await setup({ live: true });
  await pair(call, "Bar", db);
  const t = await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  const key = crid();
  // a live Terminal is played by the test: it moves the checkout row the way Square would
  const pay = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, { client_request_id: key });
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  assert.equal(pay.body.checkout.status, "PENDING");
  assert.equal(pay.body.checkout.label, "Waiting for the Terminal");
  const sent = calls.find(([m, p]) => m === "POST" && p === "/v2/terminals/checkouts")[2];
  assert.equal(sent.checkout.order_id, t.tab.order_id);
  assert.deepEqual(sent.checkout.amount_money, { amount: tab.total_cents, currency: "USD" });
  assert.equal(sent.checkout.device_options.device_id.startsWith("EX-TERM-"), true);
  assert.equal(sent.checkout.device_options.tip_settings.allow_tipping, true);
  assert.equal(sent.checkout.device_options.show_itemized_cart, true);
  assert.ok(sent.idempotency_key.length <= 64);
  // double tap / second phone with the same key: same payment, no second Terminal checkout
  const again = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, { client_request_id: key });
  assert.equal(again.body.existing, true);
  assert.equal(calls.filter(([m, p]) => m === "POST" && p === "/v2/terminals/checkouts").length, 1);
  // while it's out on the Terminal the tab can't change, and the list shows it
  const blocked = await send(call, "sam", { tab_id: tab.id, items: [IPA] });
  assert.equal(blocked.status, 409); assert.match(blocked.body.error, /being paid on the Terminal/);
  assert.equal((await call("sam", "GET", "/api/pos/tabs")).body.tabs[0].checkout.status, "PENDING");
  // the guest starts paying
  await db.prepare("UPDATE pos_checkouts SET status = 'IN_PROGRESS'").run();
  const mid = await call("sam", "GET", `/api/pos/tabs/${tab.id}/pay`);
  assert.equal(mid.body.checkout.status, "IN_PROGRESS"); assert.equal(mid.body.tab.paid, false);
  // paid with a $10 tip (the payment says what was collected)
  const paidId = `EX-PAY-${tab.total_cents}-1000`;
  await db.prepare("UPDATE pos_checkouts SET status = 'COMPLETED', payment_ids = ?").bind(JSON.stringify([paidId])).run();
  const done = await call("sam", "GET", `/api/pos/tabs/${tab.id}/pay`);
  assert.equal(done.body.checkout.status, "COMPLETED");
  assert.equal(done.body.tab.paid, true); assert.equal(done.body.tab.paid_via, "terminal");
  assert.equal(done.body.tab.paid_cents, tab.total_cents + 1000); assert.equal(done.body.tab.tip_cents, 1000);
  const row = await db.prepare("SELECT paid_at, paid_by FROM pos_tabs WHERE id = ?").bind(tab.id).first();
  assert.ok(row.paid_at); assert.equal(row.paid_by, "Sam Server");
  // the tab is closed in our app: off the open list, on the paid list, can't be paid or canceled again, can't take more items
  const list = (await call("sam", "GET", "/api/pos/tabs")).body;
  assert.equal(list.tabs.length, 0); assert.equal(list.paid.length, 1); assert.equal(list.paid[0].via, "terminal"); assert.equal(list.paid[0].tip_cents, 1000);
  assert.equal((await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {})).status, 409);
  assert.equal((await call("admin", "POST", `/api/pos/tabs/${tab.id}/cancel`)).status, 409);
  assert.equal((await send(call, "sam", { tab_id: tab.id, items: [IPA] })).status, 409);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM security_audit WHERE action = 'pos_tab_paid'"), 1);
});

test("Pay on Terminal: canceling a pending payment leaves the tab open and it can be sent to the Terminal again", async () => {
  const { db, call, calls } = await setup({ live: true });
  await pair(call, "Bar", db);
  await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  const c = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/cancel`, {});
  assert.equal(c.status, 200);
  assert.equal(c.body.checkout.status, "CANCELED"); assert.equal(c.body.tab.paid, false);
  assert.ok(calls.some(([m, p]) => m === "POST" && /\/v2\/terminals\/checkouts\/[^/]+\/cancel$/.test(p)));
  assert.equal((await call("sam", "GET", "/api/pos/tabs")).body.tabs.length, 1);
  const retry = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  assert.equal(retry.status, 200); assert.equal(retry.body.existing, false);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM pos_checkouts"), 2);
  // adding items is allowed again after a cancel, and the next checkout asks for the new, higher total
  await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/cancel`, {});
  assert.equal((await send(call, "sam", { tab_id: tab.id, items: [IPA] })).status, 200);
  const third = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  const now = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  assert.equal(third.body.checkout.amount_cents, now.total_cents);
});

test("Pay on Terminal: no paired Terminal, a choice between several, and who may pay which tab", async () => {
  const { call } = await setup();
  await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  const none = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  assert.equal(none.status, 409); assert.match(none.body.error, /No Terminal is paired/);
  const a = await pair(call, "Bar"), b = await pair(call, "Patio");
  const ask = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  assert.equal(ask.status, 400); assert.match(ask.body.error, /Choose which Terminal/);
  assert.equal((await call("amy", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, { terminal_id: a.id })).status, 403);   // another server's tab
  assert.equal((await call("cook", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, { terminal_id: a.id })).status, 403);  // not a server/bartender
  const ok = await call("bar", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, { terminal_id: b.id });                    // the bartender can take any tab
  assert.equal(ok.status, 200); assert.equal(ok.body.checkout.terminal, "Patio");
});

test("Pay on Terminal: a failed Terminal request charges nothing, leaves no half-made checkout, and says what to do", async () => {
  const mismatch = { v: null };
  const { db, call } = await setup({ live: true, failCalls: (m, p) => (m === "POST" && p === "/v2/terminals/checkouts" ? mismatch.v : null) });
  await pair(call, "Bar", db); await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  mismatch.v = "Square API /v2/terminals/checkouts: The checkout's total amount=100 does not match the order's total amount=5194";
  let r = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  assert.equal(r.status, 409); assert.match(r.body.error, /total changed/);
  mismatch.v = "Square API /v2/terminals/checkouts: Device not found";
  r = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  assert.equal(r.status, 502); assert.match(r.body.error, /couldn't reach that Terminal/);
  mismatch.v = "Square API /v2/terminals/checkouts: Insufficient permissions PAYMENTS_WRITE";
  r = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  assert.equal(r.status, 409); assert.match(r.body.error, /permission to take payments/);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM pos_checkouts"), 0);
  mismatch.v = null;
  assert.equal((await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {})).status, 200);
});

test("example mode: the guest can be played from the screen (in progress, paid with tip, declined) and the same code path closes the tab", async () => {
  const { call } = await setup();
  await pair(call); await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  assert.equal((await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/simulate`, { outcome: "paid" })).status, 409);   // nothing waiting yet
  const pay = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  assert.equal(pay.body.checkout.example, true);
  assert.equal((await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/simulate`, { outcome: "in_progress" })).body.checkout.status, "IN_PROGRESS");
  const dec = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/simulate`, { outcome: "declined" });
  assert.equal(dec.body.checkout.status, "CANCELED"); assert.equal(dec.body.checkout.cancel_reason, "BUYER_CANCELED");
  await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  const paid = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/simulate`, { outcome: "paid", tip_percent: 20 });
  assert.equal(paid.body.checkout.status, "COMPLETED"); assert.equal(paid.body.tab.paid, true);
  assert.equal(paid.body.tab.tip_cents, Math.round(tab.total_cents * 0.2));
  assert.equal(paid.body.tab.paid_cents, tab.total_cents + paid.body.tab.tip_cents);
});

test("Square's terminal.checkout.updated webhook and the cron sweep close tabs even when nobody is watching the phone", async () => {
  const { db, call, webhook, env } = await setup({ live: true });
  await pair(call, "Bar", db);
  await open(call, "sam"); await open(call, "amy");
  const tabs = (await call("admin", "GET", "/api/pos/tabs?all=1")).body.tabs;
  const [a, b] = tabs;
  const pa = await call("admin", "POST", `/api/pos/tabs/${a.id}/pay/terminal`, {});
  const pb = await call("admin", "POST", `/api/pos/tabs/${b.id}/pay/terminal`, {});
  const row = (id) => db.prepare("SELECT * FROM pos_checkouts WHERE id = ?").bind(id).first();
  await db.prepare("UPDATE pos_checkouts SET status = 'COMPLETED', payment_ids = ? WHERE id = ?").bind(JSON.stringify([`EX-PAY-${a.total_cents}-0`]), pa.body.checkout.id).run();
  const hook = await webhook("terminal.checkout.updated", { id: (await row(pa.body.checkout.id)).checkout_id, object: { checkout: { id: (await row(pa.body.checkout.id)).checkout_id, status: "COMPLETED" } } });
  assert.equal(hook, 200);
  assert.ok((await db.prepare("SELECT paid_at FROM pos_tabs WHERE id = ?").bind(a.id).first()).paid_at);
  assert.equal((await db.prepare("SELECT paid_at FROM pos_tabs WHERE id = ?").bind(b.id).first()).paid_at, null);
  assert.equal(await webhook("terminal.checkout.updated", { id: "not-ours", object: { checkout: { id: "not-ours" } } }), 200);
  // the cron sweep: still pending in Square's eyes = nothing to close; once Square says completed = closed
  const { sweepCheckouts } = await import("../src/pos-pay.js");
  assert.equal(await sweepCheckouts(env), 1);
  assert.equal((await db.prepare("SELECT paid_at FROM pos_tabs WHERE id = ?").bind(b.id).first()).paid_at, null);
  await db.prepare("UPDATE pos_checkouts SET status = 'COMPLETED', payment_ids = ? WHERE id = ?").bind(JSON.stringify([`EX-PAY-${b.total_cents}-500`]), pb.body.checkout.id).run();
  assert.equal(await sweepCheckouts(env), 1);
  const paidB = await db.prepare("SELECT paid_at, paid_via, tip_cents FROM pos_tabs WHERE id = ?").bind(b.id).first();
  assert.ok(paidB.paid_at); assert.equal(paidB.paid_via, "terminal"); assert.equal(paidB.tip_cents, 500);
  assert.equal(await sweepCheckouts(env), 0);
});

test("register close-out: the server flags the tab, the bartender sees every tab in big type and marks it paid, and Square's open order is canceled so it isn't counted twice", async () => {
  const { db, call, calls, webhook } = await setup({ live: true });
  const t = await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  assert.equal((await call("bar", "GET", "/api/pos/tabs?all=1")).body.tabs.length, 1);                // the bartender sees every server's tabs
  const one = await call("bar", "GET", `/api/pos/tabs/${tab.id}`);
  assert.equal(one.status, 200); assert.equal(one.body.tab.items.length, 2); assert.equal(one.body.tab.total_cents, tab.total_cents);
  assert.equal((await call("amy", "GET", `/api/pos/tabs/${tab.id}`)).status, 403);
  assert.equal((await call("sam", "POST", `/api/pos/tabs/${tab.id}/ready-to-pay`, {})).status, 200);
  assert.ok((await call("bar", "GET", "/api/pos/tabs?all=1")).body.tabs[0].pay_requested_at);
  // servers can't mark paid; only the bartender or a manager can
  assert.equal((await call("sam", "POST", `/api/pos/tabs/${tab.id}/paid-register`, {})).status, 403);
  const done = await call("bar", "POST", `/api/pos/tabs/${tab.id}/paid-register`, {});
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const put = calls.filter(([m, p]) => m === "PUT" && p === `/v2/orders/${t.tab.order_id}`).pop()[2];
  assert.equal(put.order.state, "CANCELED");                                              // canceled (not COMPLETED, not paid): the register sale is the real one
  assert.equal(put.order.line_items, undefined);
  assert.ok(put.idempotency_key.startsWith("regpaid-"));                                  // UpdateOrder needs a fresh key or Square ignores the change
  const row = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(tab.id).first();
  assert.equal(row.paid_via, "register"); assert.equal(row.paid_cents, tab.total_cents); assert.equal(row.paid_by, "Bea Bartender"); assert.equal(row.pay_requested_at, null); assert.equal(row.square_cleanup, null);
  assert.equal(JSON.parse(row.order_json).state, "CANCELED");
  assert.equal((await call("bar", "GET", "/api/pos/tabs?all=1")).body.tabs.length, 0);
  assert.equal((await call("bar", "POST", `/api/pos/tabs/${tab.id}/paid-register`, {})).status, 409);   // already paid
  // Square tells us the order was canceled: the kitchen keeps cooking, the ticket is NOT canceled by our own close-out
  assert.equal(await webhook("order.updated", { id: t.tab.order_id, object: { order_updated: { order_id: t.tab.order_id } } }), 200);
  const k = await db.prepare("SELECT status FROM kitchen_tickets WHERE order_id = ?").bind(t.tab.order_id).first();
  assert.equal(k.status, "open");
  // a manager's plain cancel still cancels the kitchen ticket (that's a real void)
  const t2 = await open(call, "amy");
  await call("admin", "POST", `/api/pos/tabs/${t2.tab.id}/cancel`);
  assert.equal((await db.prepare("SELECT status FROM kitchen_tickets WHERE order_id = ?").bind(t2.tab.order_id).first()).status, "canceled");
});

test("register close-out when Square can't be reached: the tab stays open for a bartender; a manager can close it anyway and gets a clean-up flag", async () => {
  const down = { v: false };
  const { db, call } = await setup({ live: true, failCalls: (m, p) => (down.v && m === "PUT" ? "Square API /v2/orders: timeout" : null) });
  await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  down.v = true;
  const r = await call("bar", "POST", `/api/pos/tabs/${tab.id}/paid-register`, {});
  assert.equal(r.status, 502); assert.match(r.body.error, /NOT closed here/);
  assert.equal((await call("bar", "POST", `/api/pos/tabs/${tab.id}/paid-register`, { force: true })).status, 502);   // a bartender can't force it
  assert.equal((await db.prepare("SELECT paid_at FROM pos_tabs WHERE id = ?").bind(tab.id).first()).paid_at, null);
  const f = await call("admin", "POST", `/api/pos/tabs/${tab.id}/paid-register`, { force: true });
  assert.equal(f.status, 200); assert.equal(f.body.needs_cleanup, true);
  assert.match((await db.prepare("SELECT square_cleanup FROM pos_tabs WHERE id = ?").bind(tab.id).first()).square_cleanup, /Square Dashboard/);
});

test("register close-out: an order Square already completed or that already has a payment is closed here without trying to cancel it", async () => {
  const mode = { v: "paid" };
  const { db, call } = await setup({ live: true, failCalls: (m, p) => (mode.v === "paid" && m === "PUT" ? "Square API /v2/orders: Orders cannot be canceled after payments have been processed" : null) });
  await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  const r = await call("bar", "POST", `/api/pos/tabs/${tab.id}/paid-register`, {});
  assert.equal(r.status, 200); assert.match(r.body.square_note, /already had a payment/);
  await open(call, "amy");
  const t2 = (await call("admin", "GET", "/api/pos/tabs?all=1")).body.tabs[0];
  const o = JSON.parse((await db.prepare("SELECT order_json FROM pos_tabs WHERE id = ?").bind(t2.id).first()).order_json);
  await db.prepare("UPDATE pos_tabs SET order_json = ? WHERE id = ?").bind(JSON.stringify({ ...o, state: "COMPLETED" }), t2.id).run();
  const r2 = await call("bar", "POST", `/api/pos/tabs/${t2.id}/paid-register`, {});
  assert.equal(r2.status, 200); assert.match(r2.body.square_note, /already had this order as COMPLETED/);
});

test("register close-out is blocked while a Terminal payment is in progress on the same tab", async () => {
  const { call } = await setup();
  await pair(call); await open(call);
  const tab = (await call("sam", "GET", "/api/pos/tabs")).body.tabs[0];
  await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, {});
  const r = await call("bar", "POST", `/api/pos/tabs/${tab.id}/paid-register`, {});
  assert.equal(r.status, 409); assert.match(r.body.error, /Terminal payment is in progress/);
});

test("the Square sign-in asks for payment and Terminal-pairing permissions only when ordering is switched on", () => {
  const env = { SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "id", SQUARE_CLIENT_SECRET: "s", APP_BASE_URL: ORIGIN };
  const off = new URL(squareAuthorizeUrl(env, "x")).searchParams.get("scope");
  assert.equal(off.includes("PAYMENTS_WRITE") || off.includes("DEVICE_CREDENTIAL_MANAGEMENT"), false);
  const on = new URL(squareAuthorizeUrl({ ...env, POS_ORDERING: "1" }, "x")).searchParams.get("scope").split(" ");
  for (const s of ["ORDERS_WRITE", "PAYMENTS_WRITE", "PAYMENTS_READ", "DEVICE_CREDENTIAL_MANAGEMENT"]) assert.ok(on.includes(s), s);
});

test("sample mode ships with two sample Terminals (Bar Terminal, Patio Terminal) that a manager can rename or remove", async () => {
  const { call } = await setup({ sampleTerminals: true });
  const list = (await call("admin", "GET", "/api/pos/terminals")).body.terminals;
  assert.deepEqual(list.map((t) => t.name), ["Bar Terminal", "Patio Terminal"]);
  assert.ok(list.every((t) => t.ready && t.example));
  await call("admin", "POST", `/api/pos/terminals/${list[1].id}/update`, { name: "Front Terminal" });
  await call("admin", "POST", `/api/pos/terminals/${list[0].id}/remove`, {});
  assert.deepEqual((await call("sam", "GET", "/api/pos/terminals")).body.terminals.map((t) => t.name), ["Front Terminal"]); // not re-added
  const tab = (await send(call, "sam", { tab_name: "Pat", table: "6", items: [IPA] })).body.tab;
  const r = await call("sam", "POST", `/api/pos/tabs/${tab.id}/pay/terminal`, { client_request_id: crid() });
  assert.equal(r.status, 200); assert.equal(r.body.checkout.terminal, "Front Terminal");
});
