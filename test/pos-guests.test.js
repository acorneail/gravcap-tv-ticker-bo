import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { sampleSquare } from "../src/data/posSample.js";
import { squareAuthorizeUrl } from "../src/integrations/square.js";

const ORIGIN = "https://app.test";
let n = 0;
const crid = () => `guest-request-${String(++n).padStart(6, "0")}-abcdef`;

async function setup({ live = false } = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const calls = [];
  if (live) { const sq = sampleSquare(env); env.SQUARE_CALL = async (m, p, b) => { calls.push([m, p, b]); return sq(m, p, b); }; }
  await db.prepare("INSERT INTO settings (key, value) VALUES ('pos_sample_terminals_seeded', '1')").run();
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee"), bar: await mk("bar@x.com", "Bea Bartender", "employee"), cook: await mk("c@x.com", "Cy Cook", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.sam).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'bartender')").bind(ids.bar).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", cookie: `gc_session=${tok[who]}` }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  await call("admin", "PUT", "/api/pos/config", { enabled: true });
  return { db, env, call, calls };
}
const IPA = { variation_id: "V-ipa-16", quantity: 1 };
const BURGER = { variation_id: "V-burger", quantity: 1, modifier_ids: ["MO-med", "MO-fries"] };
const SODA = { variation_id: "V-soda", quantity: 1 };
const send = (call, body, who = "sam") => call(who, "POST", "/api/pos/orders", { client_request_id: crid(), ...body });
const one = async (db, sql, ...p) => db.prepare(sql).bind(...p).first();
const tabsOf = async (call, who = "sam") => (await call(who, "GET", "/api/pos/tabs")).body.tabs;
const backdate = async (db, orderId, minutes) => {
  await db.prepare("UPDATE drink_rounds SET placed_at = ? WHERE order_id = ?").bind(new Date(Date.now() - minutes * 60000).toISOString(), orderId).run();
  await db.prepare("UPDATE bar_tickets SET placed_at = ? WHERE order_id = ?").bind(new Date(Date.now() - minutes * 60000).toISOString(), orderId).run();
};

test("Find customer: by phone (whole or last digits) or by name; loyalty members come first with their points", async () => {
  const { call } = await setup();
  const byPhone = (await call("sam", "GET", "/api/pos/customers?q=" + encodeURIComponent("(555) 555-0101"))).body;
  assert.equal(byPhone.example, true);
  assert.deepEqual(byPhone.results.map((r) => [r.name, r.member, r.points, r.phone]), [["Sample Customer A", true, 240, "(555) 555-0101"]]);
  assert.equal((await call("sam", "GET", "/api/pos/customers?q=0104")).body.results[0].name, "Sample Customer D");
  const byName = (await call("bar", "GET", "/api/pos/customers?q=sample")).body.results;
  assert.equal(byName.length, 4); assert.equal(byName.at(-1).member, false); // D isn't a member: last
  assert.equal((await call("sam", "GET", "/api/pos/customers?q=a")).status, 400);
  assert.equal((await call("cook", "GET", "/api/pos/customers?q=0101")).status, 403);
});

test("a guest picked before the first send rides on the Square order and shows on the tab, kitchen ticket and bar ticket", async () => {
  const { db, call } = await setup();
  const r = await send(call, { tab_name: "Pat", table: "6", customer_id: "EX-CUST-A", items: [BURGER, IPA] });
  assert.equal(r.status, 200);
  const tab = await one(db, "SELECT * FROM pos_tabs WHERE id = ?", r.body.tab.id);
  assert.equal(JSON.parse(tab.order_json).customer_id, "EX-CUST-A");
  assert.equal(tab.customer_name, "Sample Customer A");
  assert.equal((await one(db, "SELECT customer_name FROM kitchen_tickets WHERE order_id = ?", tab.order_id)).customer_name, "Sample Customer A");
  const bar = (await call("bar", "GET", "/api/pos/bar")).body.open[0];
  assert.equal(bar.guest, "Sample Customer A");
  // a loyalty member is opted in to the drink timer's customer level, so tonight's rounds count toward their pace
  assert.ok(await one(db, "SELECT 1 x FROM rewards_optins WHERE customer_key = 'EX-CUST-A' AND opted_out_at IS NULL"));
  assert.equal((await one(db, "SELECT customer_key FROM drink_rounds WHERE order_id = ?", tab.order_id)).customer_key, "EX-CUST-A");
  const t = (await tabsOf(call))[0];
  assert.equal(t.guest.name, "Sample Customer A");
  assert.equal(t.cadence.guest.text, "1 drink / ~35 min, usually 3 per visit");
  assert.equal(t.cadence.drinks, 1);
  assert.equal(t.cadence.uses_guest, true); // the nudge timer used her own pace
  assert.equal((await send(call, { tab_name: "X", customer_id: "nope", items: [IPA] })).status, 404);
});

