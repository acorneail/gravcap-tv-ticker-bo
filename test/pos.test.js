import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { sampleSquare, SAMPLE_CATALOG } from "../src/data/posSample.js";
import { normalizeMenu, ticketName, defaultRoute } from "../src/pos.js";
import { squareSignature } from "../src/integrations/square-orders.js";
import { DEFAULT_FOOD_CATEGORIES } from "../src/integrations/square-orders.js";

const ORIGIN = "https://app.test";
const KEY = "test-signature-key";
let n = 0;
const crid = () => `test-request-${String(++n).padStart(6, "0")}-abcdef`;

async function setup({ live = false, failOrders = false } = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, SQUARE_WEBHOOK_SIGNATURE_KEY: KEY };
  const calls = [];
  if (live) {
    const sq = sampleSquare(env);
    env.SQUARE_CALL = async (m, p, b) => {
      calls.push([m, p, b]);
      if (failOrders.value && m !== "GET") throw new Error("Square API /v2/orders: boom");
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
  return { db, env, ids, call, calls };
}
const line = (variation_id, quantity = 1, extra = {}) => ({ variation_id, quantity, ...extra });
const BURGER = line("V-burger", 2, { modifier_ids: ["MO-med", "MO-bacon", "MO-fries"], note: "one no onion" });
const IPA = line("V-ipa-16", 2);
const send = (call, who, body) => call(who, "POST", "/api/pos/orders", { client_request_id: crid(), ...body });
const count = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).first()).n;

test("normalizeMenu: categories, variations, modifier rules, sold-out and variable-price flags come from Square's catalog shape", () => {
  const m = normalizeMenu(SAMPLE_CATALOG, "EX-LOC");
  const burger = m.items.find((i) => i.name === "Pub Smash Burger");
  assert.equal(burger.category, "Burgers");
  assert.deepEqual(burger.variations.map((v) => [v.name, v.price_cents]), [["Regular", 1500]]);
  const temp = burger.modifier_lists.find((l) => l.name === "Cook temperature");
  assert.deepEqual([temp.selection, temp.min, temp.max], ["single", 1, 1]);
  assert.equal(burger.modifier_lists.find((l) => l.name === "Add-ons").selection, "multiple");
  assert.equal(m.items.find((i) => i.name === "Root Beer (house)").variations[0].sold_out, true);
  assert.equal(m.items.find((i) => i.name === "Market Price Special").variations[0].variable, true);
  assert.ok(m.index.find(([id, v]) => id === "V-ipa-16" && v.category === "Draft Beer"));
  // an item not present at this location is dropped
  const other = normalizeMenu(SAMPLE_CATALOG.map((o) => (o.id === "I-burger" ? { ...o, absent_at_location_ids: ["EX-LOC"] } : o)), "EX-LOC");
  assert.equal(other.items.some((i) => i.name === "Pub Smash Burger"), false);
});

test("ticket names stay parseable by the kitchen: 'Cust 12 · Table 6', max 30 characters", () => {
  assert.equal(ticketName("12", "6"), "Cust 12 · Table 6");
  assert.equal(ticketName("Pat", "B2"), "Pat · Table B2");
  assert.equal(ticketName("", "6"), "Table 6");
  assert.equal(ticketName("A very long guest name that overflows", "12").length <= 30, true);
  assert.match(ticketName("A very long guest name that overflows", "12"), /Table 12$/);
});

test("default routing comes from Square categories: beer/cocktail/wine -> bar, food -> kitchen, merch -> Square only, unknown -> kitchen", () => {
  const ctx = { foodCategories: DEFAULT_FOOD_CATEGORIES, types: [{ categories: ["Draft Beer", "Cocktails", "Wine", "Non-Alcoholic"] }] };
  assert.equal(defaultRoute("Burgers", ctx), "food");
  assert.equal(defaultRoute("Draft Beer", ctx), "drink");
  assert.equal(defaultRoute("Non-Alcoholic", ctx), "drink");
  assert.equal(defaultRoute("Merch", ctx), "none");
  assert.equal(defaultRoute("Pizza Night", ctx), "food");
});

