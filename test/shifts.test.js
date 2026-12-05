import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { saveTokens } from "../src/integrations/tokens.js";
import { validateShiftInput, describeChange, addShift, editShift, removeShift, markSquareDone, shiftHistory, listPendingSquare } from "../src/shifts.js";
import { createRequest, mySchedule } from "../src/schedule.js";
import { syncShifts } from "../src/integrations/square.js";

const TZ = "America/Detroit";
const ADMIN = { id: 2, name: "Aaron", email: "a@x.com", role: "admin" };
const KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");

async function setup(envExtra = {}) {
  const db = makeDb();
  const env = { DB: db, SQUARE_MODE: "fixture", ...envExtra };
  await db.prepare("INSERT INTO users (email, name, role, password_hash, square_team_member_id) VALUES ('m@x.com','Maya','employee','x','TM1')").run();
  await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('a@x.com','Aaron','admin','x')").run();
  await db.prepare("INSERT INTO team_members (id, name, status, is_example) VALUES ('TM1','Maya','ACTIVE',1), ('TM2','Sam','ACTIVE',1), ('REAL1','Real Rita','ACTIVE',0), ('REAL2','Real Rob','ACTIVE',0)").run();
  return { env, db };
}
const body = (o = {}) => ({ team_member_id: "TM1", date: "2099-03-05", start: "16:00", end: "22:00", job_title: "Bartender", note: "", ...o });

test("validateShiftInput: converts Eastern wall time, handles overnight, rejects bad input", () => {
  const ids = ["TM1", "TM2"];
  const v = validateShiftInput(body(), { teamIds: ids, timezone: TZ });
  assert.equal(v.start_at, "2099-03-05T21:00:00.000Z"); // 4pm EST
  assert.equal(v.end_at, "2099-03-06T03:00:00.000Z");
  const night = validateShiftInput(body({ start: "18:00", end: "01:00" }), { teamIds: ids, timezone: TZ });
  assert.equal(night.end_at, "2099-03-06T06:00:00.000Z");
  const dst = validateShiftInput(body({ date: "2099-07-04" }), { teamIds: ids, timezone: TZ });
  assert.equal(dst.start_at, "2099-07-04T20:00:00.000Z"); // 4pm EDT
  for (const bad of [{ team_member_id: "NOPE" }, { date: "2099-02-31" }, { date: "tomorrow" }, { start: "4pm" }, { end: "16:00" }, { start: "06:00", end: "23:30" }]) {
    assert.throws(() => validateShiftInput(body(bad), { teamIds: ids, timezone: TZ }), { status: 400 }, JSON.stringify(bad));
  }
  assert.equal(validateShiftInput(body({ note: "  x ".repeat(300) }), { teamIds: ids, timezone: TZ }).note.length <= 300, true);
});

test("describeChange lists what moved and is empty when nothing changed", () => {
  const a = { team_member_id: "TM1", start_at: "2099-03-05T21:00:00.000Z", end_at: "2099-03-06T03:00:00.000Z", job_title: "Bartender", note: null };
  assert.equal(describeChange(a, { ...a }, {}, TZ), "");
  const s = describeChange(a, { ...a, team_member_id: "TM2", end_at: "2099-03-06T04:00:00.000Z", job_title: "Server" }, { TM1: "Maya", TM2: "Sam" }, TZ);
  assert.match(s, /employee Maya → Sam/);
  assert.match(s, /hours 4:00 PM–10:00 PM → 4:00 PM–11:00 PM/);
  assert.match(s, /role Bartender → Server/);
});

test("example shifts: add, edit, remove stay in the app with an audit trail and no Square marker", async () => {
  const { env, db } = await setup();
  const added = await addShift(env, ADMIN, body());
  assert.equal(added.pending_square, null);
  let row = await db.prepare("SELECT * FROM shifts WHERE id = ?").bind(added.id).first();
  assert.equal(row.is_example, 1);
  assert.equal(row.edited_by_name, "Aaron");
  await assert.rejects(editShift(env, ADMIN, added.id, body()), { status: 400 }, "no-op edit rejected");
  await editShift(env, ADMIN, added.id, body({ end: "23:00", team_member_id: "TM2" }));
  row = await db.prepare("SELECT * FROM shifts WHERE id = ?").bind(added.id).first();
  assert.equal(row.team_member_id, "TM2");
  assert.equal(row.end_at, "2099-03-06T04:00:00.000Z");
  const hist = await shiftHistory(env, added.id);
  assert.deepEqual(hist.map((h) => h.action), ["edit", "add"]);
  assert.equal(hist[0].user_name, "Aaron");
  await removeShift(env, ADMIN, added.id);
  assert.equal(await db.prepare("SELECT id FROM shifts WHERE id = ?").bind(added.id).first(), null);
  assert.equal((await shiftHistory(env, added.id))[0].action, "remove", "audit survives removal");
  assert.equal((await listPendingSquare(env)).length, 0);
});