test("the guest card shows points, the next reward and the usual pace; a non-member has no pace history", async () => {
  const { call } = await setup();
  await call("sam", "GET", "/api/pos/customers?q=sample");
  const a = (await call("sam", "GET", "/api/pos/customers/EX-CUST-A")).body;
  assert.equal(a.customer.points, 240); assert.equal(a.points_label, "Points");
  assert.equal(a.pace.visits, 6); assert.equal(a.pace.usual_drinks, 3); assert.equal(a.pace.minutes, 35); assert.equal(a.pace.learned, true);
  const b = (await call("sam", "GET", "/api/pos/customers/EX-CUST-B")).body;
  assert.equal(b.pace.text, "1 drink / ~22 min, usually 5 per visit");
  assert.deepEqual(b.next_reward, { points: 100, name: "$5 off" }); // B has 85
  const d = (await call("sam", "GET", "/api/pos/customers/EX-CUST-D")).body;
  assert.equal(d.pace, null); assert.match(d.pace_note, /Not a loyalty member/);
});

test("adding a guest to an open tab later updates Square and credits tonight's rounds to them; removing undoes it", async () => {
  const { db, call } = await setup();
  const r = await send(call, { tab_name: "Pat", items: [IPA] });
  const id = r.body.tab.id;
  const at = await call("sam", "POST", `/api/pos/tabs/${id}/customer`, { customer_id: "EX-CUST-B" });
  assert.equal(at.status, 200);
  const tab = await one(db, "SELECT * FROM pos_tabs WHERE id = ?", id);
  assert.equal(JSON.parse(tab.order_json).customer_id, "EX-CUST-B");
  assert.equal((await one(db, "SELECT customer_key FROM drink_rounds WHERE order_id = ?", tab.order_id)).customer_key, "EX-CUST-B");
  assert.equal((await one(db, "SELECT customer_name FROM bar_tickets WHERE tab_id = ?", id)).customer_name, "Sample Customer B");
  await call("sam", "POST", `/api/pos/tabs/${id}/customer`, { customer_id: null });
  const after = await one(db, "SELECT * FROM pos_tabs WHERE id = ?", id);
  assert.equal(after.customer_id, null); assert.equal(JSON.parse(after.order_json).customer_id, undefined);
  assert.equal((await one(db, "SELECT customer_key FROM drink_rounds WHERE order_id = ?", tab.order_id)).customer_key, null);
});

test("Add new loyalty member: makes the customer and the loyalty account; the same phone again finds the same person", async () => {
  const { db, call } = await setup();
  assert.equal((await call("sam", "POST", "/api/pos/customers", { given_name: "Jo", phone: "555-01" })).status, 400);
  const r = await call("sam", "POST", "/api/pos/customers", { given_name: "Jo", family_name: "Sample", phone: "(555) 555-0199" });
  assert.equal(r.status, 200);
  assert.equal(r.body.customer.member, true); assert.equal(r.body.customer.points, 0); assert.equal(r.body.customer.name, "Jo Sample");
  const again = await call("sam", "POST", "/api/pos/customers", { given_name: "Jo", phone: "5555550199" });
  assert.equal(again.body.customer.id, r.body.customer.id);
  // an existing non-member (D) joins with their own record
  const d = await call("sam", "POST", "/api/pos/customers", { given_name: "Sample Customer", family_name: "D", phone: "5555550104" });
  assert.equal(d.body.customer.id, "EX-CUST-D"); assert.equal(d.body.customer.member, true);
  assert.ok(await one(db, "SELECT 1 x FROM security_audit WHERE action = 'pos_loyalty_member_added'"));
});

test("My Tabs: the guest who's due is on top, and tonight is flagged when it runs faster than usual or past the usual count", async () => {
  const { db, call } = await setup();
  await call("admin", "PUT", "/api/pos/alcohol", { min_minutes: 0, max_drinks: 20 }); // keep the owner limits out of this test
  const a = (await send(call, { tab_name: "Slow", items: [IPA] })).body.tab;
  const b = (await send(call, { tab_name: "Regular", customer_id: "EX-CUST-A", items: [IPA] })).body.tab;
  // A's tab: first drink 20 minutes ago, second now -> ~20 min tonight against her usual ~35
  await backdate(db, b.order_id, 20);
  await send(call, { tab_id: b.id, items: [IPA] });
  await backdate(db, a.order_id, 2);
  let tabs = await tabsOf(call);
  const reg = tabs.find((t) => t.id === b.id);
  assert.equal(reg.cadence.drinks, 2);
  assert.ok(reg.cadence.flags.some((f) => f.kind === "faster" && /usually ~35/.test(f.text)), JSON.stringify(reg.cadence.flags));
  // her nudge is due now: she sorts first even though the other tab is newer
  await db.prepare("UPDATE drink_nudges SET due_at = ? WHERE order_id = ? AND status = 'pending'").bind(new Date(Date.now() - 60000).toISOString(), b.order_id).run();
  tabs = await tabsOf(call);
  assert.equal(tabs[0].id, b.id); assert.equal(tabs[0].cadence.status, "due");
  assert.notEqual(tabs[1].cadence.status, "due");
  // a third and fourth drink: past her usual 3
  await send(call, { tab_id: b.id, items: [{ variation_id: "V-ipa-16", quantity: 2 }] });
  const flags = (await tabsOf(call)).find((t) => t.id === b.id).cadence.flags;
  assert.ok(flags.some((f) => f.kind === "count" && /usual 3 drinks \(4 tonight\)/.test(f.text)), JSON.stringify(flags));
});

