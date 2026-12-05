import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";

const ORIGIN = "https://app.test";
const PAGE = "<!DOCTYPE html><html><head><title>x</title></head><body class=\"kiosk-body\"><main>station</main></body></html>";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async (req) => new Response(PAGE.replace("station", new URL(req.url).pathname), { headers: { "content-type": "text/html" } }) }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { owner: await mk("a@x.com", "Aaron", "admin"), mgr: await mk("m@x.com", "Mia Manager", "employee"), staff: await mk("s@x.com", "Sam Server", "employee") };
  await db.prepare("INSERT INTO station_access (user_id, station) VALUES (?, 'manager')").bind(ids.mgr).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.staff).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const raw = async (who, method, path, { body, headers = {} } = {}) => {
    const cookie = [who ? `gc_session=${tok[who]}` : "", headers.cookie || ""].filter(Boolean).join("; ");
    const h = { origin: ORIGIN, "content-type": "application/json", ...headers, ...(cookie ? { cookie } : {}) };
    return worker.fetch(new Request(ORIGIN + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  };
  const call = async (who, method, path, opts) => {
    const r = await raw(who, method, path, opts);
    const text = await r.text();
    let b = null; try { b = JSON.parse(text); } catch { b = text; }
    return { status: r.status, body: b, headers: r.headers };
  };
  const pv = (kind) => ({ headers: { "x-gc-preview": kind } });
  return { db, env, ids, raw, call, pv };
}

const KINDS = ["kitchen", "server", "manager", "prep", "brew", "sidework"];

test("preview pages: owners get each station page with the banner; managers, staff and signed-out people don't", async () => {
  const h = await setup();
  const hub = await h.call("owner", "GET", "/preview");
  assert.equal(hub.status, 200);
  assert.match(hub.body, /Preview station screens/);
  for (const k of KINDS) assert.ok(hub.body.includes(`href="/preview/${k}"`), k);
  for (const k of KINDS) {
    const r = await h.call("owner", "GET", `/preview/${k}`);
    assert.equal(r.status, 200, k);
    assert.match(r.body, /Owner preview, nothing is saved/);
    assert.match(r.body, /<script src="\/js\/preview-mode\.js" data-kind="[a-z]+"><\/script>/);
    assert.match(r.body, /class="gc-preview kiosk-body"/);
    assert.match(r.headers.get("set-cookie") || "", new RegExp(`gc_preview=${k}; Path=/api/`));
    assert.equal(r.headers.get("x-frame-options"), "DENY");
  }
  for (const who of ["mgr", "staff"]) {
    for (const p of ["/preview", "/preview/manager", "/preview/kitchen"]) {
      const r = await h.call(who, "GET", p);
      assert.equal(r.status, 403, `${who} ${p}`);
      assert.doesNotMatch(r.body, /<script/);
      assert.equal(r.headers.get("set-cookie"), null);
    }
  }
  assert.equal((await h.call(null, "GET", "/preview/prep")).status, 401);
  assert.equal((await h.call("owner", "GET", "/preview/nonsense")).status, 404);
});

test("preview API: owner reads each station as a virtual iPad; managers and staff get 403 with the preview header", async () => {
  const h = await setup();
  // without an enrolled iPad the station APIs refuse even the owner
  assert.equal((await h.call("owner", "GET", "/api/pstation/me")).status, 403);
  assert.equal((await h.call("owner", "GET", "/api/mstation/me")).status, 403);
  const p = await h.call("owner", "GET", "/api/pstation/me", h.pv("prep"));
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.device.name, "Owner preview");
  assert.equal((await h.call("owner", "GET", "/api/pstation/today", h.pv("prep"))).status, 200);
  const m = await h.call("owner", "GET", "/api/mstation/me", h.pv("manager"));
  assert.equal(m.status, 200);
  assert.equal(m.body.manager.name, "Aaron");
  assert.equal((await h.call("owner", "GET", "/api/mstation/tasks/mine", h.pv("manager"))).status, 200);
  assert.equal((await h.call("owner", "GET", "/api/mstation/schedule", h.pv("manager"))).status, 200);
  const k = await h.call("owner", "GET", "/api/kiosk/me", h.pv("brew"));
  assert.equal(k.status, 200);
  assert.equal(k.body.brewer.name, "Aaron");
  assert.equal((await h.call("owner", "GET", "/api/kiosk/batches", h.pv("brew"))).status, 200);
  const dev = await h.call("owner", "GET", "/api/device/me", h.pv("kitchen"));
  assert.equal(dev.body.device.kind, "kitchen");
  assert.equal((await h.call("owner", "GET", "/api/kitchen/board", h.pv("kitchen"))).status, 200);
  assert.equal((await h.call("owner", "GET", "/api/server/board", h.pv("server"))).status, 200);
  assert.equal((await h.call("owner", "GET", "/api/preview/side-work", h.pv("sidework"))).status, 200);
  // managers (even with Manager Station access) and staff: 403 on every preview route
  for (const who of ["mgr", "staff"]) {
    for (const [kind, path] of [["prep", "/api/pstation/me"], ["manager", "/api/mstation/me"], ["brew", "/api/kiosk/me"], ["kitchen", "/api/kitchen/board"], ["server", "/api/server/board"], ["sidework", "/api/preview/side-work"]]) {
      const r = await h.call(who, "GET", path, h.pv(kind));
      assert.equal(r.status, 403, `${who} ${path}`);
    }
    assert.equal((await h.call(who, "GET", "/api/preview/side-work")).status, 403);
  }
  assert.equal((await h.call(null, "GET", "/api/pstation/me", h.pv("prep"))).status, 403);
  // a stray preview cookie does nothing without an owner session
  assert.equal((await h.call("mgr", "GET", "/api/pstation/me", { headers: { cookie: "gc_preview=prep" } })).status, 403);
  // the owner's media loads (no header possible) work through the path-scoped cookie, GET only
  assert.equal((await h.call("owner", "GET", "/api/pstation/items", { headers: { cookie: "gc_preview=prep" } })).status, 200);
  assert.equal((await h.call("owner", "GET", "/api/mstation/me", { headers: { cookie: "gc_preview=prep" } })).status, 403);
});

