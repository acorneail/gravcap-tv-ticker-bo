import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { newYorkDate } from "../src/batches.js";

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
  return { db, env, ids, call };
}


async function ipa(call) { return (await call("brew", "GET", "/api/recipes?book=brewing")).body.recipes.find((r) => r.slug === "starter-american-ipa"); }
const form = (recipe_id, o = {}) => ({ recipe_id, brew_date: "2026-11-26", form_started_at: new Date().toISOString(), brewers: "Bo Brewer", vessel: "FV2", notes: "", ...o });

test("batch IDs: GC-year-sequence, one counter across recipes, unique, per year", async () => {
  const { call, db } = await setup();
  const list = (await call("brew", "GET", "/api/recipes?book=brewing")).body.recipes;
  const a = await call("brew", "POST", "/api/batches", form(list[0].id));
  const b = await call("both", "POST", "/api/batches", form(list[1].id));
  const c = await call("admin", "POST", "/api/batches", form(list[2].id));
  assert.equal(a.status, 201);
  assert.deepEqual([a.body.batch_code, b.body.batch_code, c.body.batch_code], ["GC-2026-001", "GC-2026-002", "GC-2026-003"]);
  assert.equal((await call("brew", "GET", "/api/batch-ids/next?brew_date=2026-11-27")).body.batch_code, "GC-2026-004");
  const old = await call("brew", "POST", "/api/batches", form(list[0].id, { brew_date: "2027-01-02" }));
  assert.equal(old.body.batch_code, "GC-2027-001");
  // the database itself refuses a duplicate
  await assert.rejects(() => db.prepare("UPDATE batches SET batch_code = 'GC-2026-001' WHERE id = ?").bind(b.body.id).run(), /UNIQUE/);
  await assert.rejects(() => db.prepare("UPDATE batches SET seq = 1 WHERE id = ?").bind(b.body.id).run(), /UNIQUE/);
  // parallel creation never repeats an ID
  const many = await Promise.all([1, 2, 3, 4, 5].map(() => call("brew", "POST", "/api/batches", form(list[3].id))));
  const codes = many.map((m) => m.body.batch_code);
  assert.equal(new Set(codes).size, 5);
  assert.ok(codes.every((x) => /^GC-2026-\d{3}$/.test(x)));
});

test("batch form: brew date defaults to the Eastern date the form was started, start time is kept, input is validated", async () => {
  const { call } = await setup();
  const rec = await ipa(call);
  // 9:30 pm on the 26th in New York is already the 27th in UTC
  assert.equal(newYorkDate(new Date("2026-11-27T02:30:00Z")), "2026-11-26");
  assert.equal(newYorkDate(new Date("2026-07-04T03:59:00Z")), "2026-07-03");
  const started = new Date(Date.now() - 4 * 60000).toISOString();
  const made = await call("brew", "POST", "/api/batches", { recipe_id: rec.id, form_started_at: started });
  const v = (await call("brew", "GET", `/api/batches/${made.body.id}`)).body;
  assert.equal(v.brew_date, newYorkDate());
  assert.equal(v.form_started_at, started);
  assert.equal(v.brewers, "Bo Brewer");
  assert.equal(v.version, 1);
  assert.equal((await call("brew", "POST", "/api/batches", form(rec.id, { brew_date: "2026-02-31" }))).status, 400);
  assert.equal((await call("brew", "POST", "/api/batches", form(rec.id, { brew_date: "yesterday" }))).status, 400);
  assert.equal((await call("brew", "POST", "/api/batches", form(rec.id, { vessel: "x".repeat(41) }))).status, 400);
  assert.equal((await call("brew", "POST", "/api/batches", { recipe_id: 999999 })).status, 404);
  const drink = (await call("admin", "GET", "/api/recipes?book=drink")).body.recipes[0];
  assert.equal((await call("admin", "POST", "/api/batches", form(drink.id))).status, 400);
  // a form-start time in the future is not trusted
  const future = await call("brew", "POST", "/api/batches", form(rec.id, { form_started_at: "2099-01-01T00:00:00Z" }));
  assert.ok(new Date((await call("brew", "GET", `/api/batches/${future.body.id}`)).body.form_started_at) < new Date("2090-01-01"));
});