test("real (non-example) shifts without Square writes are marked 'Update in Square'", async () => {
  const { env, db } = await setup();
  const added = await addShift(env, ADMIN, body({ team_member_id: "REAL1" }));
  assert.equal(added.pending_square, "add");
  await db.prepare("INSERT INTO shifts (id, team_member_id, start_at, end_at, is_example) VALUES ('SQ1','REAL1','2099-03-06T21:00:00.000Z','2099-03-07T03:00:00.000Z',0)").run();
  const e = await editShift(env, ADMIN, "SQ1", body({ team_member_id: "REAL1", date: "2099-03-06", start: "17:00", end: "22:00" }));
  assert.equal(e.pending_square, "edit");
  assert.equal((await listPendingSquare(env)).length, 2);
  // removing a shift that only exists in the app leaves no trace to chase in Square
  await removeShift(env, ADMIN, added.id);
  assert.equal((await listPendingSquare(env)).length, 1);
  // removing a real Square shift hides it but keeps a "remove in Square" to-do
  const r = await removeShift(env, ADMIN, "SQ1");
  assert.equal(r.pending_square, "remove");
  const pend = await listPendingSquare(env);
  assert.deepEqual(pend.map((p) => p.pending_square), ["remove"]);
  const day = await db.prepare("SELECT status FROM shifts WHERE id='SQ1'").first();
  assert.equal(day.status, "REMOVED");
  await assert.rejects(editShift(env, ADMIN, "SQ1", body({ team_member_id: "REAL1" })), { status: 404 });
  await markSquareDone(env, ADMIN, "SQ1");
  assert.equal(await db.prepare("SELECT id FROM shifts WHERE id='SQ1'").first(), null);
  await assert.rejects(markSquareDone(env, ADMIN, "SQ1"), { status: 404 });
});

test("a Square sync keeps shifts changed in the app until they're done in Square", async () => {
  const { env, db } = await setup({ SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "i", SQUARE_CLIENT_SECRET: "s", TOKEN_ENC_KEY: KEY, APP_BASE_URL: "https://app.test" });
  await saveTokens(env, "square", { access_token: "t", refresh_token: "r", expires_at: new Date(Date.now() + 30 * 86400000).toISOString() }, {});
  const start = new Date(Date.now() + 2 * 86400000).toISOString(), end = new Date(Date.now() + 2.3 * 86400000).toISOString();
  await db.prepare("INSERT INTO shifts (id, team_member_id, start_at, end_at, is_example, pending_square) VALUES ('KEEP','REAL1',?,?,0,'edit'), ('GONE','REAL1',?,?,0,NULL)").bind(start, end, start, end).run();
  const call = async () => ({ scheduled_shifts: [{ id: "KEEP", published_shift_details: { team_member_id: "REAL1", start_at: start, end_at: end } }, { id: "NEW", published_shift_details: { team_member_id: "REAL1", start_at: start, end_at: end } }] });
  await syncShifts(env, call, { fromIso: new Date(Date.now() - 86400000).toISOString(), toIso: new Date(Date.now() + 10 * 86400000).toISOString() });
  const ids = (await db.prepare("SELECT id FROM shifts ORDER BY id").all()).results.map((r) => r.id);
  assert.deepEqual(ids, ["KEEP", "NEW"]);
  assert.equal((await db.prepare("SELECT pending_square FROM shifts WHERE id='KEEP'").first()).pending_square, "edit");
});

test("with Square writes on, changes go to Square; failures fall back to the marker", async () => {
  const { env, db } = await setup({ SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "i", SQUARE_CLIENT_SECRET: "s", SQUARE_SCHEDULE_WRITE: "1", TOKEN_ENC_KEY: KEY, APP_BASE_URL: "https://app.test" });
  await saveTokens(env, "square", { access_token: "t", refresh_token: "r", expires_at: new Date(Date.now() + 30 * 86400000).toISOString() }, {});
  const calls = [];
  let failNext = false;
  const fake = async (url, init) => {
    const u = new URL(url); calls.push(`${init.method} ${u.pathname}`);
    const ok = (o) => new Response(JSON.stringify(o), { status: 200 });
    if (failNext) return new Response(JSON.stringify({ errors: [{ detail: "boom" }] }), { status: 400 });
    if (u.pathname === "/v2/locations") return ok({ locations: [{ id: "L1", status: "ACTIVE" }] });
    if (init.method === "POST" && u.pathname === "/v2/labor/scheduled-shifts") return ok({ scheduled_shift: { id: "SQNEW", version: 1 } });
    if (u.pathname.endsWith("/publish")) return ok({});
    if (init.method === "GET") return ok({ scheduled_shift: { id: "SQ1", version: 3, published_shift_details: { team_member_id: "REAL1", location_id: "L1", start_at: "x", end_at: "y" } } });
    if (init.method === "PUT") { const b = JSON.parse(init.body); calls.push(JSON.stringify({ deleted: b.scheduled_shift.draft_shift_details.is_deleted, ver: b.scheduled_shift.version })); return ok({ scheduled_shift: { id: "SQ1", version: 4 } }); }
    return new Response("{}", { status: 404 });
  };
  const added = await addShift(env, ADMIN, body({ team_member_id: "REAL1" }), fake);
  assert.equal(added.id, "SQNEW");
  assert.equal(added.pending_square, null);
  assert.ok(calls.includes("POST /v2/labor/scheduled-shifts/SQNEW/publish"));
  await db.prepare("INSERT INTO shifts (id, team_member_id, start_at, end_at, is_example) VALUES ('SQ1','REAL1','2099-03-06T21:00:00.000Z','2099-03-07T03:00:00.000Z',0)").run();
  const e = await editShift(env, ADMIN, "SQ1", body({ team_member_id: "REAL1", date: "2099-03-06", end: "23:00" }), fake);
  assert.equal(e.pending_square, null);
  assert.match((await shiftHistory(env, "SQ1"))[0].square_result, /published in Square/);
  const r = await removeShift(env, ADMIN, "SQ1", fake);
  assert.equal(r.pending_square, null);
  assert.ok(calls.some((c) => c.includes('"deleted":true')), "remove sends is_deleted");
  assert.equal(await db.prepare("SELECT id FROM shifts WHERE id='SQ1'").first(), null);
  // Square outage: app still saves and flags the change
  await db.prepare("INSERT INTO shifts (id, team_member_id, start_at, end_at, is_example) VALUES ('SQ2','REAL2','2099-03-06T21:00:00.000Z','2099-03-07T03:00:00.000Z',0)").run();
  failNext = true;
  const f = await editShift(env, ADMIN, "SQ2", body({ team_member_id: "REAL2", date: "2099-03-06", end: "23:00" }), fake);
  assert.equal(f.pending_square, "edit");
  assert.match(f.square_result, /Square update failed/);
  const f2 = await removeShift(env, ADMIN, "SQ2", fake);
  assert.equal(f2.pending_square, "remove");
});

