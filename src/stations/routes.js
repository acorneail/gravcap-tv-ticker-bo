// Routes for the station iPads and their owner-area setup.
//   /api/stations/*, /api/prep/*, /api/inventory/*, /api/receiving/*  owner/admin (back office)
//   /api/mstation/*   Manager Station: enrolled 'manager' iPad + a signed-in manager (PIN, 10 min idle lock)
//   /api/pstation/*   Prep Station: enrolled 'prep' iPad; each action names the person doing it
// The route table gives a station device nothing outside its own prefix (devices.js ALLOWED is empty for both),
// so the financial endpoints (dashboard, Xero, costs, pours, variance, uploads, settings) answer 403 on a station.
import { HttpError, json, readJson, isoDate } from "../lib/http.js";
import { dateInTz, addDays, mondayOf, DEFAULT_TZ } from "../lib/time.js";
import { clientIp } from "../lib/auth.js";
import {
  requireStation, managerPrincipal, managerEligible, managerSignIn, managerSignOut, listStationManagers, IDLE_MS, photoResponse, savePhoto
} from "./core.js";
import * as prep from "./prep.js";
import * as inv from "./inventory.js";
import * as rec from "./receiving.js";
import * as hr from "./hr.js";
import * as vid from "./videos.js";
import * as vend from "./vendors.js";
import * as tasks from "./tasks.js";
import { listRequests, decideRequest, pendingCount } from "../schedule.js";
import { addShift, editShift, removeShift, listPendingSquare } from "../shifts.js";
import { listSubmissions, decideSubmission, submissionDetail } from "../recipes.js";
import { listCookSubmissions, decideCookSubmission, cookSubmissionDetail } from "../cookRecipes.js";
import { countersign } from "../hr-docs.js";

const tz = (env) => env.BUSINESS_TZ || DEFAULT_TZ;

export async function scheduleWeek(env, weekParam) {
  const today = dateInTz(new Date(), tz(env));
  const week = mondayOf(weekParam ? isoDate(weekParam, "week") : today);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const shifts = (await env.DB.prepare(
    "SELECT id, team_member_id, job_title, note, start_at, end_at, is_example, pending_square, edited_by_name, edited_at FROM shifts WHERE status != 'REMOVED' AND start_at >= ? AND start_at < ? ORDER BY start_at"
  ).bind(new Date(Date.parse(addDays(week, -1) + "T00:00:00Z")).toISOString(), new Date(Date.parse(addDays(week, 8) + "T00:00:00Z")).toISOString()).all()).results
    .map((s) => ({ ...s, date: dateInTz(new Date(s.start_at), tz(env)) }))
    .filter((s) => s.date >= days[0] && s.date <= days[6]);
  const team = (await env.DB.prepare("SELECT id, name, job_title, is_example FROM team_members WHERE status = 'ACTIVE' ORDER BY name").all()).results;
  return { week, days, today, team, shifts, pending_square: await listPendingSquare(env), timezone: tz(env) };
}

async function approvals(env, user) {
  const db = env.DB;
  const [reqs, drinks, cooks, people] = await Promise.all([
    listRequests(env, "pending"), listSubmissions(db, user, "pending"), listCookSubmissions(db, user, "pending"), hr.hrPeople(env)
  ]);
  const ov = await (await import("../hr-docs.js")).adminOverview(env);
  const sigs = [];
  for (const d of ov.docs) for (const p of d.people) if (p.status === "signed" && p.signature_id) sigs.push({ signature_id: p.signature_id, doc_title: d.title, name: p.name, user_id: p.user_id, signed_at: p.signed_at });
  return { schedule: reqs, drink_recipes: drinks.submissions || [], cook_recipes: cooks.submissions || [], countersign: sigs, people_count: people.people.length,
    counts: { schedule: reqs.length, recipes: (drinks.submissions || []).length + (cooks.submissions || []).length, countersign: sigs.length } };
}

async function scan(db, code, station) {
  const c = prep.normalizeScan(code);
  if (!c) throw new HttpError(400, "Scan a label or type the code.");
  if (/^L\d{4,}$/.test(c)) {
    const sheet = await inv.countSheet(db, c);
    if (station === "prep" && sheet.location.kind !== "food") throw new HttpError(403, "Bar shelves are counted at the Manager Station.");
    return { type: "location", ...sheet };
  }
  return { type: "batch", batch: await prep.batchDetail(db, c) };
}