test("batch access: brewers and managers only, everyone else gets 403, signed-out gets 401", async () => {
  const { call } = await setup();
  const rec = await ipa(call);
  const made = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  const step = (await call("brew", "GET", `/api/batches/${made.id}`)).body.steps[0].id;
  const want = { admin: 200, brew: 200, both: 200, bar: 403, cook: 403, server: 403, none: 403 };
  for (const [who, st] of Object.entries(want)) {
    assert.equal((await call(who, "GET", "/api/batches")).status, st, `${who} list`);
    assert.equal((await call(who, "GET", `/api/batches/${made.id}`)).status, st, `${who} detail`);
    assert.equal((await call(who, "GET", "/api/batch-ids/next")).status, st, `${who} next id`);
    if (st === 403) {
      assert.equal((await call(who, "POST", `/api/batches/${made.id}/steps/${step}`, { done: true })).status, 403, `${who} tick`);
      assert.equal((await call(who, "POST", `/api/batches/${made.id}/complete`)).status, 403, `${who} complete`);
      assert.equal((await call(who, "POST", "/api/batches", form(rec.id))).status, 403, `${who} create`);
    }
  }
  assert.equal((await call(null, "GET", "/api/batches")).status, 401);
  assert.equal((await call(null, "POST", "/api/batches", form(rec.id))).status, 401);
  // only managers get the admin log, and only managers can reopen
  assert.ok(Array.isArray((await call("admin", "GET", `/api/batches/${made.id}`)).body.log));
  assert.equal((await call("brew", "GET", `/api/batches/${made.id}`)).body.log, undefined);
  assert.equal((await call("brew", "POST", `/api/batches/${made.id}/reopen`)).status, 403);
});

test("ticks: attributed with who and when, readings and notes, undo by the same brewer or a manager, audited", async () => {
  const { call, db } = await setup();
  const rec = await ipa(call);
  const made = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  const v = (await call("both", "GET", `/api/batches/${made.id}`)).body;
  const [s1, s2, s3] = [v.steps[0].id, v.steps[1].id, v.steps[2].id];
  const t1 = await call("brew", "POST", `/api/batches/${made.id}/steps/${s1}`, { done: true });
  assert.equal(t1.body.checks[s1].by, "Bo Brewer"); assert.ok(t1.body.checks[s1].at); assert.equal(t1.body.done, 1);
  assert.equal(t1.body.current_step.n, 2);
  const t2 = await call("both", "POST", `/api/batches/${made.id}/steps/${s2}`, { done: true, reading: "1.054", note: "Pre-boil gravity" });
  assert.equal(t2.body.checks[s2].by, "Bo Both"); assert.equal(t2.body.checks[s2].reading, "1.054");
  assert.equal(t2.body.checks[s1].can_undo, false);   // viewed by "both": not theirs
  // the same step can't be ticked twice, and unknown steps are refused
  assert.equal((await call("both", "POST", `/api/batches/${made.id}/steps/${s1}`, { done: true })).body.checks[s1].by, "Bo Brewer");
  assert.equal((await call("brew", "POST", `/api/batches/${made.id}/steps/nope`, { done: true })).status, 400);
  // a note on a step that isn't ticked needs the tick first
  assert.equal((await call("brew", "POST", `/api/batches/${made.id}/steps/${s3}`, { note: "x" })).status, 400);
  // edit the reading afterwards
  const e = await call("brew", "POST", `/api/batches/${made.id}/steps/${s2}`, { reading: "1.055" });
  assert.equal(e.body.checks[s2].reading, "1.055"); assert.equal(e.body.checks[s2].note, "Pre-boil gravity");
  assert.equal((await call("brew", "POST", `/api/batches/${made.id}/steps/${s2}`, { reading: "x".repeat(41) })).status, 400);
  // undo: another brewer can't, the same brewer and a manager can
  assert.equal((await call("both", "POST", `/api/batches/${made.id}/steps/${s1}`, { done: false })).status, 403);
  assert.equal((await call("brew", "POST", `/api/batches/${made.id}/steps/${s1}`, { done: false })).body.checks[s1], undefined);
  assert.equal((await call("admin", "POST", `/api/batches/${made.id}/steps/${s2}`, { done: false })).body.checks[s2], undefined);
  const acts = (await db.prepare("SELECT action FROM recipe_audit WHERE batch_id = ? ORDER BY id").bind(made.id).all()).results.map((r) => r.action);
  assert.deepEqual(acts, ["batch_create", "batch_check", "batch_check", "batch_note", "batch_uncheck", "batch_uncheck"]);
  const admin = (await call("admin", "GET", `/api/batches/${made.id}`)).body;
  assert.equal(admin.log.length, 6); assert.match(admin.log.find((l) => l.action === "batch_uncheck").detail, /was ticked by/);
});

