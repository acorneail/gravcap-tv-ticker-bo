import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { saveTicket, pollSquare, exampleOrders, loadExampleOrders, exampleCatalog } from "../src/kitchen.js";
import { ticketFromOrder, squareSignature, verifySquareSignature, customerNumber, tableLabel, DEFAULT_FOOD_CATEGORIES } from "../src/integrations/square-orders.js";
import { COOK_RECIPES } from "../src/data/cookSeed.js";
import { diffCook } from "../public/js/shared/cookDiff.js";

const ORIGIN = "https://app.test";
const KEY = "test-signature-key";

async function setup(extraEnv = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, ...extraEnv };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), admin2: await mk("m@x.com", "Michelle", "admin"), cook: await mk("cook@x.com", "Cy Cook", "employee"), cook2: await mk("cook2@x.com", "Cora Cook", "employee"), bar: await mk("bar@x.com", "Bea Bartender", "employee"), server: await mk("srv@x.com", "Sam Server", "employee") };
  const grant = (id, g) => db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, g).run();
  await grant(ids.cook, "cook"); await grant(ids.cook2, "cook"); await grant(ids.bar, "bartender"); await grant(ids.server, "server");
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  // who: a user key, a { device } cookie, or null (signed out)
  const call = async (who, method, path, payload, headers = {}) => {
    const cookie = who && typeof who === "object" ? `gc_device=${who.token}` : who ? `gc_session=${tok[who]}` : "";
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers }, body: payload === undefined ? undefined : typeof payload === "string" ? payload : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body, set: res.headers.get("set-cookie") || "" };
  };
  /** Create a device as the manager and pair it, the way an iPad would. Returns { token, id, code }. */
  const device = async (kind, name = `${kind} iPad`) => {
    const made = await call("admin", "POST", "/api/devices", { kind, name });
    assert.equal(made.status, 201);
    const paired = await call(null, "POST", "/api/device/pair", { code: made.body.pairing.code });
    assert.equal(paired.status, 200, JSON.stringify(paired.body));
    const token = /gc_device=([^;]+)/.exec(paired.set)[1];
    return { token, id: made.body.device.id, code: made.body.pairing.code };
  };
  return { db, env, ids, call, device };
}

const FOOD = (id) => ({ id, location_id: "L1", state: "OPEN", version: 1, created_at: "2026-11-26T15:00:00Z", updated_at: "2026-11-26T15:00:00Z", ticket_name: "Cust 7", line_items: [] });
const CAT = new Map([["V-burger", { item: "Burger", category: "Kitchen" }], ["V-wings", { item: "Wings", category: "Kitchen" }], ["V-ipa", { item: "IPA", category: "Draft Beer" }], ["V-soda", { item: "Soda", category: "Soft Drinks" }]]);
const li = (uid, v, name, extra = {}) => ({ uid, catalog_object_id: v, name, quantity: "1", ...extra });
const mkTicket = (o, extra = {}) => ticketFromOrder({ ...FOOD(o.id), ...o }, { catalog: CAT, foodCategories: DEFAULT_FOOD_CATEGORIES, server: { id: "TM1", name: "Sam Patel" }, ...extra });

// ---------------------------------------------------------------- devices
test("device login: admin creates it, a one-time code pairs the iPad, no password anywhere, code stored hashed", async () => {
  const { db, call } = await setup();
  const made = await call("admin", "POST", "/api/devices", { kind: "kitchen", name: "Kitchen iPad" });
  assert.equal(made.status, 201);
  const { code, url } = made.body.pairing;
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(url, `${ORIGIN}/pair.html#code=${code}`);
  assert.equal(JSON.stringify(made.body).includes("password"), false);
  // only the hash is stored
  const row = await db.prepare("SELECT * FROM devices").first();
  assert.ok(row.pair_hash && !JSON.stringify(row).includes(code.replace("-", "")));
  const paired = await call(null, "POST", "/api/device/pair", { code: code.toLowerCase().replace("-", " ") }); // forgiving about case and spacing
  assert.equal(paired.status, 200);
  assert.match(paired.set, /gc_device=.+HttpOnly.+Secure.+SameSite=Lax.+Max-Age=15552000/);
  assert.equal(paired.body.device.screen, "/kitchen.html");
  // single use
  assert.equal((await call(null, "POST", "/api/device/pair", { code })).status, 400);
  assert.equal((await db.prepare("SELECT pair_hash FROM devices").first()).pair_hash, null);
  const tok = /gc_device=([^;]+)/.exec(paired.set)[1];
  const me = await call({ token: tok }, "GET", "/api/device/me");
  assert.deepEqual([me.body.device.kind, me.body.device.name], ["kitchen", "Kitchen iPad"]);
  assert.equal((await call(null, "GET", "/api/device/me")).body.device, null);
  // devices never appear as users and can't sign in with a password
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM users WHERE email LIKE '%iPad%'").first()).n, 0);
});

