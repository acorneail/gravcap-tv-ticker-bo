import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { dateInTz, addDays, weekday } from "../src/lib/time.js";

const ORIGIN = "https://app.test";
async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role, group) => {
    const id = (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
    if (group) await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, group).run();
    return id;
  };
  const ids = { admin: await mk("a@x.com", "Aaron Owner", "admin"), mgr: await mk("m@x.com", "Mia Manager", "employee"), cook: await mk("c@x.com", "Cy Cook", "employee", "cook"), server: await mk("s@x.com", "Sky Server", "employee", "server") };
  await db.prepare("INSERT INTO station_access (user_id, station, granted_by, granted_by_name) VALUES (?, 'manager', ?, 'Aaron Owner')").bind(ids.mgr, ids.admin).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload, extraCookie = "") => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", cookie: [who ? `gc_session=${tok[who]}` : "", extraCookie].filter(Boolean).join("; ") }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.clone().json(); } catch { body = await res.text(); }
    return { status: res.status, body, set: res.headers.get("set-cookie") || "" };
  };
  return { db, env, ids, call };
}
const today = () => dateInTz(new Date(), "America/Detroit");

test("Side work: owner gets an editable sample list; managers assign it to a server, who checks it off on their phone", async () => {
  const { ids, call } = await setup();
  const sw = await call("admin", "GET", "/api/side-work");
  assert.ok(sw.body.items.length >= 5 && sw.body.items.every((i) => /\(sample\)/.test(i.name) && i.is_sample));
  const ed = await call("admin", "PUT", `/api/side-work/${sw.body.items[0].id}`, { name: "Roll silverware, 60 sets", for_role: "server" });
  assert.equal(ed.status, 200);
  assert.equal((await call("mgr", "PUT", `/api/side-work/${sw.body.items[0].id}`, { name: "x" })).status, 403);
  assert.equal((await call("server", "GET", "/api/tasks/options")).status, 403);   // staff can't assign
  const made = await call("mgr", "POST", "/api/tasks/assign", { kind: "side", side_work_id: sw.body.items[1].id, assignee_id: ids.server, start_date: today(), shift_part: "close", repeat: "daily" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const mine = await call("server", "GET", "/api/tasks/mine");
  assert.equal(mine.body.tasks.length, 1);
  assert.equal(mine.body.tasks[0].shift_label, "Closing");
  assert.equal((await call("cook", "POST", `/api/tasks/${made.body.id}/check`, {})).status, 403);   // not theirs
  assert.equal((await call("server", "POST", `/api/tasks/${made.body.id}/check`, {})).status, 200);
  const board = await call("admin", "GET", "/api/tasks/board");
  const t = board.body.tasks.find((x) => x.id === made.body.id);
  assert.equal(t.status, "done"); assert.equal(t.done_by, "Sky Server"); assert.ok(t.done_at);
  // tomorrow it's open again (daily)
  const tm = await call("server", "GET", `/api/tasks/mine?date=${addDays(today(), 1)}`);
  assert.equal(tm.body.tasks[0].status, "open");
});

test("Prep tasks go to cooks; the Prep iPad shows the cook's list and checking off records name and time", async () => {
  const { db, env, ids, call } = await setup();
  const opts = await call("admin", "GET", "/api/tasks/options");
  assert.ok(opts.body.prep_items.length > 0);
  assert.ok(opts.body.cooks.some((c) => c.id === ids.cook));
  assert.equal((await call("admin", "POST", "/api/tasks/assign", { kind: "prep", prep_item_id: opts.body.prep_items[0].id, assignee_id: ids.server, start_date: today() })).status, 400);
  const made = await call("admin", "POST", "/api/tasks/assign", { kind: "prep", prep_item_id: opts.body.prep_items[0].id, assignee_id: ids.cook, start_date: today(), repeat: "weekly", repeat_days: [weekday(today())], detail: "make 4 qt" });
  assert.equal(made.status, 201);
  const dev = await call("admin", "POST", "/api/devices", { kind: "prep", name: "Prep iPad" });
  const paired = await call(null, "POST", "/api/device/pair", { code: dev.body.pairing.code });
  const dc = `gc_device=${/gc_device=([^;]+)/.exec(paired.set)[1]}`;
  const list = await call(null, "GET", `/api/pstation/tasks?person_id=${ids.cook}`, undefined, dc);
  assert.equal(list.status, 200); assert.equal(list.body.tasks[0].detail, "make 4 qt");
  const done = await call(null, "POST", `/api/pstation/tasks/${made.body.id}/done`, { person_id: ids.cook }, dc);
  assert.equal(done.status, 200);
  const b = await call("admin", "GET", "/api/tasks/board");
  assert.equal(b.body.tasks[0].done_by, "Cy Cook");
  assert.match(b.body.tasks[0].how, /Prep iPad/);
});

test("Counts: only the owner assigns them, to a manager or themselves; done when every shelf is counted, showing who and when", async () => {
  const { db, ids, call } = await setup();
  await call("admin", "POST", "/api/stations/samples", {});
  const opts = await call("admin", "GET", "/api/tasks/options");
  assert.ok(opts.body.can_assign_counts && opts.body.areas.some((a) => a.key === "liquor"));
  const mo = await call("mgr", "GET", "/api/tasks/options");
  assert.equal(mo.body.can_assign_counts, false); assert.equal(mo.body.locations.length, 0);
  const liquor = opts.body.areas.find((a) => a.key === "liquor");
  assert.equal((await call("mgr", "POST", "/api/tasks/assign", { kind: "count", location_ids: liquor.ids, assignee_id: ids.mgr, start_date: today() })).status, 403);
  assert.equal((await call("admin", "POST", "/api/tasks/assign", { kind: "count", location_ids: liquor.ids, assignee_id: ids.cook, start_date: today() })).status, 400);
  const made = await call("admin", "POST", "/api/tasks/assign", { kind: "count", location_ids: liquor.ids, assignee_id: ids.mgr, start_date: today(), title: "Liquor count" });
  assert.equal(made.status, 201);
  const self = await call("admin", "POST", "/api/tasks/assign", { kind: "count", location_ids: [liquor.ids[0]], assignee_id: ids.admin, start_date: addDays(today(), 2) });
  assert.equal(self.status, 201);
  let t = (await call("mgr", "GET", "/api/tasks/mine")).body.tasks[0];
  assert.equal(t.kind, "count"); assert.equal(t.progress.total, liquor.ids.length); assert.equal(t.status, "open");
  assert.equal((await call("mgr", "POST", `/api/tasks/${made.body.id}/check`, {})).status, 409);   // counts finish by counting
  for (const id of liquor.ids) {
    await db.prepare("INSERT INTO inv_counts (location_id, location_name, counted_by_id, counted_by_name, station, submitted_at) VALUES (?, 'x', ?, 'Mia Manager', 'manager', ?)").bind(id, ids.mgr, new Date().toISOString()).run();
  }
  t = (await call("admin", "GET", "/api/tasks/board")).body.tasks.find((x) => x.id === made.body.id);
  assert.equal(t.status, "done"); assert.equal(t.done_by, "Mia Manager"); assert.ok(t.shelves.every((s) => s.counted_by === "Mia Manager" && s.counted_at));
  // managers' back-office board doesn't list other people's counts
  assert.ok(!(await call("mgr", "GET", "/api/tasks/board")).body.tasks.some((x) => x.kind === "count"));
});

test("Manager iPad: the owner can assign counts there; a manager sees their own counts and can't remove them", async () => {
  const { ids, call } = await setup();
  await call("admin", "POST", "/api/stations/samples", {});
  const opts = await call("admin", "GET", "/api/tasks/options");
  const made = await call("admin", "POST", "/api/tasks/assign", { kind: "count", location_ids: opts.body.areas[0].ids, assignee_id: ids.mgr, start_date: today() });
  assert.equal(made.status, 201);
  assert.equal((await call("mgr", "DELETE", `/api/tasks/assign/${made.body.id}`)).status, 403);
  const mb = await call("mgr", "GET", "/api/tasks/board");
  assert.equal(mb.body.summary.total, mb.body.tasks.length);
});