test("preview never saves: every write is refused server-side before it runs", async () => {
  const h = await setup();
  await h.call("owner", "GET", "/api/pstation/items", h.pv("prep")); // seeds the sample prep recipes
  const item = await h.db.prepare("SELECT id FROM prep_items ORDER BY id LIMIT 1").first();
  const before = async () => Object.fromEntries(await Promise.all(["prep_batches", "task_completions", "inv_counts", "kitchen_tickets", "audit_log", "station_sessions", "brewer_sessions", "batches", "shipments", "pos_tabs"].map(async (t) => {
    try { return [t, (await h.db.prepare(`SELECT COUNT(*) n FROM ${t}`).first()).n]; } catch { return [t, null]; }
  })));
  const snap = await before();
  const writes = [
    ["prep", "POST", "/api/pstation/batches", { item_id: item.id, person_id: h.ids.owner }],
    ["prep", "POST", "/api/pstation/tasks/1/done", { person_id: h.ids.owner }],
    ["prep", "POST", "/api/pstation/counts/A1", { person_id: h.ids.owner, lines: [] }],
    ["prep", "POST", "/api/pstation/batches/1/labels", { copies: 1 }],
    ["prep", "POST", "/api/pstation/adhoc-labels", { item_id: item.id }],
    ["manager", "POST", "/api/mstation/sign-in", { user_id: h.ids.owner, pin: "2580" }],
    ["manager", "POST", "/api/mstation/ping", {}],
    ["manager", "POST", "/api/mstation/shifts", {}],
    ["manager", "POST", "/api/mstation/receiving/1/receive", {}],
    ["manager", "PUT", "/api/mstation/shifts/1", {}],
    ["manager", "DELETE", "/api/mstation/shifts/1"],
    ["brew", "POST", "/api/kiosk/batches", { recipe_id: 1 }],
    ["brew", "POST", "/api/kiosk/batches/1/steps/a", {}],
    ["kitchen", "POST", "/api/kitchen/tickets/X/ready", {}],
    ["kitchen", "POST", "/api/kitchen/tickets/X/items/1", { done: true }],
    ["server", "POST", "/api/server/tickets/X/picked-up", {}],
    ["kitchen", "POST", "/api/pos/orders", {}],
    ["kitchen", "POST", "/api/pos/tabs/1/terminal", {}],
    ["sidework", "POST", "/api/tasks/1/check", {}],
    ["manager", "PUT", "/api/pos/config", { enabled: true }]
  ];
  for (const [kind, method, path, body] of writes) {
    const r = await h.call("owner", method, path, { ...h.pv(kind), body });
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal(r.body.code, "preview_readonly", `${method} ${path}`);
    assert.equal(r.body.error, "Owner preview, nothing is saved.");
  }
  assert.deepEqual(await before(), snap);
});

test("preview reads don't touch station sign-in sessions or device rows", async () => {
  const h = await setup();
  await h.call("owner", "GET", "/api/mstation/me", h.pv("manager"));
  await h.call("owner", "GET", "/api/kiosk/me", h.pv("brew"));
  assert.equal((await h.db.prepare("SELECT COUNT(*) n FROM station_sessions").first()).n, 0);
  assert.equal((await h.db.prepare("SELECT COUNT(*) n FROM devices").first()).n, 0);
});