test("pairing codes expire, wrong guesses are rate limited, and only managers can create devices", async () => {
  const { db, call, ids } = await setup();
  assert.equal((await call("cook", "POST", "/api/devices", { kind: "kitchen" })).status, 403);
  assert.equal((await call(null, "POST", "/api/devices", { kind: "kitchen" })).status, 401);
  assert.equal((await call("admin", "POST", "/api/devices", { kind: "toaster" })).status, 400);
  const made = await call("admin", "POST", "/api/devices", { kind: "server" });
  await db.prepare("UPDATE devices SET pair_expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
  assert.equal((await call(null, "POST", "/api/device/pair", { code: made.body.pairing.code })).status, 400);   // expired
  assert.equal((await call("admin", "GET", "/api/devices")).body.devices[0].status, "code_expired");
  const fresh = await call("admin", "POST", `/api/devices/${made.body.device.id}/pair-code`);
  assert.equal(fresh.status, 200);
  for (let i = 0; i < 8; i++) assert.equal((await call(null, "POST", "/api/device/pair", { code: "AAAA-BBBB" }, { "cf-connecting-ip": "9.9.9.9" })).status, 400);
  const locked = await call(null, "POST", "/api/device/pair", { code: fresh.body.pairing.code }, { "cf-connecting-ip": "9.9.9.9" });
  assert.equal(locked.status, 429);                                                                              // even the right code, from the guesser
  assert.equal((await call(null, "POST", "/api/device/pair", { code: fresh.body.pairing.code }, { "cf-connecting-ip": "1.1.1.1" })).status, 200);
  void ids;
});

test("each device opens only its own screen: server-side 403 for everything else", async () => {
  const { call, device } = await setup();
  const kit = await device("kitchen"), srv = await device("server"), brew = await device("brew");
  const outside = [["GET", "/api/me/brew-pin"], ["GET", "/api/recipes/books"], ["GET", "/api/recipes?book=drink"], ["GET", "/api/batches"], ["GET", "/api/devices"], ["POST", "/api/devices", { kind: "kitchen" }], ["GET", "/api/users"],
    ["GET", "/api/schedule"], ["GET", "/api/staff"], ["GET", "/api/dashboard"], ["GET", "/api/groups"], ["PUT", "/api/kitchen/config", { warn_min: 3 }], ["POST", "/api/square/sync"], ["GET", "/api/recipe-submissions"], ["GET", "/api/cook-submissions"], ["GET", "/api/cook-audit"]];
  for (const [m, p, b] of outside) for (const d of [kit, srv, brew]) {
    const r = await call(d, m, p, b);
    assert.equal(r.status, 403, `${m} ${p} as ${d.id} -> ${r.status}`);
  }
  // kitchen iPad: its board, ticks, and READ-ONLY cook recipes; not the server board
  assert.equal((await call(kit, "GET", "/api/kitchen/board")).status, 200);
  assert.equal((await call(kit, "GET", "/api/cook-recipes")).status, 200);
  assert.equal((await call(kit, "GET", "/api/server/board")).status, 403);
  assert.equal((await call(kit, "POST", "/api/cook-submissions", { kind: "new", data: {} })).status, 403);
  assert.equal((await call(kit, "POST", "/api/server/tickets/x/picked-up", {})).status, 403);
  // server iPad: its board only
  assert.equal((await call(srv, "GET", "/api/server/board")).status, 200);
  assert.equal((await call(srv, "GET", "/api/kitchen/board")).status, 403);
  assert.equal((await call(srv, "GET", "/api/cook-recipes")).status, 403);
  // brew iPad has no access to the kitchen or server boards (its own screen is /api/kiosk)
  assert.equal((await call(brew, "GET", "/api/kitchen/board")).status, 403);
  assert.equal((await call(brew, "GET", "/api/server/board")).status, 403);
  // a signed-out browser gets 401, an employee gets 403 (these screens are for iPad logins and managers)
  assert.equal((await call(null, "GET", "/api/kitchen/board")).status, 401);
  assert.equal((await call("cook", "GET", "/api/kitchen/board")).status, 403);
  assert.equal((await call("server", "GET", "/api/server/board")).status, 403);
  // managers can look in on both
  assert.equal((await call("admin", "GET", "/api/kitchen/board")).status, 200);
  assert.equal((await call("admin", "GET", "/api/server/board")).status, 200);
});

test("device sessions are long-lived and revocable; revoking signs the iPad out at once; managers keep two-step login", async () => {
  const { db, call, device } = await setup();
  const kit = await device("kitchen");
  assert.equal((await call(kit, "GET", "/api/kitchen/board")).status, 200);
  const s = await db.prepare("SELECT expires_at FROM device_sessions").first();
  assert.ok(Date.parse(s.expires_at) - Date.now() > 170 * 86400000, "about 180 days");
  // sliding: used after a long idle, the expiry moves out again
  await db.prepare("UPDATE device_sessions SET last_seen_at = ?, expires_at = ?").bind(new Date(Date.now() - 3600000).toISOString(), new Date(Date.now() + 10 * 86400000).toISOString()).run();
  await call(kit, "GET", "/api/kitchen/board");
  assert.ok(Date.parse((await db.prepare("SELECT expires_at FROM device_sessions").first()).expires_at) - Date.now() > 170 * 86400000);
  // expired session is refused
  await db.prepare("UPDATE device_sessions SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
  assert.equal((await call(kit, "GET", "/api/kitchen/board")).status, 401);
  const kit2 = await device("kitchen", "Second");
  assert.equal((await call("admin", "POST", `/api/devices/${kit2.id}/revoke`)).status, 200);
  assert.equal((await call(kit2, "GET", "/api/kitchen/board")).status, 401);
  assert.equal((await call("admin", "GET", "/api/devices")).body.devices.find((d) => d.id === kit2.id).status, "revoked");
  assert.equal((await call("admin", "POST", `/api/devices/${kit2.id}/pair-code`)).status, 409);            // a turned-off device can't be re-paired
  assert.equal((await call("admin", "DELETE", `/api/devices/${kit2.id}`)).status, 200);
  // re-pairing replaces the old iPad's session (one iPad per device account)
  const kit3 = await device("kitchen", "Third");
  const code = await call("admin", "POST", `/api/devices/${kit3.id}/pair-code`);
  assert.equal((await call(kit3, "GET", "/api/kitchen/board")).status, 200);
  const repaired = await call(null, "POST", "/api/device/pair", { code: code.body.pairing.code });
  assert.equal(repaired.status, 200);
  assert.equal((await call(kit3, "GET", "/api/kitchen/board")).status, 401);
  // all of it is audited, with no secrets
  const audit = (await db.prepare("SELECT action, detail FROM security_audit WHERE action LIKE 'device_%'").all()).results;
  assert.ok(["device_created", "device_paired", "device_revoked", "device_removed", "device_code_issued"].every((a) => audit.some((x) => x.action === a)));
  assert.ok(!JSON.stringify(audit).includes(code.body.pairing.code));
  // managers still need 2-step: an admin with none set up is held at enrolment
  const id = (await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('n@x.com', 'New Admin', 'admin', 'x')").run()).meta.last_row_id;
  const t = await createSession(db, id);
  const r = await worker.fetch(new Request(ORIGIN + "/api/devices", { headers: { cookie: `gc_session=${t}` } }), { DB: db, ASSETS: { fetch: async () => new Response("a") }, APP_BASE_URL: ORIGIN });
  assert.equal(r.status, 403);
});

// ---------------------------------------------------------------- Square adapter + tickets
test("Square order -> ticket: food only, by category; customer number, name, table and server come through", () => {
  const t = mkTicket({ id: "O1", ticket_name: "Cust 12 · Table 4", line_items: [li("a", "V-burger", "Burger", { quantity: "2", note: "no onion", modifiers: [{ name: "Bacon" }] }), li("b", "V-ipa", "IPA"), li("c", "V-soda", "Soda"), li("d", null, "Open item")] });
  assert.deepEqual(t.items.map((i) => i.name), ["Burger"]);
  assert.equal(t.items[0].quantity, 2); assert.deepEqual(t.items[0].modifiers, ["Bacon"]); assert.equal(t.items[0].note, "no onion");
  assert.deepEqual([t.customer_no, t.table_label, t.server_name], ["12", "Table 4", "Sam Patel"]);
  assert.equal(customerNumber("#33"), "33"); assert.equal(customerNumber("Dana"), null); assert.equal(customerNumber("7"), "7");
  assert.equal(tableLabel("T-9 bar", {}), null); assert.equal(tableLabel("Table 12", {}), "Table 12");
  // recipient name wins for the customer name
  const p = mkTicket({ id: "O2", ticket_name: "Cust 5", fulfillments: [{ type: "PICKUP", pickup_details: { recipient: { display_name: "Pat M." } } }], line_items: [li("a", "V-wings", "Wings")] });
  assert.equal(p.customer_name, "Pat M.");
  // an order with only drinks has nothing for the kitchen
  assert.equal(mkTicket({ id: "O3", line_items: [li("a", "V-ipa", "IPA")] }).items.length, 0);
  // an admin can pick other categories
  assert.equal(mkTicket({ id: "O4", line_items: [li("a", "V-soda", "Soda")] }, { foodCategories: ["Soft Drinks"] }).items.length, 1);
});

test("food filtering: drinks never reach the kitchen board; an admin can change the food categories", async () => {
  const { env, call, device } = await setup();
  const kit = await device("kitchen");
  env.SQUARE_CALL = async () => ({}); // pretend Square is connected so example orders aren't seeded
  assert.equal(await saveTicket(env, mkTicket({ id: "DRINKS", line_items: [li("a", "V-ipa", "IPA"), li("b", "V-soda", "Soda")] })), null);
  await saveTicket(env, mkTicket({ id: "MIXED", line_items: [li("a", "V-burger", "Burger"), li("b", "V-ipa", "IPA")] }));
  const board = (await call(kit, "GET", "/api/kitchen/board")).body;
  assert.deepEqual(board.tickets.map((t) => t.id), ["MIXED"]);
  assert.deepEqual(board.tickets[0].items.map((i) => i.name), ["Burger"]);
  const cfg = (await call("admin", "GET", "/api/kitchen/config")).body;
  assert.deepEqual(cfg.food_categories, DEFAULT_FOOD_CATEGORIES);
  assert.equal((await call("admin", "PUT", "/api/kitchen/config", { food_categories: [] })).status, 400);
  assert.equal((await call("cook", "PUT", "/api/kitchen/config", { food_categories: ["Kitchen"] })).status, 403);
  assert.equal((await call("admin", "PUT", "/api/kitchen/config", { food_categories: ["Kitchen", "Soft Drinks"], warn_min: 5, late_min: 9 })).status, 200);
  assert.equal((await call("admin", "PUT", "/api/kitchen/config", { warn_min: 9, late_min: 5 })).status, 400);
  const board2 = (await call(kit, "GET", "/api/kitchen/board")).body;
  assert.deepEqual([board2.warn_min, board2.late_min], [5, 9]);
});

test("oldest orders are at the top of the kitchen board, whatever order they arrived in", async () => {
  const { env, call, device } = await setup();
  env.SQUARE_CALL = async () => ({});
  const kit = await device("kitchen");
  const at = (min) => new Date(Date.now() - min * 60000).toISOString();
  for (const [id, min] of [["MID", 6], ["NEW", 1], ["OLD", 21], ["OLDER-TIE-A", 11], ["OLDER-TIE-B", 11]]) {
    await saveTicket(env, mkTicket({ id, created_at: at(min), updated_at: at(min), line_items: [li("a", "V-burger", "Burger")] }));
  }
  const ids = (await call(kit, "GET", "/api/kitchen/board")).body.tickets.map((t) => t.id);
  assert.equal(ids[0], "OLD"); assert.equal(ids.at(-1), "NEW"); assert.equal(ids.length, 5);
  assert.ok(ids.indexOf("MID") > ids.indexOf("OLDER-TIE-B"));
  // order numbers run in arrival order for the business day
  const nums = (await call(kit, "GET", "/api/kitchen/board")).body.tickets.map((t) => t.order_no).sort((a, b) => a - b);
  assert.deepEqual(nums, [1, 2, 3, 4, 5]);
});

test("ticket flow: tick items (who's on), Ready only when all are ticked, server sees it oldest-ready-first, Picked up clears it, Undo works", async () => {
  const { env, db, call, device, ids } = await setup();
  env.SQUARE_CALL = async () => ({});
  const kit = await device("kitchen", "Kitchen iPad"), srv = await device("server", "Server iPad");
  const at = (min) => new Date(Date.now() - min * 60000).toISOString();
  await saveTicket(env, mkTicket({ id: "T-A", created_at: at(9), updated_at: at(9), line_items: [li("a", "V-burger", "Burger"), li("b", "V-wings", "Wings")] }));
  await saveTicket(env, mkTicket({ id: "T-B", created_at: at(4), updated_at: at(4), line_items: [li("a", "V-wings", "Wings")] }));
  const tick = (who, t, uid, body) => call(who, "POST", `/api/kitchen/tickets/${t}/items/${uid}`, body);
  // not ready while an item is unchecked
  assert.equal((await tick(kit, "T-A", "a", { done: true })).status, 200);
  const early = await call(kit, "POST", "/api/kitchen/tickets/T-A/ready", {});
  assert.equal(early.status, 409); assert.match(early.body.error, /1 left/);
  // attribution: default is the iPad's name; the who's-on cook is used when sent; a made-up cook is refused
  assert.equal((await tick(kit, "T-A", "b", { done: true, cook: `u:${ids.cook}` })).status, 200);
  assert.equal((await tick(kit, "T-A", "b", { done: true, cook: "u:99999" })).status, 400);
  let board = (await call(kit, "GET", "/api/kitchen/board")).body;
  const a = board.tickets.find((t) => t.id === "T-A");
  assert.deepEqual(a.items.map((i) => [i.uid, i.done, i.done_by]), [["a", true, "Kitchen iPad"], ["b", true, "Cy Cook"]]);
  assert.deepEqual(board.cooks.map((c) => c.name), ["Cora Cook", "Cy Cook"]);
  // unticking works; ready then goes through
  assert.equal((await tick(kit, "T-A", "a", { done: false })).status, 200);
  assert.equal((await call(kit, "POST", "/api/kitchen/tickets/T-A/ready", {})).status, 409);
  await tick(kit, "T-A", "a", { done: true });
  assert.equal((await call(kit, "POST", "/api/kitchen/tickets/T-A/ready", { cook: `u:${ids.cook2}` })).status, 200);
  board = (await call(kit, "GET", "/api/kitchen/board")).body;
  assert.deepEqual(board.tickets.map((t) => t.id), ["T-B"]); assert.equal(board.ready_count, 1);
  // a ready ticket can't be ticked any more; the server iPad sees it
  assert.equal((await tick(kit, "T-A", "a", { done: false })).status, 409);
  let sb = (await call(srv, "GET", "/api/server/board")).body;
  assert.equal(sb.tickets.length, 1); assert.equal(sb.cooking, 1);
  assert.deepEqual([sb.tickets[0].id, sb.tickets[0].server_name, sb.tickets[0].customer_no, sb.tickets[0].ready_by, sb.tickets[0].table], ["T-A", "Sam Patel", "7", "Cora Cook", null]);
  // second ticket becomes ready LATER, so it sits below the first (oldest ready at the top)
  await tick(kit, "T-B", "a", { done: true });
  await call(kit, "POST", "/api/kitchen/tickets/T-B/ready", {});
  await db.prepare("UPDATE kitchen_tickets SET ready_at = ? WHERE order_id = 'T-A'").bind(at(3)).run();
  sb = (await call(srv, "GET", "/api/server/board")).body;
  assert.deepEqual(sb.tickets.map((t) => t.id), ["T-A", "T-B"]);
  // Undo (reopen) puts T-B back on the kitchen board
  assert.equal((await call(kit, "POST", "/api/kitchen/tickets/T-B/reopen", {})).status, 200);
  assert.deepEqual((await call(kit, "GET", "/api/kitchen/board")).body.tickets.map((t) => t.id), ["T-B"]);
  assert.equal((await call(kit, "POST", "/api/kitchen/tickets/T-B/reopen", {})).status, 409);
  // Picked up: only a Ready ticket, only from the server side; it leaves the board and is recorded
  assert.equal((await call(srv, "POST", "/api/server/tickets/T-B/picked-up", {})).status, 409);
  assert.equal((await call(srv, "POST", "/api/server/tickets/T-A/picked-up", {})).status, 200);
  assert.equal((await call(srv, "GET", "/api/server/board")).body.tickets.length, 0);
  const row = await db.prepare("SELECT status, picked_up_by FROM kitchen_tickets WHERE order_id = 'T-A'").first();
  assert.deepEqual([row.status, row.picked_up_by], ["picked_up", "Server iPad"]);
  assert.equal((await call(srv, "POST", "/api/server/tickets/NOPE/picked-up", {})).status, 404);
  // tickets from a previous day aren't shown forever
  await db.prepare("UPDATE kitchen_tickets SET placed_at = ? WHERE order_id = 'T-B'").bind(new Date(Date.now() - 20 * 3600000).toISOString()).run();
  assert.equal((await call(kit, "GET", "/api/kitchen/board")).body.tickets.length, 0);
});

test("a changed Square order keeps its check marks; a removed item drops off; a new item on a Ready ticket sends it back; cancel removes it", async () => {
  const { env, call, device } = await setup();
  env.SQUARE_CALL = async () => ({});
  const kit = await device("kitchen");
  const base = { id: "UPD", line_items: [li("a", "V-burger", "Burger"), li("b", "V-wings", "Wings")] };
  await saveTicket(env, mkTicket(base));
  await call(kit, "POST", "/api/kitchen/tickets/UPD/items/a", { done: true });
  await saveTicket(env, mkTicket({ ...base, version: 2, line_items: [li("a", "V-burger", "Burger", { note: "well done" }), li("b", "V-wings", "Wings"), li("c", "V-wings", "More wings")] }));
  let t = (await call(kit, "GET", "/api/kitchen/board")).body.tickets[0];
  assert.deepEqual(t.items.map((i) => [i.uid, i.done]), [["a", true], ["b", false], ["c", false]]); assert.equal(t.items[0].note, "well done");
  // stale webhook (older version) is ignored
  await saveTicket(env, mkTicket({ ...base, version: 1, line_items: [li("a", "V-burger", "Burger")] }));
  assert.equal((await call(kit, "GET", "/api/kitchen/board")).body.tickets[0].items.length, 3);
  await saveTicket(env, mkTicket({ ...base, version: 3, line_items: [li("a", "V-burger", "Burger"), li("c", "V-wings", "More wings")] }));
  for (const u of ["a", "c"]) await call(kit, "POST", `/api/kitchen/tickets/UPD/items/${u}`, { done: true });
  assert.equal((await call(kit, "POST", "/api/kitchen/tickets/UPD/ready", {})).status, 200);
  await saveTicket(env, mkTicket({ ...base, version: 4, line_items: [li("a", "V-burger", "Burger"), li("c", "V-wings", "More wings"), li("d", "V-burger", "Late add")] }));
  t = (await call(kit, "GET", "/api/kitchen/board")).body.tickets[0];
  assert.equal(t.id, "UPD"); assert.equal(t.items.find((i) => i.uid === "d").done, false);
  await saveTicket(env, mkTicket({ ...base, version: 5, state: "CANCELED", line_items: [li("a", "V-burger", "Burger")] }));
  assert.equal((await call(kit, "GET", "/api/kitchen/board")).body.tickets.length, 0);
});

test("Square webhook: signature required, order.created/updated fetch the order and make a ticket; polling is the fallback", async () => {
  const orders = { W1: { ...FOOD("W1"), line_items: [li("a", "V-burger", "Burger"), li("b", "V-ipa", "IPA")], tenders: [{ payment_id: "PAY1" }] } };
  const calls = [];
  const fake = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    if (path.startsWith("/v2/catalog/list")) return { objects: [
      { type: "CATEGORY", id: "C-k", category_data: { name: "Kitchen" } }, { type: "CATEGORY", id: "C-b", category_data: { name: "Draft Beer" } },
      { type: "ITEM", id: "I1", item_data: { name: "Burger", reporting_category: { id: "C-k" }, variations: [{ id: "V-burger" }] } },
      { type: "ITEM", id: "I2", item_data: { name: "IPA", reporting_category: { id: "C-b" }, variations: [{ id: "V-ipa" }] } }] };
    if (path.startsWith("/v2/orders/search")) return { orders: Object.values(orders) };
    if (path.startsWith("/v2/orders/")) return { order: orders[decodeURIComponent(path.split("/").pop())] };
    if (path.startsWith("/v2/payments/")) return { payment: { id: "PAY1", team_member_id: "TM-9" } };
    if (path === "/v2/locations") return { locations: [{ id: "L1", status: "ACTIVE" }] };
    if (path.startsWith("/v2/team-members/")) return { team_member: { given_name: "Ava", family_name: "Lee" } };
    throw new Error("unexpected " + path);
  };
  const { env, call, device } = await setup({ SQUARE_CALL: fake, SQUARE_WEBHOOK_SIGNATURE_KEY: KEY });
  const kit = await device("kitchen");
  const body = JSON.stringify({ merchant_id: "M", type: "order.created", event_id: "e1", created_at: new Date().toISOString(), data: { type: "order", id: "W1", object: { order_created: { order_id: "W1", state: "OPEN", version: 1 } } } });
  const url = `${ORIGIN}/api/square/webhook`;
  const hook = (b, sig) => call(null, "POST", "/api/square/webhook", b, { "x-square-hmacsha256-signature": sig ?? "" });
  assert.equal((await hook(body, "bad")).status, 403);
  assert.equal((await hook(body, "")).status, 403);
  assert.equal((await hook(body, await squareSignature(url, body + " ", KEY))).status, 403);   // body changed after signing
  assert.equal((await hook(body, await squareSignature(url, body, "other-key"))).status, 403);
  assert.equal((await hook("not json", await squareSignature(url, "not json", KEY))).status, 400);
  const ok = await hook(body, await squareSignature(url, body, KEY));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const board = (await call(kit, "GET", "/api/kitchen/board")).body;
  assert.equal(board.example, false);
  assert.deepEqual(board.tickets.map((t) => [t.id, t.server_name, t.items.map((i) => i.name)]), [["W1", "Ava Lee", ["Burger"]]]);   // food category from the catalog; server from the payment
  // other event types are acknowledged and ignored
  const other = JSON.stringify({ type: "inventory.count.updated", data: { id: "x" } });
  assert.equal((await hook(other, await squareSignature(url, other, KEY))).body.ignored, "inventory.count.updated");
  // origin is not required for the webhook but is for every other POST
  assert.equal((await worker.fetch(new Request(ORIGIN + "/api/devices", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }), env)).status, 403);
  // no key configured -> 503, never trusts the request
  assert.equal((await worker.fetch(new Request(url, { method: "POST", body }), { ...env, SQUARE_WEBHOOK_SIGNATURE_KEY: "" })).status, 503);
  // polling fallback picks up an order the webhook never delivered, at most once per interval
  orders.P1 = { ...FOOD("P1"), ticket_name: "Cust 8", line_items: [li("a", "V-burger", "Burger")] };
  const polled = await pollSquare(env, { force: true });
  assert.equal(polled.polled, true);
  assert.deepEqual((await call(kit, "GET", "/api/kitchen/board")).body.tickets.map((t) => t.id).sort(), ["P1", "W1"]);
  const before = calls.length;
  assert.equal((await pollSquare(env)).reason, "recent");
  assert.equal(calls.length, before);
});

test("fixture mode: example orders are made up, labeled, and in Square's Order shape; connecting Square removes them", async () => {
  const { env, call, device } = await setup();
  const kit = await device("kitchen");
  const board = (await call(kit, "GET", "/api/kitchen/board")).body;
  assert.equal(board.example, true); assert.equal(board.mode, "fixture");
  assert.ok(board.tickets.length >= 4 && board.tickets.every((t) => t.example));
  const ages = board.tickets.map((t) => (Date.now() - Date.parse(t.placed_at)) / 60000);
  assert.ok(ages.some((m) => m > 15) && ages.some((m) => m < 4), "a spread of ages for the colors");
  assert.ok(board.tickets.flatMap((t) => t.items).every((i) => !/IPA|Pils|Cabernet|Old Fashioned/.test(i.name)), "no drinks");
  assert.ok(board.tickets.every((t) => t.server_name && t.customer_no));
  const shape = exampleOrders()[0];
  assert.ok(shape.id && shape.location_id && shape.state && shape.created_at && Array.isArray(shape.line_items) && shape.line_items[0].catalog_object_id && shape.tenders);
  assert.deepEqual(ticketFromOrder(shape, { catalog: exampleCatalog() }).items.length, 2);
  assert.equal((await call("admin", "POST", "/api/kitchen/examples", { action: "add" })).status, 200);
  assert.equal((await call(kit, "GET", "/api/kitchen/board")).body.tickets.length, board.tickets.length + 1);
  assert.equal((await call("cook", "POST", "/api/kitchen/examples", { action: "add" })).status, 403);
  // Square gets connected: example tickets are dropped on the first real order
  env.SQUARE_CALL = async (m, p) => (p.startsWith("/v2/catalog") ? { objects: [] } : p === "/v2/locations" ? { locations: [{ id: "L", status: "ACTIVE" }] } : { orders: [] });
  assert.equal((await call("admin", "POST", "/api/kitchen/examples", { action: "reset" })).status, 409);
  await pollSquare(env, { force: true });
  const live = (await call(kit, "GET", "/api/kitchen/board")).body;
  assert.equal(live.example, false); assert.equal(live.tickets.length, 0);
  assert.equal(await loadExampleOrders({ ...env, SQUARE_CALL: undefined }) > 0, true);
});

test("signature helper matches Square's documented scheme (HMAC-SHA256 of URL + body, base64)", async () => {
  const sig = await squareSignature("https://example.com/hook", '{"a":1}', "key");
  assert.equal(await verifySquareSignature({ url: "https://example.com/hook", body: '{"a":1}', signature: sig, key: "key" }), true);
  assert.equal(await verifySquareSignature({ url: "https://example.com/hook2", body: '{"a":1}', signature: sig, key: "key" }), false);
  assert.equal(await verifySquareSignature({ url: "u", body: "b", signature: "", key: "key" }), false);
  const { createHmac } = await import("node:crypto");
  assert.equal(sig, createHmac("sha256", "key").update('https://example.com/hook{"a":1}').digest("base64"));
});

// ---------------------------------------------------------------- cook recipes
const cookBody = (o = {}) => ({
  title: "Pretzel Bites", category: "Appetizers", portion: "1 basket", summary: "Soft pretzel bites with beer cheese.",
  ingredients: [{ name: "Pretzel bites", amount: "8 oz" }, { name: "Beer cheese", amount: "2 oz" }],
  method: ["Bake the bites until golden.", "Warm the cheese and serve."], plating: "Basket with a dip cup.",
  food_safety: [{ item: "Hot holding", temp: "135°F (57°C) or hotter", note: "FDA Food Code 3-501.16" }], allergens: ["Wheat, milk"], holding: "Cook to order.", notes: [], ...o
});

test("cook recipe seed: the bar-food starters are there, with FDA Food Code temperatures and the example label", async () => {
  const { call, ids } = await setup();
  const list = (await call("cook", "GET", "/api/cook-recipes")).body;
  const titles = list.recipes.map((r) => r.title);
  for (const must of ["Classic Burger", "Cheeseburger", "Fries", "Onion Rings", "Club Sandwich", "Grilled Cheese", "BLT", "Reuben", "Crispy Chicken Sandwich", "House Salad", "Caesar Salad", "Cobb Salad", "Buffalo Wings"]) assert.ok(titles.includes(must), must);
  assert.ok(titles.filter((t) => /Soup/.test(t)).length >= 2);
  assert.equal(list.recipes.length, COOK_RECIPES.length);
  const burger = (await call("cook", "GET", `/api/cook-recipes/${list.recipes.find((r) => r.title === "Classic Burger").id}`)).body;
  assert.ok(burger.data.food_safety.some((f) => /155°F \(68°C\)/.test(f.temp) && /3-401\.11/.test(f.note)));
  assert.match(burger.data.source.url, /^https:\/\/www\.fda\.gov\/.*FoodCode2022/);
  const chicken = (await call("cook", "GET", `/api/cook-recipes/${list.recipes.find((r) => r.title === "Buffalo Wings").id}`)).body;
  assert.ok(chicken.data.food_safety.some((f) => /165°F \(74°C\)/.test(f.temp)));
  for (const r of COOK_RECIPES) {
    assert.ok(r.method.length >= 3 && r.ingredients.length >= 3 && r.food_safety.length >= 1 && r.allergens.length >= 1, r.title);
    assert.ok(r.food_safety.every((f) => f.item && f.temp && f.note), r.title);
    assert.ok(r.notes.some((n) => /Starter recipe/.test(n)), `${r.title} is labeled as a starter`);
  }
  assert.equal(list.is_admin, false); assert.equal(list.can_suggest, true);
  void ids;
});

test("cook recipe access: cooks and managers read; others 403; devices read only on the Kitchen iPad", async () => {
  const { call, device } = await setup();
  for (const who of ["bar", "server"]) {
    assert.equal((await call(who, "GET", "/api/cook-recipes")).status, 403, who);
    assert.equal((await call(who, "POST", "/api/cook-submissions", { kind: "new", data: cookBody() })).status, 403, who);
  }
  assert.equal((await call(null, "GET", "/api/cook-recipes")).status, 401);
  assert.equal((await call("cook", "GET", "/api/cook-recipes")).status, 200);
  assert.equal((await call("admin", "GET", "/api/cook-recipes")).status, 200);
  const id = (await call("cook", "GET", "/api/cook-recipes")).body.recipes[0].id;
  assert.equal((await call("bar", "GET", `/api/cook-recipes/${id}`)).status, 403);
  // cooks never see versions, the queue or the audit
  for (const p of [`/api/cook-recipes/${id}/versions`, `/api/cook-recipes/${id}/versions/1`, "/api/cook-submissions", "/api/cook-audit"]) assert.equal((await call("cook", "GET", p)).status, 403, p);
  assert.equal((await call("cook", "POST", `/api/cook-submissions/1/decide`, { decision: "approve" })).status, 403);
  // the kitchen iPad reads, but can never write or approve
  const kit = await device("kitchen");
  const viaDevice = await call(kit, "GET", "/api/cook-recipes");
  assert.equal(viaDevice.status, 200); assert.equal(viaDevice.body.can_suggest, false);
  assert.equal((await call(kit, "GET", `/api/cook-recipes/${id}`)).body.can_suggest, false);
  assert.equal((await call(kit, "POST", "/api/cook-submissions", { kind: "new", data: cookBody() })).status, 403);
  assert.equal((await call(kit, "POST", "/api/cook-submissions/1/decide", { decision: "approve" })).status, 403);
});

test("cook recipes: suggest new -> waits -> approve = v1; suggested edit -> diff -> approve = v2, history kept; reject needs a note; all audited", async () => {
  const { db, call, ids } = await setup();
  const sub = await call("cook", "POST", "/api/cook-submissions", { kind: "new", data: cookBody(), note: "From my last job" });
  assert.equal(sub.status, 201); assert.equal(sub.body.status, "pending");
  assert.ok(!(await call("cook2", "GET", "/api/cook-recipes")).body.recipes.some((r) => r.title === "Pretzel Bites"), "invisible until approved");
  assert.equal((await call("admin", "GET", "/api/cook-recipes")).body.pending, 1);
  assert.equal((await call("cook", "GET", "/api/cook-submissions/mine")).body.submissions[0].status, "pending");
  assert.equal((await call("cook2", "GET", "/api/cook-submissions/mine")).body.submissions.length, 0);
  const approved = await call("admin", "POST", `/api/cook-submissions/${sub.body.id}/decide`, { decision: "approve", note: "Welcome to the menu" });
  assert.deepEqual([approved.status, approved.body.version], [200, 1]);
  assert.equal((await call("admin", "POST", `/api/cook-submissions/${sub.body.id}/decide`, { decision: "approve" })).status, 409);   // double click
  const rid = approved.body.recipe_id;
  assert.equal((await call("cook2", "GET", `/api/cook-recipes/${rid}`)).body.title, "Pretzel Bites");
  // suggested edit
  const edit = await call("cook", "POST", "/api/cook-submissions", { kind: "edit", recipe_id: rid, data: cookBody({ method: ["Bake the bites until golden, 6 minutes.", "Warm the cheese and serve."], holding: "Cook to order. Never hold." }), note: "Timing" });
  assert.equal(edit.body.status, "pending");
  assert.equal((await call("cook", "POST", "/api/cook-submissions", { kind: "edit", recipe_id: rid, data: cookBody() })).status, 400);   // no change
  const detail = (await call("admin", "GET", `/api/cook-submissions/${edit.body.id}`)).body;
  assert.ok(detail.diff.some((d) => d.section === "Steps" && d.type === "changed") && detail.diff.some((d) => d.label === "Holding"));
  assert.equal((await call("cook2", "GET", `/api/cook-recipes/${rid}`)).body.version, 1);   // still v1 for everybody
  assert.equal((await call("cook", "POST", `/api/cook-submissions/${edit.body.id}/decide`, { decision: "approve" })).status, 403);
  const v2 = await call("admin2", "POST", `/api/cook-submissions/${edit.body.id}/decide`, { decision: "approve" });
  assert.equal(v2.body.version, 2);
  const hist = (await call("admin", "GET", `/api/cook-recipes/${rid}/versions`)).body.versions;
  assert.deepEqual(hist.map((v) => v.version), [2, 1]); assert.equal(hist[0].approved_by_name, "Michelle");
  assert.ok((await call("admin", "GET", `/api/cook-recipes/${rid}/versions/2`)).body.diff.length >= 2);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM cook_recipe_versions WHERE recipe_id = ?").bind(rid).first()).n, 2);
  // reject needs a note and leaves the recipe alone
  const e2 = await call("cook2", "POST", "/api/cook-submissions", { kind: "edit", recipe_id: rid, data: cookBody({ title: "Pretzel Bites Deluxe" }) });
  assert.equal((await call("admin", "POST", `/api/cook-submissions/${e2.body.id}/decide`, { decision: "reject" })).status, 400);
  assert.equal((await call("admin", "POST", `/api/cook-submissions/${e2.body.id}/decide`, { decision: "reject", note: "Keep the name" })).status, 200);
  assert.equal((await call("cook2", "GET", "/api/cook-submissions/mine")).body.submissions[0].decision_note, "Keep the name");
  assert.equal((await call("cook2", "GET", `/api/cook-recipes/${rid}`)).body.title, "Pretzel Bites");
  // manager edit-then-approve, withdraw, and a manager's own edits publish straight away
  const e3 = await call("cook", "POST", "/api/cook-submissions", { kind: "edit", recipe_id: rid, data: cookBody({ plating: "Boat" }) });
  const w = await call("cook", "POST", `/api/cook-submissions/${e3.body.id}/withdraw`);
  assert.equal(w.status, 200); assert.equal((await call("cook2", "POST", `/api/cook-submissions/${e3.body.id}/withdraw`)).status, 403);
  const direct = await call("admin", "POST", "/api/cook-submissions", { kind: "edit", recipe_id: rid, data: cookBody({ plating: "Skillet" }) });
  assert.deepEqual([direct.body.status, direct.body.version], ["approved", 3]);
  const edited = await call("cook", "POST", "/api/cook-submissions", { kind: "new", data: cookBody({ title: "Loaded Nachos" }) });
  const ed = await call("admin", "POST", `/api/cook-submissions/${edited.body.id}/decide`, { decision: "approve", data: cookBody({ title: "Loaded Nachos", portion: "Sharing plate" }) });
  assert.equal(ed.status, 200);
  assert.equal((await call("admin", "GET", `/api/cook-recipes/${ed.body.recipe_id}/versions`)).body.versions[0].admin_edited, true);
  // validation
  for (const bad of [cookBody({ title: "" }), cookBody({ ingredients: [] }), cookBody({ method: [] }), cookBody({ food_safety: [{ item: "x", temp: "" }] })]) assert.equal((await call("cook", "POST", "/api/cook-submissions", { kind: "new", data: bad })).status, 400);
  const actions = (await call("admin", "GET", "/api/cook-audit")).body.audit.map((a) => a.action);
  for (const a of ["seed", "submit_new", "approve", "submit_edit", "reject", "withdraw", "admin_edit", "approve_edited"]) assert.ok(actions.includes(a), a);
  void ids;
});

test("diffCook reports ingredient, step, food-safety and field changes", () => {
  const a = cookBody(), b = cookBody({ ingredients: [{ name: "Pretzel bites", amount: "10 oz" }, { name: "Mustard", amount: "1 oz" }], food_safety: [{ item: "Hot holding", temp: "140°F", note: "" }], allergens: ["Wheat, milk, mustard"] });
  const d = diffCook(a, b);
  assert.ok(d.some((x) => x.section === "Ingredients" && x.type === "changed" && x.label === "Pretzel bites"));
  assert.ok(d.some((x) => x.section === "Ingredients" && x.type === "added" && x.label === "Mustard") && d.some((x) => x.section === "Ingredients" && x.type === "removed" && x.label === "Beer cheese"));
  assert.ok(d.some((x) => x.section === "Food safety" && x.type === "changed"));
  assert.ok(d.some((x) => x.label === "Allergens"));
  assert.deepEqual(diffCook(a, a), []);
});