test("one send with food and drinks: ONE Square order, food on the kitchen screen only, drinks on the Bar screen only", async () => {
  const { db, call, calls } = await setup({ live: true });
  const r = await send(call, "sam", { tab_name: "Pat", table: "6", items: [BURGER, IPA, line("V-wings10", 1, { modifier_ids: ["MO-bbq"] })] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.routed, { kitchen: 3, bar: 2, none: 0 });
  assert.equal(r.body.tab.name, "Pat · Table 6");
  const created = calls.filter(([m, p]) => m === "POST" && p === "/v2/orders");
  assert.equal(created.length, 1);
  const sent = created[0][2].order;
  assert.equal(sent.state, "OPEN");
  assert.equal(sent.ticket_name, "Pat · Table 6");
  assert.equal(sent.line_items.length, 3);
  assert.deepEqual(sent.line_items[0].modifiers.map((m) => m.catalog_object_id), ["MO-med", "MO-bacon", "MO-fries"]);
  assert.equal(sent.metadata.server, "Sam Server");
  // kitchen: food lines only
  const k = await db.prepare("SELECT * FROM kitchen_tickets WHERE order_id = ?").bind(r.body.tab.order_id).first();
  assert.equal(k.server_name, "Sam Server"); assert.equal(k.table_label, "Table 6"); assert.equal(k.is_example, 0);
  const kItems = (await db.prepare("SELECT name, quantity, note, modifiers FROM kitchen_ticket_items WHERE order_id = ? ORDER BY position").bind(r.body.tab.order_id).all()).results;
  assert.deepEqual(kItems.map((i) => i.name), ["Pub Smash Burger", "Wings"]);
  assert.equal(kItems[0].note, "one no onion");
  assert.deepEqual(JSON.parse(kItems[0].modifiers), ["Medium", "Add bacon", "Fries"]);
  // bar: drink lines only
  const bar = (await call("bar", "GET", "/api/pos/bar")).body;
  assert.equal(bar.open.length, 1);
  assert.deepEqual(bar.open[0].items.map((i) => [i.name, i.quantity, i.variation]), [["House IPA", 2, "16 oz pint"]]);
  assert.equal(bar.open[0].table, "6");
  // the existing drink check-in timer picked up the same drinks, attributed to the server
  const round = await db.prepare("SELECT server_name FROM drink_rounds WHERE order_id = ?").bind(r.body.tab.order_id).first();
  assert.equal(round.server_name, "Sam Server");
});

test("drink-only orders make no kitchen ticket; food-only orders make no bar ticket", async () => {
  const { db, call } = await setup({ live: true });
  const d = await send(call, "sam", { table: "3", items: [IPA] });
  assert.equal(d.status, 200);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM kitchen_tickets WHERE order_id = ?", d.body.tab.order_id), 0);
  assert.equal(d.body.ticket_no, null);
  const f = await send(call, "sam", { table: "4", items: [line("V-fries")] });
  assert.equal(await count(db, "SELECT COUNT(*) n FROM bar_tickets WHERE order_id = ?", f.body.tab.order_id), 0);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM kitchen_tickets WHERE order_id = ?", f.body.tab.order_id), 1);
});

test("no double tickets: a retry with the same key, and Square's own webhook for the same order, change nothing", async () => {
  const { db, env, call, calls } = await setup({ live: true });
  const body = { client_request_id: crid(), tab_name: "Dup", table: "9", items: [BURGER, IPA] };
  const a = await call("sam", "POST", "/api/pos/orders", body);
  const b = await call("sam", "POST", "/api/pos/orders", body);   // double tap / flaky network retry
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(b.body.duplicate, true);
  assert.equal(b.body.tab.order_id, a.body.tab.order_id);
  assert.equal(calls.filter(([m, p]) => m === "POST" && p === "/v2/orders").length, 1);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM pos_tabs"), 1);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM bar_tickets"), 1);
  // Square's webhook for the order the app just created: same order id -> same ticket, server not taken over
  const orderId = a.body.tab.order_id;
  await db.prepare("UPDATE kitchen_ticket_items SET done_at = datetime('now') WHERE order_id = ? AND position = 0").bind(orderId).run();
  const evt = JSON.stringify({ type: "order.created", data: { id: orderId, object: { order_created: { order_id: orderId } } } });
  const url = `${ORIGIN}/api/square/webhook`;
  const hook = await worker.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-square-hmacsha256-signature": await squareSignature(url, evt, KEY) }, body: evt }), env);
  assert.equal(hook.status, 200, await hook.clone().text());
  assert.equal(await count(db, "SELECT COUNT(*) n FROM kitchen_tickets"), 1);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM kitchen_ticket_items WHERE order_id = ?", orderId), 1);
  assert.ok((await db.prepare("SELECT done_at FROM kitchen_ticket_items WHERE order_id = ?").bind(orderId).first()).done_at, "check marks survive the webhook");
  assert.equal((await db.prepare("SELECT server_name FROM kitchen_tickets WHERE order_id = ?").bind(orderId).first()).server_name, "Sam Server");
  assert.equal(await count(db, "SELECT COUNT(*) n FROM drink_rounds WHERE order_id = ?", orderId), 1);
});

