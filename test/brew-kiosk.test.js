import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { sha256 } from "../src/lib/crypto.js";
import { IDLE_MS } from "../src/brew-kiosk.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") } };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = {
    admin: await mk("a@x.com", "Aaron", "admin"), admin2: await mk("m@x.com", "Michelle", "admin"),
    bar: await mk("bar@x.com", "Bea Bartender", "employee"), brew: await mk("brew@x.com", "Bo Brewer", "employee"),
    both: await mk("both@x.com", "Bo Both", "employee"), cook: await mk("cook@x.com", "Cy Cook", "employee"),
    server: await mk("srv@x.com", "Sam Server", "employee"), none: await mk("none@x.com", "Nina New", "employee")
  };
  const grant = (id, ...g) => Promise.all(g.map((x) => db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, x).run()));
  await grant(ids.bar, "bartender"); await grant(ids.brew, "brewer"); await grant(ids.both, "bartender", "brewer");
  await grant(ids.cook, "cook"); await grant(ids.server, "server");
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, {
      method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    }), env);
    let body = null; try { body = await res.json(); } catch { /* no body */ }
    return { status: res.status, body };
  };
  const dev = async (name, kind = "brew") => {
    const id = (await db.prepare("INSERT INTO devices (name, kind, paired_at) VALUES (?, ?, datetime('now'))").bind(name, kind).run()).meta.last_row_id;
    const token = `dev-token-${id}-${Math.random().toString(36).slice(2)}`;
    await db.prepare("INSERT INTO device_sessions (token_hash, device_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), id, new Date(Date.now() + 86400e3).toISOString()).run();
    return { id, token };
  };
  // a request from an iPad: device cookie plus (optionally) the brewer cookie it was given
  const ipad = (device, jar = {}) => async (method, path, payload) => {
    const cookie = [device ? `gc_device=${device.token}` : "", jar.brewer ? `gc_brewer=${jar.brewer}` : ""].filter(Boolean).join("; ");
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    const set = res.headers.get("set-cookie") || "";
    const m = /gc_brewer=([^;]*)/.exec(set);
    if (m) jar.brewer = m[1] || null;
    return { status: res.status, body, set };
  };
  return { db, env, ids, call, dev, ipad };
}



async function withPin(call, who, pin = "2468") { return (await call(who, "PUT", "/api/me/brew-pin", { pin })).status; }
async function ipaId(call) { return (await call("brew", "GET", "/api/recipes?book=brewing")).body.recipes.find((r) => r.slug === "starter-american-ipa").id; }

test("PIN: brewers set their own, only a hash is stored, nobody can read it, managers can only clear", async () => {
  const { call, db, ids } = await setup();
  assert.deepEqual((await call("brew", "GET", "/api/me/brew-pin")).body, { eligible: true, has_pin: false, set_at: null });
  for (const bad of ["12", "1234567", "abcd", "1111", "1234", "4321", "123456", 2468, null, ""]) assert.equal((await call("brew", "PUT", "/api/me/brew-pin", { pin: bad })).status, 400, `rejects ${bad}`);
  assert.equal(await withPin(call, "brew", "2468"), 200);
  const row = await db.prepare("SELECT pin_hash FROM brewer_pins WHERE user_id = ?").bind(ids.brew).first();
  assert.ok(row.pin_hash.startsWith("pbkdf2-sha256$")); assert.ok(!row.pin_hash.includes("2468"));
  const st = (await call("brew", "GET", "/api/me/brew-pin")).body;
  assert.equal(st.has_pin, true); assert.ok(!JSON.stringify(st).includes("2468"));
  // not in the Brewer group: can't have one. Managers can't set anyone's.
  assert.equal(await withPin(call, "bar"), 403); assert.equal(await withPin(call, "cook"), 403);
  assert.equal((await call("admin", "PUT", `/api/users/${ids.brew}/brew-pin`, { pin: "9753" })).status, 404);
  assert.ok(!JSON.stringify((await call("admin", "GET", "/api/groups")).body).includes("2468"));
  assert.equal((await call("admin", "GET", "/api/groups")).body.pins[ids.brew], true);
  // clear: manager only for others, and the brewer must set a new one
  assert.equal((await call("brew", "DELETE", `/api/users/${ids.brew}/brew-pin`)).status, 403);
  assert.equal((await call("admin", "DELETE", `/api/users/${ids.brew}/brew-pin`)).status, 200);
  assert.equal((await call("brew", "GET", "/api/me/brew-pin")).body.has_pin, false);
  const acts = (await db.prepare("SELECT action, detail FROM recipe_audit WHERE action LIKE 'brew_pin%' ORDER BY id").all()).results;
  assert.deepEqual(acts.map((a) => a.action), ["brew_pin_set", "brew_pin_cleared"]);
  assert.ok(!JSON.stringify(acts).includes("2468"));
});