export function registerStationRoutes(route) {
  // ---------------- owner / admin ----------------
  // Any signed-in person: can they sign in on the Manager iPad? (Shows the "Manager iPad PIN" link on their page.)
  route("GET", "/api/stations/me", "any", async ({ env, user }) => json({ manager: await managerEligible(env.DB, user) }));
  route("GET", "/api/stations/access", "admin", async ({ env }) => {
    const rows = (await env.DB.prepare(
      `SELECT u.id, u.name, u.role, EXISTS (SELECT 1 FROM station_access a WHERE a.user_id = u.id AND a.station = 'manager') AS manager,
              EXISTS (SELECT 1 FROM brewer_pins p WHERE p.user_id = u.id) AS has_pin FROM users u WHERE u.disabled = 0 ORDER BY u.role = 'admin' DESC, u.name`
    ).all()).results;
    return json({ people: rows.map((r) => ({ id: r.id, name: r.name, role: r.role, manager: r.role === "admin" || !!r.manager, always: r.role === "admin", has_pin: !!r.has_pin })) });
  });
  route("PUT", "/api/stations/access/:id", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request);
    const u = await env.DB.prepare("SELECT id, role FROM users WHERE id = ? AND disabled = 0").bind(+params.id).first();
    if (!u) throw new HttpError(404, "Person not found.");
    if (u.role === "admin") throw new HttpError(400, "Owners and admins can always sign in at the Manager Station.");
    if (b.manager) await env.DB.prepare("INSERT OR IGNORE INTO station_access (user_id, station, granted_by, granted_by_name) VALUES (?, 'manager', ?, ?)").bind(u.id, user.id, user.name).run();
    else await env.DB.batch([env.DB.prepare("DELETE FROM station_access WHERE user_id = ? AND station = 'manager'").bind(u.id), env.DB.prepare("DELETE FROM station_sessions WHERE user_id = ?").bind(u.id)]);
    return json({ ok: true });
  });

  // ---------------- tasks: back office (owner + managers) and each person's own list ----------------
  const bo = (method, path, handler) => route(method, "/api/tasks" + path, "any", async (ctx) => {
    if (!(await managerEligible(ctx.env.DB, ctx.user))) throw new HttpError(403, "Owners and managers assign tasks.");
    return handler({ ...ctx, owner: ctx.user.role === "admin" });
  });
  route("GET", "/api/tasks/mine", "any", async ({ env, user, url }) => json(await tasks.taskList(env.DB, { userId: user.id, date: url.searchParams.get("date"), tz: tz(env) })));
  route("POST", "/api/tasks/:id/check", "any", async ({ env, user, params, request }) => json(await tasks.markDone(env.DB, +params.id, await readJson(request), { id: user.id, name: user.name, station: "phone" }, { tz: tz(env) })));
  bo("GET", "/options", async ({ env, owner }) => json(await tasks.assignOptions(env.DB, { owner })));
  bo("GET", "/board", async ({ env, url, owner }) => { const r = await tasks.taskList(env.DB, { date: url.searchParams.get("date"), tz: tz(env) }); if (!owner) r.tasks = r.tasks.filter((t) => t.kind !== "count"); return json(tasks.resummarize(r)); });
  bo("GET", "/assignments", async ({ env, owner }) => json(await tasks.assignmentList(env.DB, { owner })));
  bo("POST", "/assign", async ({ env, user, request, owner }) => json(await tasks.createAssignment(env.DB, user, await readJson(request), { owner, tz: tz(env) }), 201));
  bo("DELETE", "/assign/:id", async ({ env, user, params, owner }) => json(await tasks.removeAssignment(env.DB, user, +params.id, { owner })));
  bo("POST", "/assign/:id/done", async ({ env, user, params, request }) => json(await tasks.markDone(env.DB, +params.id, await readJson(request), { id: user.id, name: user.name, station: "back office" }, { manager: true, tz: tz(env) })));
  route("GET", "/api/side-work", "admin", async ({ env }) => json(await tasks.listSideWork(env.DB, { all: true })));
  route("POST", "/api/side-work", "admin", async ({ env, request }) => json(await tasks.saveSideWork(env.DB, null, await readJson(request)), 201));
  route("PUT", "/api/side-work/:id", "admin", async ({ env, params, request }) => json(await tasks.saveSideWork(env.DB, +params.id, await readJson(request))));
  route("DELETE", "/api/side-work/:id", "admin", async ({ env, params }) => json(await tasks.removeSideWork(env.DB, +params.id)));

  route("GET", "/api/prep/items", "admin", async ({ env }) => json(await prep.listPrepItems(env.DB, { all: true })));
  route("POST", "/api/prep/items", "admin", async ({ env, user, request }) => json(await prep.savePrepItem(env.DB, user, null, await readJson(request), { env }), 201));
  route("PUT", "/api/prep/items/:id", "admin", async ({ env, user, params, request }) => json(await prep.savePrepItem(env.DB, user, +params.id, await readJson(request), { env })));
  // Step videos: owner only, back office only. (The Prep Station has play routes and nothing else.)
  route("POST", "/api/prep/videos/youtube", "admin", async ({ request }) => { const b = await readJson(request); return json(await vid.youtubeVideo(b.url, { start: b.start, end: b.end })); });
  route("POST", "/api/prep/videos", "admin", async ({ env, user, request }) => json(await vid.startUpload(env, user, await readJson(request)), 201));
  route("PUT", "/api/prep/videos/:id/chunks/:idx", "admin", async ({ env, params, request }) => json(await vid.putChunk(env, +params.id, params.idx, request)));
  route("POST", "/api/prep/videos/:id/finish", "admin", async ({ env, params }) => json(await vid.finishUpload(env, +params.id)));
  route("GET", "/api/prep/videos/:id", "admin", async ({ env, params, request }) => vid.streamVideo(env, +params.id, request));
  route("POST", "/api/prep/photos", "admin", async ({ env, user, request }) => json({ id: await savePhoto(env.DB, (await readJson(request, 1_000_000)).photo, "prep", user.name) }, 201));
  route("GET", "/api/prep/log", "admin", async ({ env }) => {
    const batches = (await env.DB.prepare("SELECT id, batch_no, item_name, status, source, started_at, started_by_name, completed_at, yield_qty, yield_unit, qty_remaining, use_by, location_name FROM prep_batches ORDER BY id DESC LIMIT 200").all()).results;
    const labels = (await env.DB.prepare("SELECT l.*, b.batch_no, b.item_name FROM prep_labels l JOIN prep_batches b ON b.id = l.batch_id ORDER BY l.id DESC LIMIT 200").all()).results;
    return json({ batches, labels, inventory: await prep.activeFoodBatches(env.DB) });
  });
  route("GET", "/api/station-photos/:id", "admin", async ({ env, params }) => photoResponse(env.DB, params.id));

  route("GET", "/api/inventory/locations", "admin", async ({ env }) => { await prep.ensurePrepSeeded(env.DB); return json(await inv.listLocations(env.DB)); });
  route("POST", "/api/inventory/locations", "admin", async ({ env, request }) => json(await inv.saveLocation(env.DB, null, await readJson(request)), 201));
  route("PUT", "/api/inventory/locations/:id", "admin", async ({ env, params, request }) => json(await inv.saveLocation(env.DB, +params.id, await readJson(request))));
  route("POST", "/api/inventory/items", "admin", async ({ env, request }) => json(await inv.saveInvItem(env.DB, null, await readJson(request)), 201));
  route("PUT", "/api/inventory/items/:id", "admin", async ({ env, params, request }) => json(await inv.saveInvItem(env.DB, +params.id, await readJson(request))));
  route("POST", "/api/inventory/samples", "admin", async ({ env }) => json(await inv.loadBarSamples(env.DB)));
  route("GET", "/api/inventory/counts", "admin", async ({ env }) => json(await inv.countHistory(env.DB)));
  route("GET", "/api/inventory/counts/:id", "admin", async ({ env, params }) => json(await inv.countDetail(env.DB, +params.id)));
  route("GET", "/api/inventory/variance", "admin", async ({ env, url }) => json(await inv.ownerVariance(env.DB, { days: Math.min(365, +url.searchParams.get("days") || 30) })));

  route("GET", "/api/stations/vendors", "admin", async ({ env }) => json(await vend.listVendors(env.DB, { all: true })));
  route("POST", "/api/stations/vendors", "admin", async ({ env, request }) => json(await vend.saveVendor(env.DB, null, await readJson(request)), 201));
  route("PUT", "/api/stations/vendors/:id", "admin", async ({ env, params, request }) => json(await vend.saveVendor(env.DB, +params.id, await readJson(request))));
  route("DELETE", "/api/stations/vendors/:id", "admin", async ({ env, params }) => json(await vend.removeVendor(env.DB, +params.id)));
  route("POST", "/api/stations/samples", "admin", async ({ env, user }) => { await prep.ensurePrepSeeded(env.DB); return json(await vend.loadStationSamples(env.DB, user)); });
  route("GET", "/api/receiving", "admin", async ({ env }) => json(await rec.listShipments(env.DB)));
  route("POST", "/api/receiving", "admin", async ({ env, user, request }) => json(await rec.createShipment(env.DB, user, await readJson(request)), 201));
  route("GET", "/api/receiving/:id", "admin", async ({ env, params }) => json(await rec.shipmentDetail(env.DB, +params.id)));
  route("POST", "/api/receiving/:id/cancel", "admin", async ({ env, user, params }) => json(await rec.cancelShipment(env.DB, user, +params.id)));

  // ---------------- Manager Station ----------------
  route("GET", "/api/mstation/me", null, async ({ env, request }) => {
    const dev = await requireStation(env.DB, request, "manager");
    let manager = null;
    try { const u = await managerPrincipal(env.DB, request); manager = { id: u.id, name: u.name, owner: !!u.owner }; } catch (e) { if (!(e instanceof HttpError) || e.status !== 401) throw e; }
    return json({ device: { name: dev.name }, manager, idle_seconds: IDLE_MS / 1000 });
  });
  route("GET", "/api/mstation/managers", null, async ({ env, request }) => json(await listStationManagers(env.DB, request)));
  route("POST", "/api/mstation/sign-in", null, async ({ env, request }) => managerSignIn(env.DB, request, await readJson(request)));
  route("POST", "/api/mstation/sign-out", null, async ({ env, request }) => { const b = await readJson(request).catch(() => ({})); return managerSignOut(env.DB, request, b && b.reason === "idle" ? "idle" : "manual"); });

  // Signed-in manager only. Background refreshes (GET) don't count as use; taps (POST/PUT/DELETE) do. Same as the Brew iPad.
  const m = (method, path, handler) => route(method, "/api/mstation" + path, null, async (ctx) => {
    const user = await managerPrincipal(ctx.env.DB, ctx.request, { touch: method !== "GET" });
    return handler({ ...ctx, user, actor: { id: user.id, name: user.name, initials: prep.defaultInitials(user.name), station: "manager" } });
  });
  m("POST", "/ping", async () => json({ ok: true }));
  m("GET", "/schedule", async ({ env, url }) => json(await scheduleWeek(env, url.searchParams.get("week"))));
  m("POST", "/shifts", async ({ env, user, request }) => json(await addShift(env, user, await readJson(request)), 201));
  m("PUT", "/shifts/:id", async ({ env, user, params, request }) => json(await editShift(env, user, params.id, await readJson(request))));
  m("DELETE", "/shifts/:id", async ({ env, user, params }) => json(await removeShift(env, user, params.id)));
  m("GET", "/approvals", async ({ env, user }) => json(await approvals(env, user)));
  m("POST", "/requests/:id/decide", async ({ env, user, params, request }) => json(await decideRequest(env, user, +params.id, await readJson(request))));
  m("GET", "/recipe-submissions/:id", async ({ env, user, params }) => json(await submissionDetail(env.DB, user, +params.id)));
  m("POST", "/recipe-submissions/:id/decide", async ({ env, user, params, request }) => json(await decideSubmission(env.DB, user, +params.id, await readJson(request))));
  m("GET", "/cook-submissions/:id", async ({ env, user, params }) => json(await cookSubmissionDetail(env.DB, user, +params.id)));
  m("POST", "/cook-submissions/:id/decide", async ({ env, user, params, request }) => json(await decideCookSubmission(env.DB, user, +params.id, await readJson(request))));
  m("POST", "/hr/signatures/:id/countersign", async ({ env, user, params, request }) => json(await countersign(env, user, params.id, await readJson(request), { ip: clientIp(request), userAgent: request.headers.get("user-agent") || "" })));

  m("GET", "/vendors", async ({ env }) => json(await vend.listVendors(env.DB)));
  m("GET", "/receiving", async ({ env }) => json(await rec.listShipments(env.DB)));
  m("POST", "/receiving", async ({ env, user, request }) => json(await rec.createShipment(env.DB, user, await readJson(request)), 201));
  m("GET", "/receiving/:id", async ({ env, params }) => json(await rec.shipmentDetail(env.DB, +params.id)));
  m("POST", "/receiving/:id/items/:itemId", async ({ env, user, params, request }) => json(await rec.checkLine(env.DB, user, +params.id, +params.itemId, await readJson(request, 1_000_000))));
  m("POST", "/receiving/:id/complete", async ({ env, user, params, request }) => json(await rec.completeShipment(env.DB, user, +params.id, await readJson(request))));
  m("GET", "/photos/:id", async ({ env, params }) => photoResponse(env.DB, params.id));

  m("GET", "/hr/people", async ({ env }) => json(await hr.hrPeople(env)));
  m("GET", "/hr/people/:id", async ({ env, params }) => json(await hr.hrPerson(env, +params.id)));
  m("PUT", "/hr/people/:id/profile", async ({ env, user, params, request }) => json(await hr.saveProfile(env, user, +params.id, await readJson(request))));
  m("POST", "/hr/people/:id/notes", async ({ env, user, params, request }) => json(await hr.addNote(env, user, +params.id, await readJson(request)), 201));
  m("POST", "/hr/people/:id/certs", async ({ env, user, params, request }) => json(await hr.addCert(env, user, +params.id, await readJson(request)), 201));
  m("DELETE", "/hr/certs/:id", async ({ env, user, params }) => json(await hr.removeCert(env, user, +params.id)));

  m("GET", "/tasks/options", async ({ env, user }) => json(await tasks.assignOptions(env.DB, { owner: user.owner })));
  m("GET", "/tasks/board", async ({ env, url, user }) => { const r = await tasks.taskList(env.DB, { date: url.searchParams.get("date"), tz: tz(env) }); if (!user.owner) r.tasks = r.tasks.filter((t) => t.kind !== "count" || t.assignee_id === user.id); return json(tasks.resummarize(r)); });
  m("GET", "/tasks/mine", async ({ env, user }) => json(await tasks.taskList(env.DB, { userId: user.id, tz: tz(env) })));
  m("GET", "/tasks/assignments", async ({ env, user }) => json(await tasks.assignmentList(env.DB, { owner: user.owner })));
  m("POST", "/tasks", async ({ env, user, request }) => json(await tasks.createAssignment(env.DB, user, await readJson(request), { owner: user.owner, tz: tz(env) }), 201));
  m("DELETE", "/tasks/:id", async ({ env, user, params }) => json(await tasks.removeAssignment(env.DB, user, +params.id, { owner: user.owner })));
  m("POST", "/tasks/:id/done", async ({ env, user, params, request }) => json(await tasks.markDone(env.DB, +params.id, await readJson(request), { id: user.id, name: user.name, station: "manager iPad" }, { manager: true, tz: tz(env) })));

  m("GET", "/scan/:code", async ({ env, params }) => json(await scan(env.DB, params.code, "manager")));
  m("GET", "/locations", async ({ env }) => { await prep.ensurePrepSeeded(env.DB); return json(await inv.listLocations(env.DB)); });
  m("POST", "/counts/:code", async ({ env, params, request, actor }) => json(await inv.submitCount(env.DB, params.code, await readJson(request), actor), 201));
  m("GET", "/counts", async ({ env }) => json(await inv.countHistory(env.DB)));
  m("GET", "/counts/:id", async ({ env, params }) => json(await inv.countDetail(env.DB, +params.id)));
  m("GET", "/variance", async ({ env, url }) => json(await inv.varianceReport(env.DB, { days: Math.min(365, +url.searchParams.get("days") || 30) })));   // quantities only
  m("GET", "/videos/:id", async ({ env, params, request }) => vid.streamVideo(env, +params.id, request));   // play only (batch info from a scan)
  m("GET", "/inventory", async ({ env }) => json({ batches: await prep.activeFoodBatches(env.DB) }));
  m("POST", "/batches/:id/:action", async ({ env, params, request, actor }) => {
    if (!["count", "move", "used", "discard"].includes(params.action)) throw new HttpError(404, "Not found.");
    return json(await prep.batchAction(env.DB, +params.id, params.action, await readJson(request), actor));
  });

  // ---------------- Prep Station ----------------
  const p = (method, path, handler) => route(method, "/api/pstation" + path, null, async (ctx) => {
    const dev = await requireStation(ctx.env.DB, ctx.request, "prep");
    return handler({ ...ctx, dev });
  });
  p("GET", "/me", async ({ env, dev }) => json({ device: { name: dev.name }, people: await prep.prepPeople(env.DB) }));
  p("GET", "/today", async ({ env }) => json(await prep.prepToday(env.DB)));
  p("GET", "/items", async ({ env }) => json(await prep.listPrepItems(env.DB, { station: true })));
  p("GET", "/videos/:id", async ({ env, params, request }) => vid.streamVideo(env, +params.id, request));   // play only
  p("GET", "/items/:id/batches", async ({ env, params }) => json(await prep.recentBatches(env.DB, +params.id)));
  p("POST", "/batches", async ({ env, dev, request }) => json(await prep.startBatch(env.DB, env, dev, await readJson(request)), 201));
  p("GET", "/batches/:id", async ({ env, params }) => json(await prep.batchDetail(env.DB, +params.id)));
  p("POST", "/batches/:id/steps/:idx", async ({ env, params, request }) => json(await prep.checkPrepStep(env.DB, +params.id, params.idx, await readJson(request))));
  p("POST", "/batches/:id/cooling", async ({ env, params, request }) => json(await prep.recordCooling(env.DB, +params.id, await readJson(request))));
  p("POST", "/batches/:id/portions", async ({ env, params, request }) => json(await prep.recordPortions(env.DB, +params.id, await readJson(request))));
  p("POST", "/batches/:id/yield", async ({ env, params, request }) => json(await prep.recordYield(env.DB, +params.id, await readJson(request))));
  p("POST", "/batches/:id/labels", async ({ env, params, request }) => json(await prep.printBatchLabels(env.DB, +params.id, await readJson(request))));
  p("POST", "/batches/:id/complete", async ({ env, params, request }) => json(await prep.completeBatch(env.DB, +params.id, await readJson(request))));
  p("POST", "/batches/:id/abandon", async ({ env, params, request }) => json(await prep.abandonBatch(env.DB, +params.id, await readJson(request))));
  p("POST", "/adhoc-labels", async ({ env, dev, request }) => json(await prep.adhocLabel(env.DB, env, dev, await readJson(request)), 201));
  // a cook's own list once they tap their name; checking off records their name and the time
  const cook = async (env, id) => { const who = (await prep.prepPeople(env.DB)).find((x) => x.id === +id); if (!who) throw new HttpError(400, "Tap your name first."); return who; };
  p("GET", "/tasks", async ({ env, url }) => { const who = await cook(env, url.searchParams.get("person_id")); return json(await tasks.taskList(env.DB, { userId: who.id, tz: tz(env) })); });
  p("POST", "/tasks/:id/done", async ({ env, params, request }) => { const b = await readJson(request); const who = await cook(env, b.person_id); return json(await tasks.markDone(env.DB, +params.id, b, { id: who.id, name: who.name, station: "prep" }, { tz: tz(env) })); });
  p("GET", "/scan/:code", async ({ env, params }) => json(await scan(env.DB, params.code, "prep")));
  p("GET", "/inventory", async ({ env }) => json({ batches: await prep.activeFoodBatches(env.DB), locations: (await prep.listPrepItems(env.DB)).locations }));
  p("POST", "/inv/:id/:action", async ({ env, params, request }) => {
    if (!["count", "move", "used", "discard"].includes(params.action)) throw new HttpError(404, "Not found.");
    const b = await readJson(request);
    const who = (await prep.prepPeople(env.DB)).find((x) => x.id === +b.person_id);
    if (!who) throw new HttpError(400, "Tap your name first.");
    return json(await prep.batchAction(env.DB, +params.id, params.action, b, { id: who.id, name: who.name, initials: who.initials, station: "prep" }));
  });
  p("POST", "/counts/:code", async ({ env, params, request }) => {
    const b = await readJson(request);
    const who = (await prep.prepPeople(env.DB)).find((x) => x.id === +b.person_id);
    if (!who) throw new HttpError(400, "Tap your name first.");
    const sheet = await inv.countSheet(env.DB, params.code);
    if (sheet.location.kind !== "food") throw new HttpError(403, "Bar shelves are counted at the Manager Station.");
    return json(await inv.submitCount(env.DB, params.code, b, { id: who.id, name: who.name, station: "prep" }), 201);
  });
}
