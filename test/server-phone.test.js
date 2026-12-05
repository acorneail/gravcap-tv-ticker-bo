import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { phoneStage } from "../src/server-tickets.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Patel", "employee"), avery: await mk("avery@x.com", "Avery Kim", "employee"), newbie: await mk("new@x.com", "Nia New", "employee"), cook: await mk("cook@x.com", "Cy Cook", "employee"), bar: await mk("bar@x.com", "Bea Bartender", "employee") };
  const grant = (id, g) => db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, g).run();
  await grant(ids.sam, "server"); await grant(ids.avery, "server"); await grant(ids.newbie, "server"); await grant(ids.cook, "cook"); await grant(ids.bar, "bartender");
  for (const [id, name] of [["EX-TM-sam", "Sam Patel"], ["EX-TM-avery", "Avery Kim"], ["EX-TM-maya", "Maya Chen"]]) await db.prepare("INSERT INTO team_members (id, name, job_title, status, is_example) VALUES (?, ?, 'Server', 'ACTIVE', 1)").bind(id, name).run();
  await db.prepare("UPDATE users SET square_team_member_id = 'EX-TM-sam' WHERE id = ?").bind(ids.sam).run();
  await db.prepare("UPDATE users SET square_team_member_id = 'EX-TM-avery' WHERE id = ?").bind(ids.avery).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const cookie = who && typeof who === "object" ? `gc_device=${who.token}` : who ? `gc_session=${tok[who]}` : "";
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  const device = async (kind) => {
    const made = await call("admin", "POST", "/api/devices", { kind, name: `${kind} iPad` });
    const res = await worker.fetch(new Request(ORIGIN + "/api/device/pair", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ code: made.body.pairing.code }) }), env);
    return { token: /gc_device=([^;]+)/.exec(res.headers.get("set-cookie"))[1] };
  };
  return { db, env, ids, call, device };
}

test("phoneStage: Cooking, Partly ready x/y, Ready", () => {
  assert.deepEqual(phoneStage("open", 0, 3), { stage: "cooking", label: "Cooking" });
  assert.deepEqual(phoneStage("open", 2, 3), { stage: "partial", label: "Partly ready 2/3" });
  assert.deepEqual(phoneStage("open", 3, 3), { stage: "partial", label: "Almost ready" }); // all checked, cook hasn't pressed Ready
  assert.deepEqual(phoneStage("ready", 3, 3), { stage: "ready", label: "Ready" });
});

test("a server sees only their own open tickets, oldest first, with per-item stages that follow the kitchen", async () => {
  const { call, device } = await setup();
  const first = await call("sam", "GET", "/api/my-tickets");
  assert.equal(first.status, 200);
  assert.equal(first.body.read_only, true);
  assert.equal(first.body.example, true);                       // fixture mode: labeled as example data
  assert.equal(first.body.viewing.name, "Sam Patel");
  const mine = first.body.tickets;
  assert.ok(mine.length >= 2);
  assert.ok(mine.every((t) => t.example === true));
  assert.deepEqual(mine.map((t) => t.placed_at), [...mine.map((t) => t.placed_at)].sort());   // oldest first
  assert.ok(mine.every((t) => t.stage === "cooking" && t.label === "Cooking" && t.items.every((i) => i.done === false)));
  assert.equal(JSON.stringify(first.body).includes("Avery Kim"), false); // nobody else's tickets or names leak
  // Avery's tickets are different
  const avery = (await call("avery", "GET", "/api/my-tickets")).body.tickets;
  assert.ok(avery.length >= 1);
  assert.equal(avery.some((t) => mine.some((m) => m.id === t.id)), false);

  // the kitchen ticks one of two items: the phone shows Partly ready 1/2
  const kitchen = await device("kitchen");
  const two = mine.find((t) => t.items.length === 2);
  const tick = await call(kitchen, "POST", `/api/kitchen/tickets/${two.id}/items/${two.items[0].uid}`, {});
  assert.equal(tick.status, 200);
  let now = (await call("sam", "GET", "/api/my-tickets")).body.tickets.find((t) => t.id === two.id);
  assert.equal(now.stage, "partial"); assert.equal(now.label, "Partly ready 1/2");
  assert.deepEqual(now.items.map((i) => i.done), [true, false]);
  assert.equal(JSON.stringify(now).includes("done_by"), false);
  // all items + Ready: shows Ready
  await call(kitchen, "POST", `/api/kitchen/tickets/${two.id}/items/${two.items[1].uid}`, {});
  now = (await call("sam", "GET", "/api/my-tickets")).body.tickets.find((t) => t.id === two.id);
  assert.equal(now.label, "Almost ready"); assert.equal(now.stage, "partial");     // all items checked is not Ready until the cook presses it
  assert.equal((await call(kitchen, "POST", `/api/kitchen/tickets/${two.id}/ready`, {})).status, 200);
  now = (await call("sam", "GET", "/api/my-tickets")).body.tickets.find((t) => t.id === two.id);
  assert.equal(now.stage, "ready"); assert.equal(now.label, "Ready"); assert.ok(now.ready_at);
  // picked up on the server iPad: gone from the phone
  const srv = await device("server");
  assert.equal((await call(srv, "POST", `/api/server/tickets/${two.id}/picked-up`)).status, 200);
  assert.equal((await call("sam", "GET", "/api/my-tickets")).body.tickets.some((t) => t.id === two.id), false);
});

