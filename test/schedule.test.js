import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import { validateRequest, createRequest, cancelRequest, decideRequest, listRequests, mySchedule } from "../src/schedule.js";
import { draftForRequest } from "../src/integrations/square.js";

const future = new Date(Date.now() + 3 * 86400000);
function shiftAt(hourUtc) { const d = new Date(future); d.setUTCHours(hourUtc, 0, 0, 0); return d.toISOString(); }
const SHIFT = { id: "S1", team_member_id: "TM1", start_at: shiftAt(21), end_at: shiftAt(23) };

test("validateRequest: ownership, timing, types", () => {
  const ctx = { teamMemberId: "TM1", coworkerIds: ["TM1", "TM2"] };
  assert.throws(() => validateRequest({ request_type: "day_off" }, { ...SHIFT, team_member_id: "TM2" }, ctx), { status: 404 });
  assert.throws(() => validateRequest({ request_type: "day_off" }, { ...SHIFT, start_at: new Date(Date.now() - 1000).toISOString() }, ctx), { status: 400 });
  assert.throws(() => validateRequest({ request_type: "nap" }, SHIFT, ctx), { status: 400 });
  assert.equal(validateRequest({ request_type: "day_off", note: "  Family dinner  " }, SHIFT, ctx).note, "Family dinner");
  assert.throws(() => validateRequest({ request_type: "swap", swap_team_member_id: "TM1" }, SHIFT, ctx), { status: 400 });
  assert.equal(validateRequest({ request_type: "swap", swap_team_member_id: "TM2" }, SHIFT, ctx).swap_team_member_id, "TM2");
  assert.throws(() => validateRequest({ request_type: "different_hours", proposed_start: "9am" }, SHIFT, ctx), { status: 400 });
});

test("different hours convert Eastern wall time to UTC and handle overnight", () => {
  const ctx = { teamMemberId: "TM1", coworkerIds: [], timezone: "America/Detroit" };
  const shift = { id: "S", team_member_id: "TM1", start_at: "2099-01-10T21:00:00.000Z", end_at: "2099-01-11T04:00:00.000Z" }; // 4pm-11pm EST
  const v = validateRequest({ request_type: "different_hours", proposed_start: "18:00", proposed_end: "01:00" }, shift, { ...ctx, now: new Date("2099-01-01") });
  assert.equal(v.proposed_start_at, "2099-01-10T23:00:00.000Z");
  assert.equal(v.proposed_end_at, "2099-01-11T06:00:00.000Z");
});

async function setup() {
  const db = makeDb();
  const env = { DB: db, SQUARE_MODE: "fixture" };
  await db.prepare("INSERT INTO users (email, name, role, password_hash, square_team_member_id) VALUES ('m@x.com','Maya','employee','x','TM1')").run();
  await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('b@x.com','Boss','admin','x')").run();
  await db.prepare("INSERT INTO team_members (id, name, is_example) VALUES ('TM1','Maya',1), ('TM2','Sam',1)").run();
  await db.prepare("INSERT INTO shifts (id, team_member_id, start_at, end_at, is_example) VALUES (?, 'TM1', ?, ?, 1)").bind(SHIFT.id, SHIFT.start_at, SHIFT.end_at).run();
  return { env, db, emp: { id: 1, square_team_member_id: "TM1" }, admin: { id: 2 } };
}

test("employee creates, sees, cancels; duplicates blocked", async () => {
  const { env, emp } = await setup();
  const { id } = await createRequest(env, emp, { shift_id: "S1", request_type: "day_off" });
  await assert.rejects(createRequest(env, emp, { shift_id: "S1", request_type: "day_off" }), { status: 409 });
  const mine = await mySchedule(env, { ...emp });
  assert.equal(mine.shifts.length, 1);
  assert.equal(mine.requests[0].status, "pending");
  assert.deepEqual(mine.coworkers.map((c) => c.id), ["TM2"]);
  await cancelRequest(env, emp, id);
  await assert.rejects(cancelRequest(env, emp, id), { status: 400 });
  await assert.rejects(cancelRequest(env, { id: 99 }, id), { status: 400 });
});

test("employees can't see other people's shifts", async () => {
  const { env, db } = await setup();
  await db.prepare("INSERT INTO shifts (id, team_member_id, start_at, end_at) VALUES ('S2','TM2',?,?)").bind(SHIFT.start_at, SHIFT.end_at).run();
  const mine = await mySchedule(env, { id: 1, square_team_member_id: "TM1" });
  assert.deepEqual(mine.shifts.map((s) => s.id), ["S1"]);
  await assert.rejects(createRequest(env, { id: 1, square_team_member_id: "TM1" }, { shift_id: "S2", request_type: "day_off" }), { status: 404 });
});

test("approve in example mode applies the swap locally; deny keeps the shift", async () => {
  const { env, db, emp, admin } = await setup();
  const { id } = await createRequest(env, emp, { shift_id: "S1", request_type: "swap", swap_team_member_id: "TM2", note: "Wedding" });
  assert.equal((await listRequests(env, "pending")).length, 1);
  const r = await decideRequest(env, admin, id, { decision: "approve", note: "OK" });
  assert.equal(r.status, "approved");
  assert.equal((await db.prepare("SELECT team_member_id FROM shifts WHERE id='S1'").first()).team_member_id, "TM2");
  await assert.rejects(decideRequest(env, admin, id, { decision: "deny" }), { status: 400 });
});

test("live Square without schedule writes -> 'approved_update_square'", async () => {
  const { env, db, emp, admin } = await setup();
  await db.prepare("UPDATE shifts SET is_example = 0").run();
  Object.assign(env, { SQUARE_MODE: "sandbox", SQUARE_CLIENT_ID: "id", SQUARE_CLIENT_SECRET: "sec", SQUARE_SCHEDULE_WRITE: "0" });
  const { id } = await createRequest(env, emp, { shift_id: "S1", request_type: "day_off" });
  const r = await decideRequest(env, admin, id, { decision: "approve" });
  assert.equal(r.status, "approved_update_square");
  assert.ok(await db.prepare("SELECT id FROM shifts WHERE id='S1'").first(), "shift kept until changed in Square");
});

test("draftForRequest builds Square draft details", () => {
  const cur = { published_shift_details: { team_member_id: "TM1", start_at: "a", end_at: "b", location_id: "L" } };
  assert.equal(draftForRequest(cur, { request_type: "day_off" }).is_deleted, true);
  assert.equal(draftForRequest(cur, { request_type: "swap", swap_team_member_id: "TM2" }).team_member_id, "TM2");
  const h = draftForRequest(cur, { request_type: "different_hours", proposed_start_at: "x", proposed_end_at: "y" });
  assert.deepEqual([h.start_at, h.end_at, h.location_id], ["x", "y", "L"]);
});