test("changing or removing a shift closes the employee's pending request; employees only see current shifts", async () => {
  const { env, db } = await setup();
  const start = new Date(Date.now() + 3 * 86400000); start.setUTCHours(21, 0, 0, 0);
  const end = new Date(start.getTime() + 6 * 3600000);
  await db.prepare("INSERT INTO shifts (id, team_member_id, start_at, end_at, is_example) VALUES ('S1','TM1',?,?,1)").bind(start.toISOString(), end.toISOString()).run();
  const emp = { id: 1, square_team_member_id: "TM1" };
  const { id } = await createRequest(env, emp, { shift_id: "S1", request_type: "day_off" });
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(start);
  await editShift(env, ADMIN, "S1", body({ date, start: "18:00", end: "23:00" }));
  const req = await db.prepare("SELECT status, admin_note FROM schedule_requests WHERE id = ?").bind(id).first();
  assert.equal(req.status, "cancelled");
  assert.match(req.admin_note, /manager changed/);
  const mine = await mySchedule(env, emp);
  assert.equal(mine.shifts.length, 1);
  assert.ok(mine.shifts[0].edited_at, "employee can see it was updated");
  assert.equal(mine.shifts[0].edited_by_name, undefined, "editor's name never goes to employees");
  await removeShift(env, ADMIN, "S1");
  assert.equal((await mySchedule(env, emp)).shifts.length, 0);
});

test("HTTP guard: employees get 403, signed-out gets 401, managers succeed, cross-site blocked", async () => {
  const { env, db } = await setup();
  env.ASSETS = { fetch: async () => new Response("asset") };
  const emp = await createSession(db, 1);
  const adm = await createSession(db, 2);
  const call = (method, path, token, payload, origin = "https://app.test") => worker.fetch(new Request("https://app.test" + path, {
    method, headers: { origin, "content-type": "application/json", ...(token ? { cookie: `gc_session=${token}` } : {}) }, body: payload ? JSON.stringify(payload) : undefined
  }), env);
  for (const [m, p, b] of [["POST", "/api/shifts", body()], ["PUT", "/api/shifts/x", body()], ["DELETE", "/api/shifts/x"], ["POST", "/api/shifts/x/square-done"], ["GET", "/api/shifts/x/history"]]) {
    assert.equal((await call(m, p, emp, b)).status, 403, `employee ${m} ${p}`);
    assert.equal((await call(m, p, null, b)).status, 401, `anon ${m} ${p}`);
  }
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM shifts").first()).n, 0, "employee call changed nothing");
  await db.prepare("UPDATE users SET totp_enrolled_at = datetime('now') WHERE id=2").run();
  assert.equal((await call("POST", "/api/shifts", adm, body(), "https://evil.test")).status, 403);
  const ok = await call("POST", "/api/shifts", adm, body());
  assert.equal(ok.status, 201);
  const { id } = await ok.json();
  assert.equal((await call("GET", `/api/shifts/${id}/history`, adm)).status, 200);
  const sched = await (await call("GET", "/api/schedule?week=2099-03-02", adm)).json();
  assert.equal(sched.shifts.find((s) => s.id === id).edited_by_name, "Aaron");
  assert.equal((await call("GET", "/api/schedule?week=2099-03-02", emp)).status, 403);
  assert.equal((await call("DELETE", `/api/shifts/${id}`, adm)).status, 200);
  assert.equal((await call("DELETE", `/api/shifts/${id}`, adm)).status, 404);
});