test("owner drink limits: a clear warning the server can send past (logged), shown to the bartender, who is logged too", async () => {
  const { db, call } = await setup();
  await call("admin", "PUT", "/api/pos/alcohol", { max_drinks: 3, window_hours: 3, min_minutes: 15 });
  const t = (await send(call, { tab_name: "Pat", customer_id: "EX-CUST-B", items: [{ variation_id: "V-ipa-16", quantity: 2 }] })).body.tab;
  // food and soft drinks never warn
  assert.equal((await send(call, { tab_id: t.id, items: [BURGER, SODA] })).status, 200);
  const w = await send(call, { tab_id: t.id, items: [IPA, IPA] });
  assert.equal(w.status, 409); assert.equal(w.body.code, "alcohol_limit");
  assert.match(w.body.error, /4 drinks in 3 hours is over the limit of 3/); assert.match(w.body.error, /15 min apart/);
  assert.equal((await one(db, "SELECT COUNT(*) n FROM bar_tickets WHERE tab_id = ?", t.id)).n, 2); // the soda went; the warned round did not
  const ok = await call("sam", "POST", "/api/pos/orders", { client_request_id: crid(), tab_id: t.id, items: [IPA, IPA], alcohol_ack: true });
  assert.equal(ok.status, 200);
  const bar = (await call("bar", "GET", "/api/pos/bar")).body.open.find((x) => x.round === 3);
  assert.match(bar.warning, /Sam Server was warned and sent anyway/);
  await call("bar", "POST", `/api/pos/bar/${bar.id}/done`, {});
  const log = (await call("admin", "GET", "/api/pos/alcohol")).body.log;
  assert.deepEqual(log.map((l) => [l.role, l.overridden]), [["bartender", true], ["server", true], ["server", false]]);
  assert.equal(log[0].who, "Bea Bartender"); assert.equal(log[0].guest, "Sample Customer B");
  // a tab with no guest never warns (it may be a whole table)
  assert.equal((await send(call, { tab_name: "Table 9", items: [{ variation_id: "V-ipa-16", quantity: 6 }] })).status, 200);
  assert.equal((await call("sam", "GET", "/api/pos/alcohol")).status, 403);
});

test("paying on the Terminal adds loyalty points for the guest on the tab (once)", async () => {
  const { db, call } = await setup();
  const list = await call("admin", "POST", "/api/pos/terminals", { name: "Bar" });
  await call("admin", "POST", `/api/pos/terminals/${list.body.id}/simulate-pair`, {});
  const t = (await send(call, { tab_name: "Pat", customer_id: "EX-CUST-A", items: [BURGER, IPA] })).body.tab;
  await call("sam", "POST", `/api/pos/tabs/${t.id}/pay/terminal`, { client_request_id: crid() });
  await call("sam", "POST", `/api/pos/tabs/${t.id}/pay/simulate`, { outcome: "paid", tip_percent: 20 });
  const tab = await one(db, "SELECT * FROM pos_tabs WHERE id = ?", t.id);
  assert.ok(tab.paid_at);
  assert.equal(tab.loyalty_points_earned, 22); // $22 before tax, 1 point per dollar in the sample program
  assert.equal((await one(db, "SELECT points FROM pos_customers WHERE id = 'EX-CUST-A'")).points, 262);
});

test("live Square: phone search uses Square's customer search, loyalty balances come from Square, scopes are asked for", async () => {
  const { db, call, calls } = await setup({ live: true });
  await db.prepare("INSERT INTO pos_customers (id, name, phone, phone_digits, is_example) VALUES ('EX-CUST-A', 'Sample Customer A', '+15555550101', '5555550101', 1)").run(); // the stand-in Square's data
  await db.prepare("UPDATE pos_customers SET member = 1, loyalty_account_id = 'EX-LOY-A', points = 240").run();
  const r = await call("sam", "GET", "/api/pos/customers?q=5555550101");
  assert.equal(r.status, 200);
  assert.ok(calls.some(([m, p, b]) => m === "POST" && p === "/v2/customers/search" && b.query.filter.phone_number.exact === "+15555550101"));
  assert.ok(calls.some(([m, p]) => m === "POST" && p === "/v2/loyalty/accounts/search"));
  const url = squareAuthorizeUrl({ SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "id", SQUARE_CLIENT_SECRET: "s", POS_ORDERING: "1", APP_BASE_URL: ORIGIN }, "st");
  for (const s of ["CUSTOMERS_READ", "CUSTOMERS_WRITE", "LOYALTY_READ", "LOYALTY_WRITE"]) assert.ok(String(url).includes(s), s);
});