test("a second round on the same tab updates the same Square order and brings a picked-up ticket back to the board", async () => {
  const { db, call, calls } = await setup({ live: true });
  const a = await send(call, "sam", { tab_name: "Pat", table: "6", items: [BURGER] });
  await db.prepare("UPDATE kitchen_tickets SET status = 'picked_up', picked_up_at = datetime('now') WHERE order_id = ?").bind(a.body.tab.order_id).run();
  await db.prepare("UPDATE kitchen_ticket_items SET done_at = datetime('now') WHERE order_id = ?").bind(a.body.tab.order_id).run();
  const b = await send(call, "sam", { tab_id: a.body.tab.id, items: [line("V-caesar"), IPA] });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.tab.id, a.body.tab.id); assert.equal(b.body.tab.rounds, 2);
  assert.equal(calls.filter(([m, p]) => m === "POST" && p === "/v2/orders").length, 1);
  const put = calls.find(([m]) => m === "PUT")[2];
  assert.equal(put.order.version, 1); assert.equal(put.order.line_items[0].uid, "r2-0");
  const k = await db.prepare("SELECT status FROM kitchen_tickets WHERE order_id = ?").bind(a.body.tab.order_id).first();
  assert.equal(k.status, "open");
  const items = (await db.prepare("SELECT name, done_at FROM kitchen_ticket_items WHERE order_id = ? ORDER BY position").bind(a.body.tab.order_id).all()).results;
  assert.deepEqual(items.map((i) => [i.name, !!i.done_at]), [["Pub Smash Burger", true], ["Caesar Salad", false]]);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM bar_tickets WHERE tab_id = ?", a.body.tab.id), 1);
  // someone else's tab is off limits to another server, open to a manager
  const amy = await send(call, "amy", { tab_id: a.body.tab.id, items: [line("V-fries")] });
  assert.equal(amy.status, 403);
  assert.equal((await send(call, "admin", { tab_id: a.body.tab.id, items: [line("V-fries")] })).status, 200);
});

test("if Square changed the order meanwhile (version conflict), the app re-reads it and retries once", async () => {
  const { db, call, calls } = await setup({ live: true });
  const a = await send(call, "sam", { table: "6", items: [BURGER] });
  const o = JSON.parse((await db.prepare("SELECT order_json FROM pos_tabs WHERE id = ?").bind(a.body.tab.id).first()).order_json);
  await db.prepare("UPDATE pos_tabs SET order_json = ? WHERE id = ?").bind(JSON.stringify({ ...o, version: 5 }), a.body.tab.id).run(); // Square is already at v5; we think v1
  const b = await send(call, "sam", { tab_id: a.body.tab.id, items: [line("V-fries")] });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.deepEqual(calls.filter(([m]) => m === "PUT").map(([, , x]) => x.order.version), [1, 5]);
});