test("kiosk: needs a paired brew device; picker lists Brewer-group people only", async () => {
  const { call, dev, ipad, ids } = await setup();
  await withPin(call, "brew"); 
  const none = ipad(null);
  assert.equal((await none("GET", "/api/kiosk/brewers")).status, 401);
  assert.equal((await none("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" })).status, 401);
  assert.equal((await none("GET", "/api/kiosk/batches")).status, 401);
  // another kind of device (kitchen) can't use the brew screens
  const kitchen = await dev("Kitchen iPad", "kitchen");
  assert.equal((await ipad(kitchen)("GET", "/api/kiosk/brewers")).status, 401);
  // a revoked brew device is shut out
  const brew = await dev("Brew iPad");
  const r = ipad(brew);
  const list = (await r("GET", "/api/kiosk/brewers")).body.brewers;
  assert.deepEqual(list.map((x) => x.name).sort(), ["Bo Both", "Bo Brewer"]);
  assert.equal(list.find((x) => x.name === "Bo Brewer").has_pin, true);
  assert.equal(list.find((x) => x.name === "Bo Both").has_pin, false);
  assert.ok(!JSON.stringify(list).match(/pin_hash|pbkdf2|@/));
  await call("admin", "GET", "/api/me");   // (no-op, keeps manager session alive)
});

test("kiosk sign-in: right PIN works, wrong PIN counts, 5 wrong locks, no PIN / not a brewer refused", async () => {
  const { call, dev, ipad, ids, db } = await setup();
  await withPin(call, "brew", "2468");
  const brew = await dev("Brew iPad"); const r = ipad(brew);
  assert.equal((await r("POST", "/api/kiosk/sign-in", { user_id: ids.both, pin: "2468" })).status, 403);   // no PIN set yet
  assert.equal((await r("POST", "/api/kiosk/sign-in", { user_id: ids.bar, pin: "2468" })).status, 401);    // not a brewer
  assert.equal((await r("POST", "/api/kiosk/sign-in", { user_id: ids.admin, pin: "2468" })).status, 401);  // manager not in the Brewer group
  for (let i = 1; i <= 4; i++) { const w = await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "1357" }); assert.equal(w.status, 401); assert.match(w.body.error, new RegExp(`${5 - i} ${5 - i === 1 ? "try" : "tries"} left`)); }
  const lock = await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "1357" });
  assert.equal(lock.status, 429);
  // locked: even the right PIN is refused until the lock ends
  assert.equal((await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" })).status, 429);
  await db.prepare("UPDATE brewer_pins SET locked_until = ? WHERE user_id = ?").bind(new Date(Date.now() - 1000).toISOString(), ids.brew).run();
  const ok = await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" });
  assert.equal(ok.status, 200); assert.equal(ok.body.brewer.name, "Bo Brewer"); assert.equal(ok.body.idle_seconds, 600); assert.equal(IDLE_MS, 10 * 60 * 1000);
  assert.match(ok.set, /HttpOnly/); assert.match(ok.set, /SameSite=Strict/); assert.match(ok.set, /Path=\/api\/kiosk/);
  assert.ok(!JSON.stringify(ok.body).includes("2468"));
  assert.equal((await r("GET", "/api/kiosk/me")).body.brewer.name, "Bo Brewer");
  const acts = (await db.prepare("SELECT action FROM recipe_audit WHERE action LIKE 'kiosk%' ORDER BY id").all()).results.map((a) => a.action);
  assert.deepEqual(acts, ["kiosk_signin_failed", "kiosk_signin_failed", "kiosk_signin_failed", "kiosk_signin_failed", "kiosk_locked", "kiosk_signin"]);
  assert.ok(!JSON.stringify((await db.prepare("SELECT detail FROM recipe_audit").all()).results).includes("1357"));
});