test("strictly read-only: the phone user cannot tick, mark Ready, reopen or mark Picked up (403), and nothing changes", async () => {
  const { call, db } = await setup();
  const t = (await call("sam", "GET", "/api/my-tickets")).body.tickets[0];
  const before = JSON.stringify((await db.prepare("SELECT order_id, status, ready_at, picked_up_at FROM kitchen_tickets ORDER BY order_id").all()).results) + JSON.stringify((await db.prepare("SELECT order_id, uid, done_at FROM kitchen_ticket_items ORDER BY order_id, uid").all()).results);
  const who = "sam";
  assert.equal((await call(who, "POST", `/api/kitchen/tickets/${t.id}/items/${t.items[0].uid}`, {})).status, 403);
  assert.equal((await call(who, "POST", `/api/kitchen/tickets/${t.id}/ready`, {})).status, 403);
  assert.equal((await call(who, "POST", `/api/kitchen/tickets/${t.id}/reopen`, {})).status, 403);
  assert.equal((await call(who, "POST", `/api/server/tickets/${t.id}/picked-up`, {})).status, 403);
  assert.equal((await call(who, "GET", "/api/kitchen/board")).status, 403);
  assert.equal((await call(who, "GET", "/api/server/board")).status, 403);
  assert.equal((await call(who, "POST", "/api/server-links/1", { team_member_id: null })).status, 403);
  // the phone endpoints are GET-only
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await call("sam", m, "/api/my-tickets", {});
    assert.ok([403, 404, 405].includes(r.status), `${m} -> ${r.status}`);
  }
  const after = JSON.stringify((await db.prepare("SELECT order_id, status, ready_at, picked_up_at FROM kitchen_tickets ORDER BY order_id").all()).results) + JSON.stringify((await db.prepare("SELECT order_id, uid, done_at FROM kitchen_ticket_items ORDER BY order_id, uid").all()).results);
  assert.equal(after, before);
});

test("who can open it: servers and managers only; devices and signed-out visitors cannot; a server can't peek at another server", async () => {
  const { call, device, ids } = await setup();
  assert.equal((await call("cook", "GET", "/api/my-tickets")).status, 403);
  assert.equal((await call("bar", "GET", "/api/my-tickets")).status, 403);
  assert.deepEqual((await call("cook", "GET", "/api/my-tickets/access")).body, { allowed: false, admin: false });
  assert.equal((await call("sam", "GET", "/api/my-tickets/access")).body.allowed, true);
  assert.equal((await call(null, "GET", "/api/my-tickets")).status, 401);
  for (const kind of ["kitchen", "server"]) assert.equal((await call(await device(kind), "GET", "/api/my-tickets")).status, 403);
  assert.equal((await call("sam", "GET", `/api/my-tickets?user=${ids.avery}`)).status, 403);
  assert.equal((await call("sam", "GET", `/api/my-tickets?user=${ids.sam}`)).status, 200); // their own id is fine
});

test("managers can view any server's tickets and get a picker; an unlinked server sees how to get linked", async () => {
  const { call, ids } = await setup();
  const picker = await call("admin", "GET", "/api/my-tickets");
  assert.equal(picker.status, 200);
  assert.equal(picker.body.viewing, null);
  assert.deepEqual(picker.body.servers.map((s) => s.name).sort(), ["Avery Kim", "Nia New", "Sam Patel"]);
  const sam = await call("admin", "GET", `/api/my-tickets?user=${ids.sam}`);
  assert.equal(sam.body.viewing.name, "Sam Patel"); assert.equal(sam.body.viewing.self, false); assert.ok(sam.body.tickets.length >= 2);
  const mine = (await call("sam", "GET", "/api/my-tickets")).body.tickets.map((t) => t.id);
  assert.deepEqual(sam.body.tickets.map((t) => t.id), mine);
  // the picker's open counts
  assert.equal(picker.body.servers.find((s) => s.name === "Sam Patel").open_count, sam.body.tickets.length);
  const unlinked = await call("newbie", "GET", "/api/my-tickets");
  assert.equal(unlinked.status, 200); assert.equal(unlinked.body.linked, false); assert.deepEqual(unlinked.body.tickets, []);
});

test("admin mapping between logins and Square team members: link, conflict, unknown, unlink, audit", async () => {
  const { call, ids, db } = await setup();
  const list = await call("admin", "GET", "/api/server-links");
  assert.equal(list.status, 200);
  assert.equal(list.body.users.find((u) => u.id === ids.sam).team_member_name, "Sam Patel");
  assert.ok(list.body.team_members.length >= 3);
  assert.equal((await call("sam", "GET", "/api/server-links")).status, 403);
  // link Nia to Maya (a team member nobody has)
  const ok = await call("admin", "POST", `/api/server-links/${ids.newbie}`, { team_member_id: "EX-TM-maya" });
  assert.equal(ok.status, 200); assert.equal(ok.body.team_member_name, "Maya Chen");
  const nia = await call("newbie", "GET", "/api/my-tickets");
  assert.equal(nia.body.linked, true); assert.ok(nia.body.tickets.length >= 1);
  // one team member, one login
  assert.equal((await call("admin", "POST", `/api/server-links/${ids.avery}`, { team_member_id: "EX-TM-maya" })).status, 409);
  assert.equal((await call("admin", "POST", `/api/server-links/${ids.avery}`, { team_member_id: "NOPE" })).status, 400);
  assert.equal((await call("admin", "POST", "/api/server-links/9999", { team_member_id: null })).status, 404);
  // unlink
  assert.equal((await call("admin", "POST", `/api/server-links/${ids.newbie}`, { team_member_id: null })).status, 200);
  assert.equal((await call("newbie", "GET", "/api/my-tickets")).body.linked, false);
  const actions = (await db.prepare("SELECT action FROM security_audit WHERE action LIKE 'square_%' ORDER BY id").all()).results.map((r) => r.action);
  assert.deepEqual(actions, ["square_link", "square_unlink"]);
});
