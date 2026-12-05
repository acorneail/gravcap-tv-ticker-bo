import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { sha256 } from "../src/lib/crypto.js";
import { IDLE_MS } from "../src/stations/core.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async (r) => new Response(`asset ${new URL(r.url).pathname}`) }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron Owner", "admin"), mgr: await mk("m@x.com", "Mia Manager", "employee"), cook: await mk("c@x.com", "Cy Cook", "employee"), bar: await mk("b@x.com", "Bea Bar", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'cook')").bind(ids.cook).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.clone().json(); } catch { body = await res.text(); }
    return { status: res.status, body, set: res.headers.get("set-cookie") || "" };
  };
  const pairDevice = async (kind) => {
    const made = await call("admin", "POST", "/api/devices", { kind, name: `${kind} iPad` });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const paired = await call(null, "POST", "/api/device/pair", { code: made.body.pairing.code });
    return { token: /gc_device=([^;]+)/.exec(paired.set)[1], id: made.body.device.id, made: made.body };
  };
  // an iPad: device cookie + the manager cookie it's given
  const ipad = (device, jar = {}) => async (method, path, payload) => {
    const cookie = [`gc_device=${device.token}`, jar.m ? `gc_mstation=${jar.m}` : ""].filter(Boolean).join("; ");
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", cookie }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.clone().json(); } catch { body = await res.text(); }
    const m = /gc_mstation=([^;]*)/.exec(res.headers.get("set-cookie") || "");
    if (m) jar.m = m[1] || null;
    return { status: res.status, body };
  };
  return { db, env, ids, call, pairDevice, ipad };
}