test("kiosk is confined: a signed-in brewer can only use the batch screens, as an employee", async () => {
  const { call, dev, ipad, ids } = await setup();
  await withPin(call, "brew");
  const brew = await dev("Brew iPad"); const r = ipad(brew);
  assert.equal((await r("GET", "/api/kiosk/batches")).status, 401);   // not signed in yet
  await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" });
  assert.equal((await r("GET", "/api/kiosk/batches")).status, 200);
  const rid = await ipaId(call);
  // the device and brewer cookies open nothing outside /api/kiosk
  for (const [m, p] of [["GET", "/api/recipes?book=brewing"], ["GET", "/api/recipes/books"], ["GET", "/api/batches"], ["GET", "/api/me"], ["GET", "/api/groups"], ["GET", "/api/recipe-submissions"], ["GET", "/api/recipe-audit"], ["POST", "/api/batches"]]) {
    const x = await r(m, p, m === "POST" ? { recipe_id: rid } : undefined);
    assert.ok([401, 403].includes(x.status) || (p === "/api/me" && !x.body.user), `${m} ${p} -> ${x.status}`);
  }
  // a brewer signed in on the iPad is never a manager: no log, no reopen, no early completion
  const made = await r("POST", "/api/kiosk/batches", { recipe_id: rid, vessel: "FV2", brewers: "" });
  assert.equal(made.status, 201); assert.match(made.body.batch_code, /^GC-2026-\d{3}$|^GC-\d{4}-001$/);
  const v = (await r("GET", `/api/kiosk/batches/${made.body.id}`)).body;
  assert.equal(v.is_admin, false); assert.equal(v.log, undefined); assert.equal(v.brewers, "Bo Brewer");
  assert.equal((await r("POST", `/api/kiosk/batches/${made.body.id}/complete`)).status, 409);
  assert.ok([401, 403].includes((await r("POST", `/api/batches/${made.body.id}/reopen`)).status)); // 403 from the device gate
  assert.equal((await r("GET", "/api/kiosk/recipes")).body.recipes.length, 6);
});

test("kiosk: the brewer's name is recorded on the batch and on every tick; the next brewer takes over", async () => {
  const { call, dev, ipad, ids } = await setup();
  await withPin(call, "brew", "2468"); await withPin(call, "both", "8642");
  const brew = await dev("Brew iPad"); const r = ipad(brew);
  const rid = await ipaId(call);
  await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" });
  const made = (await r("POST", "/api/kiosk/batches", { recipe_id: rid, brewers: "Helper Hank" })).body;
  const steps = (await r("GET", `/api/kiosk/batches/${made.id}`)).body.steps;
  const t1 = await r("POST", `/api/kiosk/batches/${made.id}/steps/${steps[0].id}`, { done: true });
  assert.equal(t1.body.checks[steps[0].id].by, "Bo Brewer");
  assert.equal(t1.body.brewers, "Bo Brewer, Helper Hank");
  // switch brewer: sign out, then Bo Both signs in and carries on the same batch
  assert.equal((await r("POST", "/api/kiosk/sign-out", {})).status, 200);
  assert.equal((await r("GET", "/api/kiosk/batches")).status, 401);
  await r("POST", "/api/kiosk/sign-in", { user_id: ids.both, pin: "8642" });
  const t2 = await r("POST", `/api/kiosk/batches/${made.id}/steps/${steps[1].id}`, { done: true });
  assert.equal(t2.body.checks[steps[1].id].by, "Bo Both");
  assert.equal(t2.body.status, "active"); assert.equal(t2.body.done, 2);
  // Bo Both can't undo Bo Brewer's tick (same rule as everywhere)
  assert.equal((await r("POST", `/api/kiosk/batches/${made.id}/steps/${steps[0].id}`, { done: false })).status, 403);
  // a manager sees both names
  const admin = (await call("admin", "GET", `/api/batches/${made.id}`)).body;
  assert.deepEqual([admin.checks[steps[0].id].by, admin.checks[steps[1].id].by], ["Bo Brewer", "Bo Both"]);
});