test("version lock: a batch keeps the recipe version it started on", async () => {
  const { call } = await setup();
  const rec = await ipa(call);
  const made = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  const first = (await call("brew", "GET", `/api/batches/${made.id}`)).body.steps[0];
  const cur = (await call("brew", "GET", `/api/recipes/${rec.id}`)).body.data;
  const sug = await call("brew", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: rec.id, data: { ...cur, steps: cur.steps.map((s) => (s.id === first.id ? { ...s, title: "Changed title" } : s)) } });
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${sug.body.id}/decide`, { decision: "approve" })).body.version, 2);
  const pinned = (await call("brew", "GET", `/api/batches/${made.id}`)).body;
  assert.equal(pinned.version, 1); assert.equal(pinned.current_version, 2); assert.equal(pinned.steps[0].title, first.title);
  // a batch started now is on v2
  const later = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  const lv = (await call("brew", "GET", `/api/batches/${later.id}`)).body;
  assert.equal(lv.version, 2); assert.equal(lv.steps[0].title, "Changed title");
});

test("complete: brewers need every step ticked, managers can finish early, reopen is manager-only, a finished batch is locked", async () => {
  const { call } = await setup();
  const rec = await ipa(call);
  const made = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  const v = (await call("brew", "GET", `/api/batches/${made.id}`)).body;
  await call("brew", "POST", `/api/batches/${made.id}/steps/${v.steps[0].id}`, { done: true });
  const early = await call("brew", "POST", `/api/batches/${made.id}/complete`);
  assert.equal(early.status, 409); assert.match(early.body.error, /Tick every step/);
  for (const s of v.steps.slice(1)) assert.equal((await call("brew", "POST", `/api/batches/${made.id}/steps/${s.id}`, { done: true })).status, 200);
  const done = await call("brew", "POST", `/api/batches/${made.id}/complete`);
  assert.equal(done.status, 200); assert.equal(done.body.status, "complete"); assert.equal(done.body.done, v.steps.length);
  assert.equal((await call("brew", "POST", `/api/batches/${made.id}/steps/${v.steps[0].id}`, { done: false })).status, 409);
  assert.equal((await call("brew", "POST", `/api/batches/${made.id}/complete`)).status, 409);
  assert.equal((await call("admin", "POST", `/api/batches/${made.id}/reopen`)).body.status, "active");
  // a manager can complete a half-done batch
  const m2 = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  assert.equal((await call("admin", "POST", `/api/batches/${m2.id}/complete`)).body.status, "complete");
});

test("batch list: active first, progress and current step, filter by status", async () => {
  const { call } = await setup();
  const rec = await ipa(call);
  const a = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  const b = (await call("brew", "POST", "/api/batches", form(rec.id))).body;
  const steps = (await call("brew", "GET", `/api/batches/${a.id}`)).body.steps;
  for (const s of steps.slice(0, 3)) await call("brew", "POST", `/api/batches/${a.id}/steps/${s.id}`, { done: true });
  await call("admin", "POST", `/api/batches/${b.id}/complete`);
  const all = (await call("both", "GET", "/api/batches")).body.batches;
  assert.deepEqual(all.map((x) => x.batch_code), ["GC-2026-001", "GC-2026-002"]);   // active first
  assert.equal(all[0].done, 3); assert.equal(all[0].total, steps.length); assert.equal(all[0].current_step.n, 4); assert.equal(all[0].current_step.title, steps[3].title);
  assert.equal((await call("both", "GET", "/api/batches?status=complete")).body.batches.length, 1);
  assert.equal((await call("both", "GET", "/api/batches?status=active")).body.batches.length, 1);
  assert.equal((await call("both", "GET", `/api/batches?recipe_id=${rec.id}`)).body.batches.length, 2);
});

test("step timers: durations from step times, countdown and overtime", async () => {
  const { parseDuration, secondsLeft, timerStart, timerPause, timerResume, clock, timerState } = await import("../public/js/shared/stepTimer.js");
  assert.equal(parseDuration("60 min"), 60);
  assert.equal(parseDuration("60 min total"), 60);
  assert.equal(parseDuration("10-20 min"), 10);
  assert.equal(parseDuration("1-2 hr"), 60);
  assert.equal(parseDuration("2+ min contact"), 2);
  assert.equal(parseDuration("20 min stand"), 20);
  for (const t of ["15 min left", "48 hr", "days 1-5", "2 additions", "during knockout", "early in boil", "2-4 weeks", "", null]) assert.equal(parseDuration(t), null, String(t));
  const t0 = 1_000_000;
  const st = timerStart(600, t0);
  assert.equal(secondsLeft(st, t0 + 100_000), 500);
  assert.equal(timerState(st, t0 + 1000), "running");
  assert.equal(timerState(st, t0 + 600_000), "due");
  assert.equal(secondsLeft(st, t0 + 630_000), -30);
  const p = timerPause(st, t0 + 100_000);
  assert.equal(secondsLeft(p, t0 + 900_000), 500); assert.equal(timerState(p), "paused");
  assert.equal(secondsLeft(timerResume(p, t0 + 900_000), t0 + 960_000), 440);
  assert.equal(clock(61), "1:01"); assert.equal(clock(3725), "1:02:05"); assert.equal(clock(-75), "+1:15");
});