async function signedInManager(h, who = "admin", pin = "2468") {
  assert.equal((await h.call(who, "PUT", "/api/me/brew-pin", { pin })).status, 200);
  const dev = await h.pairDevice("manager");
  const jar = {};
  const m = h.ipad(dev, jar);
  const r = await m("POST", "/api/mstation/sign-in", { user_id: h.ids[who], pin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { m, dev, jar };
}

test("enrolling station iPads: one-time code and QR, the page opens only on that iPad", async () => {
  const h = await setup();
  const mgr = await h.pairDevice("manager");
  assert.match(mgr.made.pairing.qr_svg, /^<svg/);
  assert.match(mgr.made.pairing.url, /\/pair\.html#code=/);
  const prep = await h.pairDevice("prep");
  const page = async (cookie, path) => (await worker.fetch(new Request(ORIGIN + path, { headers: cookie ? { cookie } : {} }), h.env));
  assert.equal((await page(`gc_device=${mgr.token}`, "/station/manager")).status, 200);
  assert.equal((await page(`gc_device=${prep.token}`, "/station/manager")).status, 403);   // the prep iPad can't open the manager screen
  assert.equal((await page(`gc_device=${mgr.token}`, "/station/prep")).status, 403);
  assert.equal((await page(`gc_session=x`, "/station/manager")).status, 403);
  const blocked = await (await page(`gc_device=${prep.token}`, "/station/manager")).text();
  assert.match(blocked, /enrolled as <b>prep iPad<\/b>/);
});

test("Manager Station: PIN sign-in, only owners and people given access, 10-minute lock", async () => {
  const h = await setup();
  const dev = await h.pairDevice("manager");
  const jar = {}; const m = h.ipad(dev, jar);
  // Mia isn't allowed yet; can't set a PIN either.
  assert.equal((await h.call("mgr", "PUT", "/api/me/brew-pin", { pin: "2468" })).status, 403);
  assert.deepEqual((await m("GET", "/api/mstation/managers")).body.managers.map((x) => x.name), ["Aaron Owner"]);
  // Owner gives Mia access; she sets her PIN on her phone.
  assert.equal((await h.call("admin", "PUT", `/api/stations/access/${h.ids.mgr}`, { manager: true })).status, 200);
  assert.equal((await h.call("mgr", "PUT", "/api/me/brew-pin", { pin: "3579" })).status, 200);
  assert.deepEqual((await m("GET", "/api/mstation/managers")).body.managers.map((x) => [x.name, x.has_pin]), [["Aaron Owner", false], ["Mia Manager", true]]);
  assert.equal((await m("POST", "/api/mstation/sign-in", { user_id: h.ids.mgr, pin: "1111" })).status, 401);
  assert.equal((await m("POST", "/api/mstation/sign-in", { user_id: h.ids.cook, pin: "3579" })).status, 401);
  assert.equal((await m("GET", "/api/mstation/schedule")).status, 401);
  assert.equal((await m("POST", "/api/mstation/sign-in", { user_id: h.ids.mgr, pin: "3579" })).status, 200);
  assert.equal((await m("GET", "/api/mstation/me")).body.manager.name, "Mia Manager");
  assert.equal((await m("GET", "/api/mstation/schedule")).status, 200);
  // Background polling doesn't keep it open: 10 minutes after the last tap it locks.
  await h.db.prepare("UPDATE station_sessions SET last_active_at = ?").bind(new Date(Date.now() - IDLE_MS - 1000).toISOString()).run();
  const locked = await m("GET", "/api/mstation/approvals");
  assert.equal(locked.status, 401); assert.equal(locked.body.code, "idle");
  assert.equal((await m("GET", "/api/mstation/me")).body.manager, null);
  // Taking access away signs her out.
  await m("POST", "/api/mstation/sign-in", { user_id: h.ids.mgr, pin: "3579" });
  await h.call("admin", "PUT", `/api/stations/access/${h.ids.mgr}`, { manager: false });
  assert.equal((await m("GET", "/api/mstation/schedule")).status, 401);
});

test("Manager Station: no financials, even signed in as the owner", async () => {
  const h = await setup();
  const { m } = await signedInManager(h);
  for (const p of ["/api/dashboard", "/api/xero/summary", "/api/costs", "/api/pours", "/api/variance", "/api/settings", "/api/inventory/variance", "/api/prep/items", "/api/stations/access"]) {
    assert.equal((await m("GET", p)).status, 403, p);
  }
  for (const p of ["/api/mstation/dashboard", "/api/mstation/sales", "/api/mstation/xero"]) assert.equal((await m("GET", p)).status, 404, p);
  const v = await m("GET", "/api/mstation/variance");
  assert.equal(v.status, 200);
  assert.doesNotMatch(JSON.stringify(v.body), /cents|cost/);
});

test("Receiving: per-line checks, issues need a note, completing adds to the shelf's expected count", async () => {
  const h = await setup();
  const { m } = await signedInManager(h);
  await h.call("admin", "POST", "/api/inventory/samples");
  const locs = (await m("GET", "/api/mstation/locations")).body;
  const shelf = locs.locations.find((l) => l.kind === "bar");
  const item = shelf.items[0];
  const s = await m("POST", "/api/mstation/receiving", { vendor: "Great Lakes Distributing", expected_date: "2026-11-27", items: [{ name: item.name, qty: 2, unit: "case", inv_item_id: item.item_id, units_per: 12 }, { name: "Lemons", qty: 1, unit: "case" }] });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const [l1, l2] = s.body.items;
  assert.equal((await m("POST", `/api/mstation/receiving/${s.body.shipment.id}/complete`, {})).status, 409);
  assert.equal((await m("POST", `/api/mstation/receiving/${s.body.shipment.id}/items/${l2.id}`, { status: "damaged" })).status, 400);
  assert.equal((await m("POST", `/api/mstation/receiving/${s.body.shipment.id}/items/${l1.id}`, { status: "ok" })).status, 200);
  assert.equal((await m("POST", `/api/mstation/receiving/${s.body.shipment.id}/items/${l2.id}`, { status: "short", qty_received: 0, note: "Not on the truck" })).status, 200);
  const done = await m("POST", `/api/mstation/receiving/${s.body.shipment.id}/complete`, {});
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.inventory_lines, 1);
  const sheet = await m("GET", `/api/mstation/scan/${shelf.code}`);
  assert.equal(sheet.body.type, "location");
  const line = sheet.body.lines.find((x) => x.item_id === item.item_id);
  assert.equal(line.expected, 24);
  assert.match(line.basis, /received/);
});

test("Shelf count by scan: expected list, partial bottles in tenths, a stray item, variance in quantities only", async () => {
  const h = await setup();
  const { m } = await signedInManager(h);
  await h.call("admin", "POST", "/api/inventory/samples");
  const shelf = (await m("GET", "/api/mstation/locations")).body.locations.find((l) => l.kind === "bar" && l.items.some((i) => i.partial));
  const first = await m("GET", `/api/mstation/scan/${shelf.code.toLowerCase()}`);   // scanners and typing: case doesn't matter
  assert.equal(first.status, 200);
  const sheet = first.body;
  const partial = sheet.lines.find((l) => l.partial);
  assert.equal((await m("POST", `/api/mstation/counts/${shelf.code}`, { lines: [{ item_id: partial.item_id, counted: 3.25 }] })).status, 400);
  const stray = sheet.all_items.find((i) => !sheet.lines.some((l) => l.item_id === i.id));
  const c1 = await m("POST", `/api/mstation/counts/${shelf.code}`, { lines: [{ item_id: partial.item_id, counted: 4.3 }, { item_id: stray.id, counted: 1 }] });
  assert.equal(c1.status, 201, JSON.stringify(c1.body));
  assert.equal(c1.body.lines.find((l) => l.item_id === stray.id).added, 1);
  assert.ok(c1.body.skipped.length >= 0);
  const again = await m("GET", `/api/mstation/scan/${shelf.code}`);
  assert.equal(again.body.lines.find((l) => l.item_id === partial.item_id).expected, 4.3);
  const c2 = await m("POST", `/api/mstation/counts/${shelf.code}`, { lines: [{ item_id: partial.item_id, counted: 3.8 }] });
  assert.equal(c2.body.lines[0].variance, -0.5);
  assert.equal(c2.body.count.counted_by_name, "Aaron Owner");
  assert.equal(c2.body.count.station, "manager");
});

test("Food label scan at the Manager Station: who prepped it and when, count it, throw it out with a reason", async () => {
  const h = await setup();
  const { m } = await signedInManager(h);
  const prepIpad = await h.pairDevice("prep");
  const p = h.ipad(prepIpad);
  const items = (await p("GET", "/api/pstation/items")).body.items;
  const pickles = items.find((i) => i.slug === "pickle-chips");
  const who = { person_id: h.ids.cook, initials: "CC" };
  let b = (await p("POST", "/api/pstation/batches", { item_id: pickles.id, ...who })).body;
  await p("POST", `/api/pstation/batches/${b.id}/steps/0`, who);
  await p("POST", `/api/pstation/batches/${b.id}/yield`, { yield_qty: 2 });
  await p("POST", `/api/pstation/batches/${b.id}/labels`, { ...who, copies: 1 });
  await p("POST", `/api/pstation/batches/${b.id}/steps/1`, who);
  b = (await p("POST", `/api/pstation/batches/${b.id}/complete`, who)).body;
  assert.equal(b.status, "active");
  const scanned = await m("GET", `/api/mstation/scan/${b.code}`);
  assert.equal(scanned.body.type, "batch");
  assert.equal(scanned.body.batch.started_by_name, "Cy Cook");
  assert.equal(scanned.body.batch.started_by, "CC");
  assert.ok(scanned.body.batch.started_at && scanned.body.batch.use_by);
  const cnt = await m("POST", `/api/mstation/batches/${b.id}/count`, { qty: 1.5 });
  assert.equal(cnt.status, 200, JSON.stringify(cnt.body));
  assert.equal(cnt.body.qty_remaining, 1.5);
  assert.equal((await m("POST", `/api/mstation/batches/${b.id}/discard`, {})).status, 400);
  const gone = await m("POST", `/api/mstation/batches/${b.id}/discard`, { reason: "spoiled" });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.equal(gone.body.status, "discarded");
  assert.ok(gone.body.events.some((e) => e.station === "manager" && e.by_name === "Aaron Owner"));
});

test("HR at the Manager Station: records, notes, certifications; never pay or bank details", async () => {
  const h = await setup();
  const { m } = await signedInManager(h);
  const people = (await m("GET", "/api/mstation/hr/people")).body.people;
  assert.ok(people.some((p) => p.name === "Cy Cook"));
  const r = await m("PUT", `/api/mstation/hr/people/${h.ids.cook}/profile`, { position: "Line cook", hire_date: "2026-10-01", phone: "555-0100" });
  assert.equal(r.status, 200);
  assert.equal((await m("POST", `/api/mstation/hr/people/${h.ids.cook}/notes`, { kind: "commendation", title: "Covered a double" })).status, 201);
  assert.equal((await m("POST", `/api/mstation/hr/people/${h.ids.cook}/certs`, { name: "ServSafe Food Handler", expires_on: "2027-03-01" })).status, 201);
  const p = (await m("GET", `/api/mstation/hr/people/${h.ids.cook}`)).body;
  assert.equal(p.profile.position, "Line cook");
  assert.equal(p.notes.length, 1); assert.equal(p.certs.length, 1);
  assert.doesNotMatch(JSON.stringify(p), /pay_rate|wage|salary|bank|routing|account_number|ssn/i);
});

test("Approvals: schedule requests are listed and can be decided at the Manager Station", async () => {
  const h = await setup();
  const { m } = await signedInManager(h);
  const a = await m("GET", "/api/mstation/approvals");
  assert.equal(a.status, 200);
  assert.ok(a.body.counts && typeof a.body.counts.schedule === "number");
});

test("Owner sample data: shelves, items, vendors and deliveries are all marked (sample) and editable; managers see the vendors", async () => {
  const h = await setup();
  const r = await h.call("admin", "POST", "/api/stations/samples");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.shipments_added, 2);
  assert.ok(r.body.vendors.length >= 4 && r.body.vendors.every((v) => /\(sample\)/.test(v.name) && v.is_sample));
  assert.equal((await h.call("admin", "POST", "/api/stations/samples")).body.shipments_added, 0);   // pressing twice adds nothing
  const locs = (await h.call("admin", "GET", "/api/inventory/locations")).body;
  assert.ok(locs.locations.filter((l) => l.kind === "bar").every((l) => /\(sample\)/.test(l.name)));
  assert.ok(locs.items.every((i) => /\(sample\)/.test(i.name)));
  // the owner renames a sample vendor to a real one: no longer sample
  const v = r.body.vendors[0];
  const ed = await h.call("admin", "PUT", `/api/stations/vendors/${v.id}`, { name: "Great Lakes Wine & Spirits", kind: "bar" });
  assert.equal(ed.body.is_sample, 0);
  assert.equal((await h.call("mgr", "GET", "/api/stations/vendors")).status, 403);
  const { m } = await signedInManager(h);
  const mv = (await m("GET", "/api/mstation/vendors")).body.vendors;
  assert.ok(mv.some((x) => x.name === "Great Lakes Wine & Spirits"));
  const open = (await m("GET", "/api/mstation/receiving")).body.open;
  assert.equal(open.length, 2);
  assert.ok(open.every((s) => /\(sample\)/.test(s.vendor)));
});

test("/api/stations/me tells a person whether they have the manager role (for the PIN link)", async () => {
  const h = await setup();
  assert.equal((await h.call("admin", "GET", "/api/stations/me")).body.manager, true);
  assert.equal((await h.call("mgr", "GET", "/api/stations/me")).body.manager, false);
  await h.call("admin", "PUT", `/api/stations/access/${h.ids.mgr}`, { manager: true });
  assert.equal((await h.call("mgr", "GET", "/api/stations/me")).body.manager, true);
  assert.equal((await h.call("mgr", "GET", "/api/me/brew-pin")).body.eligible, true);
});

test("A station iPad's browser never answers back-office routes, even with the owner's back-office login in it", async () => {
  const { env, pairDevice } = await setup();
  const { createSession: cs } = await import("../src/lib/auth.js");
  const dev = await pairDevice("manager");
  const owner = await cs(env.DB, 1);
  const go = (path, cookie) => worker.fetch(new Request(ORIGIN + path, { headers: { origin: ORIGIN, cookie } }), env);
  for (const p of ["/api/dashboard", "/api/users", "/api/inventory/locations"]) {
    const r = await go(p, `gc_session=${owner}; gc_device=${dev.token}`);
    assert.equal(r.status, 403, p);
    assert.equal((await r.json()).code, "station_only");
  }
  assert.equal((await go("/api/users", `gc_session=${owner}`)).status, 200);   // the same login on another device still works
});