test("kiosk: session ends after 10 minutes without use, background refreshes don't count, batch stays in progress", async () => {
  const { call, dev, ipad, ids, db } = await setup();
  await withPin(call, "brew");
  const brew = await dev("Brew iPad"); const r = ipad(brew);
  await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" });
  const made = (await r("POST", "/api/kiosk/batches", { recipe_id: await ipaId(call) })).body;
  const steps = (await r("GET", `/api/kiosk/batches/${made.id}`)).body.steps;
  const back = (mins) => db.prepare("UPDATE brewer_sessions SET last_active_at = ?").bind(new Date(Date.now() - mins * 60000).toISOString()).run();
  // 9 minutes of quiet is fine; reading the screen in the background doesn't reset the clock
  await back(9);
  assert.equal((await r("GET", `/api/kiosk/batches/${made.id}`)).status, 200);
  const before = (await db.prepare("SELECT last_active_at FROM brewer_sessions").first()).last_active_at;
  await r("GET", "/api/kiosk/batches");
  assert.equal((await db.prepare("SELECT last_active_at FROM brewer_sessions").first()).last_active_at, before);
  // a tap does
  assert.equal((await r("POST", "/api/kiosk/ping")).status, 200);
  assert.ok(new Date((await db.prepare("SELECT last_active_at FROM brewer_sessions").first()).last_active_at) > new Date(before));
  // 11 minutes: session gone, writes need a PIN again; the device stays paired so the overlay can offer names
  await back(11);
  const late = await r("GET", `/api/kiosk/batches/${made.id}`);
  assert.equal(late.status, 401); assert.match(late.body.error, /10 minutes/);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM brewer_sessions").first()).n, 0);
  assert.equal((await r("POST", `/api/kiosk/batches/${made.id}/steps/${steps[0].id}`, { done: true })).status, 401);
  assert.equal((await r("GET", "/api/kiosk/brewers")).status, 200);
  assert.equal((await r("GET", "/api/kiosk/me")).body.brewer, null);
  // the batch is untouched and visible to a manager; signing in again continues it as that brewer
  assert.equal((await call("admin", "GET", `/api/batches/${made.id}`)).body.status, "active");
  assert.ok((await db.prepare("SELECT 1 FROM recipe_audit WHERE action = 'kiosk_idle_signout'").first()));
  assert.equal((await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" })).status, 200);
  const ticked = await r("POST", `/api/kiosk/batches/${made.id}/steps/${steps[0].id}`, { done: true });
  assert.equal(ticked.status, 200);
  assert.equal(ticked.body.checks[steps[0].id].by, "Bo Brewer");
});

test("kiosk: one brewer per iPad, a PIN change or reset ends their session, brewers lose access when removed from the group, revoked device is shut out", async () => {
  const { call, dev, ipad, ids, db } = await setup();
  await withPin(call, "brew", "2468"); await withPin(call, "both", "8642");
  const brew = await dev("Brew iPad"); const r = ipad(brew);
  const jar1 = {}; const a = ipad(brew, jar1);
  await a("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" });
  const jar2 = {}; const b = ipad(brew, jar2);
  await b("POST", "/api/kiosk/sign-in", { user_id: ids.both, pin: "8642" });
  assert.equal((await a("GET", "/api/kiosk/batches")).status, 401);   // replaced by the next brewer
  assert.equal((await b("GET", "/api/kiosk/batches")).status, 200);
  // a session for one iPad doesn't work on another
  const other = await dev("Brew iPad 2");
  assert.equal((await ipad(other, jar2)("GET", "/api/kiosk/batches")).status, 401);
  // manager clears the PIN: session ends
  await call("admin", "DELETE", `/api/users/${ids.both}/brew-pin`);
  assert.equal((await b("GET", "/api/kiosk/batches")).status, 401);
  // removed from the Brewer group: can't sign in or keep working
  await a("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" });
  await db.prepare("DELETE FROM user_groups WHERE user_id = ? AND group_name = 'brewer'").bind(ids.brew).run();
  assert.equal((await a("GET", "/api/kiosk/batches")).status, 401);
  assert.equal((await r("POST", "/api/kiosk/sign-in", { user_id: ids.brew, pin: "2468" })).status, 401);
  // revoked device
  await db.prepare("UPDATE devices SET revoked_at = datetime('now') WHERE id = ?").bind(brew.id).run();
  assert.equal((await r("GET", "/api/kiosk/brewers")).status, 401);
});
