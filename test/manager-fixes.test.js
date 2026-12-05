// Manager actions added for the owner guide: turn a login back on, and put a mistaken "Picked up" order back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { saveTicket } from "../src/kitchen.js";
import { ticketFromOrder, DEFAULT_FOOD_CATEGORIES } from "../src/integrations/square-orders.js";

const ORIGIN = "https://app.test";
async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), admin2: await mk("m@x.com", "Michelle", "admin"), staff: await mk("s@x.com", "Sam Server", "employee"), staff2: await mk("t@x.com", "Taylor", "employee") };
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const cookie = who && typeof who === "object" ? `gc_device=${who.token}` : who ? `gc_session=${tok[who]}` : "";
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body, set: res.headers.get("set-cookie") || "" };
  };
  const device = async (kind) => {
    const made = await call("admin", "POST", "/api/devices", { kind, name: `${kind} iPad` });
    const paired = await call(null, "POST", "/api/device/pair", { code: made.body.pairing.code });
    return { token: /gc_device=([^;]+)/.exec(paired.set)[1] };
  };
  return { db, env, ids, call, device };
}

test("Turn login back on: managers only, brings a turned-off login back, and the old sessions stay gone", async () => {
  const { db, ids, call } = await setup();
  assert.equal((await call("admin", "POST", `/api/users/${ids.staff}/disable`)).status, 200);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id = ?").bind(ids.staff).first()).n, 0);
  assert.equal((await call("staff", "GET", "/api/me")).body.user, null);
  // employees and signed-out visitors can't do it
  assert.equal((await call("staff2", "POST", `/api/users/${ids.staff}/enable`)).status, 403);
  assert.equal((await call(null, "POST", `/api/users/${ids.staff}/enable`)).status, 401);
  assert.equal((await db.prepare("SELECT disabled FROM users WHERE id = ?").bind(ids.staff).first()).disabled, 1);
  // either manager can turn it back on
  assert.equal((await call("admin2", "POST", `/api/users/${ids.staff}/enable`)).status, 200);
  assert.equal((await db.prepare("SELECT disabled FROM users WHERE id = ?").bind(ids.staff).first()).disabled, 0);
  assert.equal((await call("staff", "GET", "/api/me")).body.user, null, "turning a login on does not revive the old session");
  const list = (await call("admin", "GET", "/api/users")).body.users.find((u) => u.id === ids.staff);
  assert.equal(list.disabled, 0);
  // already on, or unknown
  assert.equal((await call("admin", "POST", `/api/users/${ids.staff}/enable`)).status, 409);
  assert.equal((await call("admin", "POST", "/api/users/9999/enable")).status, 404);
});

const CAT = new Map([["V-burger", { item: "Burger", category: "Kitchen" }]]);
const order = (id, no) => ticketFromOrder({ id, location_id: "L1", state: "OPEN", version: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ticket_name: `Cust ${no}`, line_items: [{ uid: "a", catalog_object_id: "V-burger", name: "Burger", quantity: "1" }] }, { catalog: CAT, foodCategories: DEFAULT_FOOD_CATEGORIES, server: { id: "TM1", name: "Sam Patel" } });

test("Undo picked up: managers only; the order returns to the Server iPad's Ready list with its marks", async () => {
  const { env, call, device } = await setup();
  const kit = await device("kitchen"), srv = await device("server");
  await saveTicket(env, order("P1", 41));
  await call(kit, "POST", "/api/kitchen/tickets/P1/items/a", { done: true });
  await call(kit, "POST", "/api/kitchen/tickets/P1/ready", {});
  assert.equal((await call("admin", "POST", "/api/kitchen/tickets/P1/undo-picked-up")).status, 409, "not picked up yet");
  assert.equal((await call(srv, "POST", "/api/server/tickets/P1/picked-up", {})).status, 200);
  assert.equal((await call(srv, "GET", "/api/server/board")).body.tickets.length, 0);
  // the manager's list shows it
  const recent = (await call("admin", "GET", "/api/kitchen/picked-up")).body.orders;
  assert.deepEqual(recent.map((o) => [o.id, o.customer_no]), [["P1", "41"]]);
  // not available to employees, the iPads, or signed-out visitors
  for (const who of ["staff", srv, kit, null]) {
    assert.ok([401, 403].includes((await call(who, "POST", "/api/kitchen/tickets/P1/undo-picked-up")).status));
    assert.ok([401, 403].includes((await call(who, "GET", "/api/kitchen/picked-up")).status));
  }
  assert.equal((await call("admin", "POST", "/api/kitchen/tickets/P1/undo-picked-up")).status, 200);
  const sb = (await call(srv, "GET", "/api/server/board")).body;
  assert.deepEqual(sb.tickets.map((t) => [t.id, t.items.every((i) => i.done)]), [["P1", true]]);
  assert.equal((await call("admin", "GET", "/api/kitchen/picked-up")).body.orders.length, 0);
  // it can be picked up again, and a second undo is refused once it is back
  assert.equal((await call("admin", "POST", "/api/kitchen/tickets/P1/undo-picked-up")).status, 409);
  assert.equal((await call(srv, "POST", "/api/server/tickets/P1/picked-up", {})).status, 200);
  assert.equal((await call("admin", "POST", "/api/kitchen/tickets/NOPE/undo-picked-up")).status, 404);
});