test("when Square says no, nothing reaches the kitchen or the bar, and the same tap can be retried safely", async () => {
  const fail = { value: true };
  const { db, call } = await setup({ live: true, failOrders: fail });
  const body = { client_request_id: crid(), table: "2", items: [BURGER, IPA] };
  const r = await call("sam", "POST", "/api/pos/orders", body);
  assert.equal(r.status, 502);
  assert.match(r.body.error, /Nothing was sent to the kitchen or bar/);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM kitchen_tickets"), 0);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM bar_tickets"), 0);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM pos_tabs"), 0);
  fail.value = false;
  const again = await call("sam", "POST", "/api/pos/orders", body);
  assert.equal(again.status, 200);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM kitchen_tickets"), 1);
});

test("order rules: required choices, limits, sold out, no-price items, hidden categories, tab or table required", async () => {
  const { call } = await setup({ live: true });
  const bad = async (items, msg, status = 400, extra = { table: "1" }) => { const r = await send(call, "sam", { ...extra, items }); assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, msg); };
  await bad([line("V-burger", 1, { modifier_ids: ["MO-fries"] })], /Cook temperature/);              // required choice missing
  await bad([line("V-burger", 1, { modifier_ids: ["MO-med", "MO-rare-nope", "MO-fries"] })], /options isn't available/);
  await bad([line("V-wings10", 1, { modifier_ids: ["MO-bbq", "MO-buffalo"] })], /allows up to 1/);   // too many
  await bad([line("V-ipa-16", 0)], /quantity/);
  await bad([line("V-ipa-16", 99)], /quantity/);
  await bad([line("V-root")], /sold out/, 409);
  await bad([line("V-market")], /no fixed price/);
  await bad([line("V-nope")], /isn't on the menu/);
  await bad([], /at least one item/);
  await bad([IPA], /table number or a name/, 400, {});
  await bad([IPA], /Table should be a number/, 400, { table: "the patio" });
  const many = Array.from({ length: 41 }, () => IPA);
  await bad(many, /max 40/);
  // a manager hides a whole category: it can't be ordered even by an old screen
  await call("admin", "PUT", "/api/pos/config", { hidden_categories: ["Wine"] });
  await bad([line("V-cab-gl")], /isn't on the menu/);
  const menu = (await call("sam", "GET", "/api/pos/menu")).body;
  assert.equal(menu.items.some((i) => i.category === "Wine"), false);
});

test("manager override: moving a category to Bar or Kitchen changes the routing everywhere, including the kitchen's own food list", async () => {
  const { db, call } = await setup({ live: true });
  let cfg = (await call("admin", "GET", "/api/pos/config")).body;
  assert.deepEqual(cfg.categories.filter((c) => c.route === "drink").map((c) => c.name).sort(), ["Cocktails", "Draft Beer", "Non-Alcoholic", "Wine"]);
  assert.equal(cfg.categories.find((c) => c.name === "Merch").route, "none");
  // Sides -> Bar (silly, but proves the override wins), Wine -> Kitchen
  cfg = (await call("admin", "PUT", "/api/pos/config", { routes: { Sides: "drink", Wine: "food" } })).body;
  assert.equal(cfg.categories.find((c) => c.name === "Sides").overridden, true);
  const r = await send(call, "sam", { table: "8", items: [line("V-fries"), line("V-cab-gl")] });
  assert.deepEqual(r.body.routed, { kitchen: 1, bar: 1, none: 0 });
  assert.deepEqual((await db.prepare("SELECT name FROM kitchen_ticket_items WHERE order_id = ?").bind(r.body.tab.order_id).all()).results.map((i) => i.name), ["House Cabernet"]);
  assert.deepEqual((await call("bar", "GET", "/api/pos/bar")).body.open[0].items.map((i) => i.name), ["Basket of Fries"]);
  // "default" clears the override
  cfg = (await call("admin", "PUT", "/api/pos/config", { routes: { Sides: "default", Wine: "default" } })).body;
  assert.equal(cfg.categories.find((c) => c.name === "Sides").route, "food");
  // Square-only items (merch) are sent to Square and nowhere else
  const m = await send(call, "sam", { table: "8", items: [line("V-shirt-l")] });
  assert.deepEqual(m.body.routed, { kitchen: 0, bar: 0, none: 1 });
  assert.equal(await count(db, "SELECT COUNT(*) n FROM kitchen_tickets WHERE order_id = ?", m.body.tab.order_id), 0);
});

test("the bartender works the Bar screen: tick drinks, ticket closes itself; servers see drink and food progress on their tab", async () => {
  const { call } = await setup({ live: true });
  const r = await send(call, "sam", { tab_name: "Pat", table: "6", items: [line("V-fries"), line("V-ipa-16", 1), line("V-oldf", 1)] });
  let tabs = (await call("sam", "GET", "/api/pos/tabs")).body.tabs;
  assert.deepEqual(tabs[0].items.map((i) => [i.name, i.route, i.state]), [["Basket of Fries", "food", "cooking"], ["House IPA", "drink", "making"], ["Oak & Gravel Old Fashioned", "drink", "making"]]);
  const bar = (await call("bar", "GET", "/api/pos/bar")).body.open[0];
  assert.equal((await call("bar", "POST", `/api/pos/bar/${bar.id}/items/${bar.items[0].uid}`, { done: true })).body.closed, false);
  assert.equal((await call("bar", "POST", `/api/pos/bar/${bar.id}/items/${bar.items[1].uid}`, { done: true })).body.closed, true);
  assert.equal((await call("bar", "GET", "/api/pos/bar")).body.open.length, 0);
  tabs = (await call("sam", "GET", "/api/pos/tabs")).body.tabs;
  assert.deepEqual(tabs[0].items.map((i) => i.state), ["cooking", "done", "done"]);
  assert.equal(r.body.tab.id, tabs[0].id);
});

test("permissions: servers and managers order, bartenders only see the Bar screen, cooks and signed-out visitors get nothing, and it is off until a manager turns it on", async () => {
  const { call } = await setup({ live: true });
  const items = [IPA];
  assert.equal((await call("cook", "GET", "/api/pos/menu")).status, 403);
  assert.equal((await send(call, "cook", { table: "1", items })).status, 403);
  assert.equal((await send(call, "bar", { table: "1", items })).status, 403);          // bartender can't place orders
  assert.equal((await call("bar", "GET", "/api/pos/bar")).status, 200);
  assert.equal((await call("sam", "GET", "/api/pos/bar")).status, 403);                // server can't work the Bar screen
  assert.equal((await call("cook", "GET", "/api/pos/bar")).status, 403);
  assert.equal((await call(null, "GET", "/api/pos/menu")).status, 401);
  assert.equal((await call(null, "POST", "/api/pos/orders", {})).status, 401);
  assert.equal((await call("sam", "PUT", "/api/pos/config", { enabled: false })).status, 403);
  assert.equal((await call("sam", "POST", "/api/pos/tabs/1/cancel")).status, 403);
  assert.equal((await send(call, "admin", { table: "1", items })).status, 200);
  await call("admin", "PUT", "/api/pos/config", { enabled: false });
  assert.equal((await send(call, "sam", { table: "1", items })).status, 409);
  const a = (await call("sam", "GET", "/api/pos/access")).body;
  assert.deepEqual([a.server, a.enabled, a.can_order], [true, false, false]);
});

test("servers see only their own tabs; managers can see all; a manager can cancel a tab, which closes the kitchen and bar tickets", async () => {
  const { db, call, calls } = await setup({ live: true });
  const a = await send(call, "sam", { table: "1", items: [BURGER, IPA] });
  await send(call, "amy", { table: "2", items: [line("V-fries")] });
  assert.equal((await call("sam", "GET", "/api/pos/tabs")).body.tabs.length, 1);
  assert.equal((await call("amy", "GET", "/api/pos/tabs?all=1")).body.tabs.length, 1);  // ?all is for managers only
  assert.equal((await call("admin", "GET", "/api/pos/tabs?all=1")).body.tabs.length, 2);
  assert.equal((await call("admin", "POST", `/api/pos/tabs/${a.body.tab.id}/cancel`)).status, 200);
  assert.equal(calls.filter(([m]) => m === "PUT").pop()[2].order.state, "CANCELED");
  assert.equal((await db.prepare("SELECT status FROM kitchen_tickets WHERE order_id = ?").bind(a.body.tab.order_id).first()).status, "canceled");
  assert.equal((await call("bar", "GET", "/api/pos/bar")).body.open.length, 0);
  assert.equal((await call("sam", "GET", "/api/pos/tabs")).body.tabs.length, 0);
  assert.equal((await send(call, "sam", { tab_id: a.body.tab.id, items: [line("V-fries")] })).status, 409);
});

test("a tab that is paid or closed in Square drops off the server's list, and can't take more items", async () => {
  const { db, call } = await setup({ live: true });
  const a = await send(call, "sam", { table: "1", items: [line("V-fries")] });
  await db.prepare("UPDATE kitchen_tickets SET square_state = 'COMPLETED' WHERE order_id = ?").bind(a.body.tab.order_id).run();
  assert.equal((await call("sam", "GET", "/api/pos/tabs")).body.tabs.length, 0);
  assert.equal((await send(call, "sam", { tab_id: a.body.tab.id, items: [line("V-fries")] })).status, 409);
});

test("Square not connected (example mode): the whole flow works on the sample menu, every ticket is labeled as an example, and nothing touches Square", async () => {
  const { db, call } = await setup({ live: false });
  const menu = (await call("sam", "GET", "/api/pos/menu")).body;
  assert.equal(menu.example, true);
  assert.ok(menu.items.length > 20);
  const r = await send(call, "sam", { tab_name: "Pat", table: "6", items: [BURGER, IPA] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.example, true);
  assert.equal((await db.prepare("SELECT is_example FROM kitchen_tickets WHERE order_id = ?").bind(r.body.tab.order_id).first()).is_example, 1);
  assert.equal((await call("bar", "GET", "/api/pos/bar")).body.open[0].example, true);
  // the kitchen board's first load seeds its example orders without wiping this ticket
  const dev = (await call("admin", "POST", "/api/devices", { kind: "kitchen", name: "k" })).body;
  assert.ok(dev.pairing.code);
  assert.ok(await count(db, "SELECT COUNT(*) n FROM kitchen_tickets WHERE order_id = ?", r.body.tab.order_id));
});

test("the menu is cached in D1, refreshed on demand by a manager only, and a failed refresh falls back to the last good copy", async () => {
  const { db, env, call, calls } = await setup({ live: true });
  await call("sam", "GET", "/api/pos/menu");
  await call("sam", "GET", "/api/pos/menu");
  assert.equal(calls.filter(([, p]) => p.startsWith("/v2/catalog/list")).length, 1);
  await call("sam", "GET", "/api/pos/menu?refresh=1");                                     // a server can't force a refresh
  assert.equal(calls.filter(([, p]) => p.startsWith("/v2/catalog/list")).length, 1);
  await call("admin", "GET", "/api/pos/menu?refresh=1");
  assert.equal(calls.filter(([, p]) => p.startsWith("/v2/catalog/list")).length, 2);
  const real = env.SQUARE_CALL;
  env.SQUARE_CALL = async (m, p, b) => { if (p.startsWith("/v2/catalog/list") || p === "/v2/locations") throw new Error("Square is down"); return real(m, p, b); };
  const m = (await call("admin", "GET", "/api/pos/menu?refresh=1")).body;
  assert.equal(m.stale, true); assert.match(m.warning, /from earlier/);
  assert.ok(m.items.length > 20);
  assert.equal((await db.prepare("SELECT source FROM pos_menu").first()).source, "square");
});

test("connecting Square asks for the order-writing permission only when POS_ORDERING is on", async () => {
  const { squareAuthorizeUrl, SQUARE_SCOPES } = await import("../src/integrations/square.js");
  const env = { SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "id", SQUARE_CLIENT_SECRET: "s", APP_BASE_URL: ORIGIN };
  assert.equal(new URL(squareAuthorizeUrl(env, "x")).searchParams.get("scope").includes("ORDERS_WRITE"), false);
  assert.equal(new URL(squareAuthorizeUrl({ ...env, POS_ORDERING: "1" }, "x")).searchParams.get("scope").includes("ORDERS_WRITE"), true);
  assert.equal(SQUARE_SCOPES.includes("ORDERS_WRITE"), false);
});
