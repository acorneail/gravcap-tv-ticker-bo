// Kitchen and server iPads: Square orders -> food tickets -> checklist -> Ready -> Picked up.
// Ingest is the same for every source (example orders, webhook, polling): ticketFromOrder() then saveTicket().
import { HttpError, json, readJson } from "./lib/http.js";
import { dateInTz, DEFAULT_TZ } from "./lib/time.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import {
  DEFAULT_FOOD_CATEGORIES, squareCallFor, loadCatalog, findServer, fetchOrder, fetchOrdersSince, ticketFromOrder, verifySquareSignature
} from "./integrations/square-orders.js";
import { squareConfig } from "./integrations/square.js";
import { EX_TEAM } from "./fixtures.js";
import { withTicketVideos } from "./watch-videos.js";
import { recordDrinkOrder, dropDrinkExamples, sweepDueNudges } from "./drinks.js";
import { handleTimecardEvent, pollOpenTimecards } from "./hr-docs.js";

const POLL_EVERY_MS = 8000;
const STALE_OPEN_HOURS = 14;
const STALE_READY_HOURS = 8;
const tz = (env) => env.BUSINESS_TZ || DEFAULT_TZ;

// ---------------- settings ----------------
async function getSetting(db, key) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return r ? r.value : null;
}
async function putSetting(db, key, value) {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run();
}

export async function kitchenSettings(db) {
  let cats = null;
  try { cats = JSON.parse((await getSetting(db, "kitchen_food_categories")) || "null"); } catch { /* default */ }
  const warn = Number(await getSetting(db, "kitchen_warn_min")) || 8;
  const late = Number(await getSetting(db, "kitchen_late_min")) || 15;
  let food = Array.isArray(cats) && cats.length ? cats : DEFAULT_FOOD_CATEGORIES;
  // Manager overrides from the server ordering screen (category -> food | drink | none) apply here too, so the kitchen sees exactly what that screen promised.
  let over = {};
  try { over = JSON.parse((await getSetting(db, "pos_category_routes")) || "{}") || {}; } catch { /* none */ }
  const key = (c) => String(c).trim().toLowerCase();
  food = food.filter((c) => !over[key(c)] || over[key(c)] === "food");
  for (const [c, r] of Object.entries(over)) if (r === "food" && !food.some((f) => key(f) === c)) food.push(c.replace(/\b\w/g, (m) => m.toUpperCase()));
  return { food_categories: food, warn_min: warn, late_min: Math.max(late, warn + 1) };
}

// ---------------- saving tickets ----------------
function businessDate(env, placedAt) {
  // a bar that closes after midnight still counts those orders toward the evening they belong to
  return dateInTz(new Date(Date.parse(placedAt) - 5 * 3600000), tz(env));
}

/** Insert or update one ticket. Checks and Ready state survive updates from Square. Returns the status or null if skipped. */
export async function saveTicket(env, t, { isExample = false } = {}) {
  const db = env.DB;
  const existing = await db.prepare("SELECT * FROM kitchen_tickets WHERE order_id = ?").bind(t.order_id).first();
  if (existing && t.square_version != null && existing.square_version != null && t.square_version < existing.square_version) return existing.status; // stale event
  if (!t.items.length && !existing) return null; // nothing for the kitchen on this order
  const canceled = t.square_state === "CANCELED";
  if (!existing) {
    const bd = businessDate(env, t.placed_at);
    const next = (await db.prepare("SELECT COALESCE(MAX(order_no), 0) + 1 AS n FROM kitchen_tickets WHERE business_date = ?").bind(bd).first()).n;
    await db.prepare(
      `INSERT INTO kitchen_tickets (order_id, location_id, business_date, order_no, customer_no, customer_name, server_name, server_team_member_id, table_label, source,
         square_state, square_version, status, placed_at, square_updated_at, is_example)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(t.order_id, t.location_id, bd, next, t.customer_no, t.customer_name, t.server_name, t.server_team_member_id, t.table_label, t.source,
      t.square_state, t.square_version, canceled ? "canceled" : "open", t.placed_at, t.square_updated_at, isExample ? 1 : 0).run();
  } else {
    await db.prepare(
      `UPDATE kitchen_tickets SET customer_no = ?, customer_name = ?, server_name = COALESCE(?, server_name), server_team_member_id = COALESCE(?, server_team_member_id),
         table_label = ?, source = ?, square_state = ?, square_version = ?, square_updated_at = ?,
         status = CASE WHEN ? = 1 AND status IN ('open','ready') THEN 'canceled' ELSE status END WHERE order_id = ?`
    ).bind(t.customer_no, t.customer_name, t.server_name, t.server_team_member_id, t.table_label, t.source, t.square_state, t.square_version, t.square_updated_at, canceled ? 1 : 0, t.order_id).run();
  }
  // Items: keep the check marks of items that are still on the order; drop items that were removed.
  const have = (await db.prepare("SELECT uid FROM kitchen_ticket_items WHERE order_id = ?").bind(t.order_id).all()).results.map((r) => r.uid);
  const want = new Set(t.items.map((i) => i.uid));
  const stmts = [];
  for (const uid of have) if (!want.has(uid)) stmts.push(db.prepare("DELETE FROM kitchen_ticket_items WHERE order_id = ? AND uid = ?").bind(t.order_id, uid));
  for (const i of t.items) {
    stmts.push(db.prepare(
      `INSERT INTO kitchen_ticket_items (order_id, uid, position, name, variation, quantity, note, modifiers, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(order_id, uid) DO UPDATE SET position = excluded.position, name = excluded.name, variation = excluded.variation, quantity = excluded.quantity,
         note = excluded.note, modifiers = excluded.modifiers, category = excluded.category`
    ).bind(t.order_id, i.uid, i.position, i.name, i.variation, i.quantity, i.note, JSON.stringify(i.modifiers || []), i.category));
  }
  if (stmts.length) await db.batch(stmts);
  // A ready ticket that gets a new unchecked item goes back on the kitchen board.
  const cur = await db.prepare("SELECT status FROM kitchen_tickets WHERE order_id = ?").bind(t.order_id).first();
  if (cur && (cur.status === "ready" || cur.status === "picked_up")) {
    const left = (await db.prepare("SELECT COUNT(*) n FROM kitchen_ticket_items WHERE order_id = ? AND done_at IS NULL").bind(t.order_id).first()).n;
    // a new round on an open tab goes back on the board, and the clock restarts from when it was added
    if (left) await db.prepare("UPDATE kitchen_tickets SET status = 'open', ready_at = NULL, ready_by = NULL, picked_up_at = NULL, picked_up_by = NULL, placed_at = ? WHERE order_id = ?").bind(t.square_updated_at || isoNow(), t.order_id).run();
  }
  return cur ? cur.status : "open";
}

// ---------------- ingest from Square (webhook + polling) ----------------
async function ingestOrder(env, call, order, ctx) {
  // Orders the app sent keep their server (whoever takes payment later must not take over the ticket).
  const appTab = await env.DB.prepare("SELECT user_name, server_team_member_id, paid_at, paid_via, customer_name FROM pos_tabs WHERE order_id = ?").bind(order.id).first();
  // A tab paid on the register has its Square order canceled on purpose (so it isn't counted twice). The food is still the kitchen's to finish.
  if (appTab && appTab.paid_via === "register" && order.state === "CANCELED") order = { ...order, state: "OPEN" };
  const server = appTab ? { id: appTab.server_team_member_id, name: appTab.user_name } : order.state === "CANCELED" ? null : await findServer(env, call, order);
  const t = ticketFromOrder(order, { catalog: ctx.index, foodCategories: ctx.foodCategories, server });
  if (appTab && appTab.customer_name) t.customer_name = appTab.customer_name; // the loyalty guest the server attached
  const status = await saveTicket(env, t);
  // Drinks on the same order feed the check-in timer. A problem there must never stop the kitchen ticket.
  try { await recordDrinkOrder(env, order, { catalog: ctx.index, server }); } catch (e) { console.error("drink timer ingest failed", order.id, e && e.message); }
  return status;
}

async function liveContext(env, call, opts) {
  const { index, categories } = await loadCatalog(env, call, opts);
  const s = await kitchenSettings(env.DB);
  return { index, categories, foodCategories: s.food_categories };
}

/** Called by the webhook for one order id. */
export async function ingestOrderById(env, orderId) {
  const call = await squareCallFor(env);
  if (!call) throw new HttpError(409, "Square isn't connected yet.");
  const ctx = await liveContext(env, call);
  const order = await fetchOrder(call, orderId);
  await dropExamples(env.DB);
  return ingestOrder(env, call, order, ctx);
}

async function dropExamples(db) {
  await db.prepare("DELETE FROM kitchen_tickets WHERE is_example = 1").run();
  await db.prepare("DELETE FROM pos_tabs WHERE is_example = 1").run(); // bar tickets and sends go with them
  await dropDrinkExamples(db);
}

/** Polling fallback. Cheap when called often: at most one real poll every few seconds. */
export async function pollSquare(env, { force = false } = {}) {
  const db = env.DB;
  const call = await squareCallFor(env);
  if (!call) return { polled: false, reason: "fixture" };
  const last = Number(await getSetting(db, "kitchen_last_poll")) || 0;
  if (!force && Date.now() - last < POLL_EVERY_MS) return { polled: false, reason: "recent" };
  // claim the slot so two iPads asking at once make only one Square call
  const claim = await db.prepare("UPDATE settings SET value = ? WHERE key = 'kitchen_last_poll' AND value = ?").bind(String(Date.now()), String(last)).run();
  if (last && !claim.meta.changes && !force) return { polled: false, reason: "recent" };
  if (!last) await putSetting(db, "kitchen_last_poll", Date.now());
  const sinceRaw = await getSetting(db, "kitchen_poll_since");
  const since = sinceRaw || new Date(Date.now() - 6 * 3600000).toISOString();
  const ctx = await liveContext(env, call);
  const orders = await fetchOrdersSince(call, since);
  if (orders.length || sinceRaw == null) await dropExamples(db);
  let maxUpdated = since, n = 0;
  for (const o of orders) {
    try { await ingestOrder(env, call, o, ctx); n++; } catch (e) { console.error("kitchen ingest failed", o.id, e && e.message); }
    if (o.updated_at && o.updated_at > maxUpdated) maxUpdated = o.updated_at;
  }
  // overlap by two minutes so an order updated at the same instant as the last poll is never missed
  await putSetting(db, "kitchen_poll_since", new Date(Date.parse(maxUpdated) - 120000).toISOString());
  // Same poll also looks at open timecards, so clock-in alerts still fire if a webhook was missed.
  await pollOpenTimecards(env, call).catch((e) => console.error("timecard poll failed", e && e.message));
  return { polled: true, orders: n };
}

export async function handleWebhook(env, request) {
  const body = await request.text();
  const key = env.SQUARE_WEBHOOK_SIGNATURE_KEY;
  if (!key) throw new HttpError(503, "Square webhooks aren't set up yet.");
  const url = `${(env.APP_BASE_URL || new URL(request.url).origin).replace(/\/$/, "")}/api/square/webhook`;
  const ok = await verifySquareSignature({ url, body, signature: request.headers.get("x-square-hmacsha256-signature"), key });
  if (!ok) throw new HttpError(403, "Bad signature.");
  let evt;
  try { evt = JSON.parse(body); } catch { throw new HttpError(400, "Invalid JSON."); }
  const type = String(evt.type || "");
  // Event ticket orders, payments and refunds (src/events.js). Returns null for anything that isn't an event-ticket order. (events branch)
  const ticketEvt = await (await import("./events.js")).handleEventWebhook(env, evt);
  if (ticketEvt) return ticketEvt;
  // Someone started a shift in Square: tell the owners if they still owe signatures (src/hr-docs.js).
  if (type.startsWith("labor.timecard.") || type.startsWith("labor.shift.")) return handleTimecardEvent(env, evt);
  if (type.startsWith("terminal.checkout.")) return (await import("./pos-pay.js")).handleTerminalEvent(env, evt); // a Square Terminal payment for a tab changed
  if (!["order.created", "order.updated", "order.fulfillment.updated"].includes(type)) return { ok: true, ignored: type };
  const o = evt.data?.object || {};
  const orderId = evt.data?.id || o.order_created?.order_id || o.order_updated?.order_id || o.order_fulfillment_updated?.order_id;
  if (!orderId) return { ok: true, ignored: "no order id" };
  await ingestOrderById(env, orderId);
  await putSetting(env.DB, "kitchen_last_webhook", new Date().toISOString());
  await sweepDueNudges(env).catch((e) => console.error("drink sweep failed", e && e.message));
  return { ok: true };
}

// ---------------- example orders (fixture mode) ----------------
const EX_MENU = {
  "EX-V-burger": { item: "Pub Smash Burger & Fries", category: "Kitchen" }, "EX-V-wings": { item: "Wings (10)", category: "Kitchen" },
  "EX-V-rings": { item: "Onion Rings", category: "Kitchen" }, "EX-V-club": { item: "Club Sandwich", category: "Kitchen" },
  "EX-V-caesar": { item: "Caesar Salad", category: "Kitchen" }, "EX-V-soup": { item: "Soup of the Day (Cup)", category: "Kitchen" },
  "EX-V-grilled": { item: "Grilled Cheese", category: "Kitchen" }, "EX-V-reuben": { item: "Reuben", category: "Kitchen" },
  "EX-V-fries": { item: "Basket of Fries", category: "Kitchen" }, "EX-V-blt": { item: "BLT", category: "Kitchen" },
  "EX-V-ipa": { item: "House IPA (16 oz Pint)", category: "Draft Beer" }, "EX-V-pils": { item: "Gravel Pils (16 oz Pint)", category: "Draft Beer" },
  "EX-V-oldf": { item: "Oak & Gravel Old Fashioned", category: "Cocktails" }, "EX-V-cab": { item: "House Cabernet (Glass)", category: "Wine" }
};
export const exampleCatalog = () => new Map(Object.entries(EX_MENU));
export const exampleCategories = () => [...new Set(Object.values(EX_MENU).map((m) => m.category))].sort();

const line = (n, v, qty = 1, extra = {}) => ({ uid: `li-${n}`, catalog_object_id: v, name: EX_MENU[v].item, quantity: String(qty), ...extra });

/** Example orders in Square's Order shape, aged by `ageMin` minutes. Built from a fixed script so screenshots are repeatable. */
export function exampleOrders(now = new Date(), batch = "A") {
  const at = (min) => new Date(now.getTime() - min * 60000).toISOString();
  const defs = [
    { age: 19, ticket: "Cust 41 · Table 6", server: "EX-TM-sam", items: [line(0, "EX-V-burger", 2, { note: "One no onion", modifiers: [{ name: "Add bacon" }] }), line(1, "EX-V-rings"), line(2, "EX-V-ipa", 2)] },
    { age: 13, ticket: "Cust 42", server: "EX-TM-avery", recipient: "Pat M.", items: [line(0, "EX-V-wings", 1, { modifiers: [{ name: "Buffalo" }, { name: "Ranch" }] }), line(1, "EX-V-fries")] },
    { age: 9, ticket: "Cust 43 · Table 2", server: "EX-TM-maya", items: [line(0, "EX-V-club"), line(1, "EX-V-soup", 1, { variation_name: "Tomato basil" }), line(2, "EX-V-oldf")] },
    { age: 5, ticket: "Cust 44", server: "EX-TM-sam", items: [line(0, "EX-V-caesar", 1, { note: "Dressing on the side", modifiers: [{ name: "Add chicken" }] }), line(1, "EX-V-grilled")] },
    { age: 2, ticket: "Cust 45 · Table 9", server: "EX-TM-avery", items: [line(0, "EX-V-reuben"), line(1, "EX-V-blt", 1, { note: "Allergy: no mayo" }), line(2, "EX-V-pils", 2), line(3, "EX-V-cab")] }
  ];
  return defs.map((d, i) => ({
    id: `EX-ORD-${batch}-${i + 1}-${now.toISOString().slice(0, 10)}`, location_id: "EX-LOC", state: "OPEN", version: 1, created_at: at(d.age), updated_at: at(d.age),
    ticket_name: d.ticket, source: { name: "Square Point of Sale (example)" }, line_items: d.items,
    fulfillments: d.recipient ? [{ uid: "f1", type: "PICKUP", state: "PROPOSED", pickup_details: { recipient: { display_name: d.recipient } } }] : [],
    tenders: [{ id: `EX-T-${i}`, team_member_id: d.server }]
  }));
}

export async function loadExampleOrders(env, { reset = true, now = new Date() } = {}) {
  const db = env.DB;
  const s = await kitchenSettings(db);
  if (reset) await db.prepare("DELETE FROM kitchen_tickets WHERE is_example = 1").run();
  const names = Object.fromEntries(EX_TEAM.map((m) => [m.id, m.name]));
  const batch = String(Date.now()).slice(-5);
  const orders = exampleOrders(now, batch);
  const orderedByAge = [...orders].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const o of orderedByAge) {
    const tm = o.tenders[0].team_member_id;
    const t = ticketFromOrder(o, { catalog: exampleCatalog(), foodCategories: s.food_categories, server: { id: tm, name: names[tm] } });
    await saveTicket(env, t, { isExample: true });
  }
  await putSetting(db, "kitchen_examples_seeded", "1");
  return orderedByAge.length;
}

/** One brand-new example order, so a manager can watch a ticket arrive on the iPad. */
export async function addExampleOrder(env, now = new Date()) {
  if (!(await getSetting(env.DB, "kitchen_examples_seeded"))) await loadExampleOrders(env, { now }); // seed first, or the first board load would wipe this one
  const s = await kitchenSettings(env.DB);
  const pick = Object.keys(EX_MENU).filter((k) => EX_MENU[k].category === "Kitchen");
  const rnd = (n) => Math.floor(Math.random() * n);
  const n = (await env.DB.prepare("SELECT COUNT(*) n FROM kitchen_tickets WHERE is_example = 1").first()).n;
  const order = {
    id: `EX-ORD-NEW-${Date.now()}`, location_id: "EX-LOC", state: "OPEN", version: 1, created_at: now.toISOString(), updated_at: now.toISOString(),
    ticket_name: `Cust ${60 + n}`, source: { name: "Square Point of Sale (example)" },
    line_items: [line(0, pick[rnd(pick.length)]), line(1, pick[rnd(pick.length)])], tenders: [{ team_member_id: "EX-TM-sam" }]
  };
  await saveTicket(env, ticketFromOrder(order, { catalog: exampleCatalog(), foodCategories: s.food_categories, server: { id: "EX-TM-sam", name: "Sam Patel" } }), { isExample: true });
  return order.id;
}

// ---------------- boards ----------------
const isoNow = () => new Date().toISOString();
const toIso = (v) => (v ? (String(v).includes("T") ? v : String(v).replace(" ", "T") + "Z") : null);

export function ticketJson(t, items) {
  return {
    id: t.order_id, order_no: t.order_no, customer_no: t.customer_no, customer_name: t.customer_name, server_name: t.server_name, table: t.table_label,
    placed_at: t.placed_at, ready_at: t.ready_at, ready_by: t.ready_by, status: t.status, example: !!t.is_example, source: t.source,
    items: items.map((i) => ({
      uid: i.uid, name: i.name, variation: i.variation, quantity: i.quantity, note: i.note, modifiers: JSON.parse(i.modifiers || "[]"),
      done: !!i.done_at, done_at: i.done_at, done_by: i.done_by
    }))
  };
}

async function loadTickets(db, status, { sinceIso, order }) {
  const tickets = (await db.prepare(`SELECT * FROM kitchen_tickets WHERE status = ? AND ${status === "ready" ? "ready_at" : "placed_at"} >= ? ORDER BY ${order}`).bind(status, sinceIso).all()).results;
  if (!tickets.length) return [];
  const items = (await db.prepare(
    `SELECT i.* FROM kitchen_ticket_items i JOIN kitchen_tickets t ON t.order_id = i.order_id WHERE t.status = ? AND ${status === "ready" ? "t.ready_at" : "t.placed_at"} >= ? ORDER BY i.order_id, i.position`
  ).bind(status, sinceIso).all()).results;
  const by = new Map();
  for (const i of items) { if (!by.has(i.order_id)) by.set(i.order_id, []); by.get(i.order_id).push(i); }
  return tickets.map((t) => ticketJson(t, by.get(t.order_id) || []));
}

async function sourceInfo(env) {
  const cfg = squareConfig(env);
  const call = await squareCallFor(env);
  const live = !!call;
  return { mode: live ? "live" : "fixture", square_mode: cfg.mode, example: !live };
}

export async function cooksList(db) {
  const users = (await db.prepare("SELECT u.id, u.name FROM users u JOIN user_groups g ON g.user_id = u.id WHERE g.group_name = 'cook' AND u.disabled = 0").all()).results
    .map((u) => ({ key: `u:${u.id}`, name: u.name }));
  const team = (await db.prepare("SELECT id, name FROM team_members WHERE status = 'ACTIVE' AND (lower(COALESCE(job_title,'')) LIKE '%cook%' OR lower(COALESCE(job_title,'')) LIKE '%kitchen%' OR lower(COALESCE(job_title,'')) LIKE '%chef%')").all()).results
    .map((t) => ({ key: `t:${t.id}`, name: t.name, example: String(t.id).startsWith("EX-") }));
  const seen = new Set(users.map((u) => u.name.toLowerCase()));
  return [...users, ...team.filter((t) => !seen.has(t.name.toLowerCase()))].sort((a, b) => a.name.localeCompare(b.name));
}

async function whoIs(db, actor, cookKey) {
  if (!cookKey) return actor.name;
  const list = await cooksList(db);
  const hit = list.find((c) => c.key === String(cookKey));
  if (!hit) throw new HttpError(400, "That cook isn't on the list. Pick again.");
  return hit.name;
}

/** Freshen the orders before a board is read: poll Square (live) or seed the example orders once (fixture). Used by the iPads and the server phone view. */
export async function refreshOrders(env) {
  const db = env.DB;
  const src = await sourceInfo(env);
  if (src.mode === "live") {
    try { await pollSquare(env); } catch (e) { console.error("Square poll failed", e && e.message); src.poll_error = "Couldn't reach Square just now. Showing the last orders we have."; }
  } else if (!(await getSetting(db, "kitchen_examples_seeded"))) {
    await loadExampleOrders(env);
  }
  await sweepDueNudges(env).catch((e) => console.error("drink sweep failed", e && e.message)); // any iPad or phone polling also fires due check-ins
  return src;
}

export async function kitchenBoard(env) {
  const db = env.DB;
  const src = await refreshOrders(env);
  const s = await kitchenSettings(db);
  const since = new Date(Date.now() - STALE_OPEN_HOURS * 3600000).toISOString();
  const tickets = await loadTickets(db, "open", { sinceIso: since, order: "placed_at ASC, order_id ASC" });
  const readyCount = (await db.prepare("SELECT COUNT(*) n FROM kitchen_tickets WHERE status = 'ready'").first()).n;
  return { now: isoNow(), ...src, tickets: await withTicketVideos(db, tickets), ready_count: readyCount, warn_min: s.warn_min, late_min: s.late_min, cooks: await cooksList(db) };
}

export async function serverBoard(env) {
  const db = env.DB;
  const src = await sourceInfo(env);
  const since = new Date(Date.now() - STALE_READY_HOURS * 3600000).toISOString();
  const tickets = await loadTickets(db, "ready", { sinceIso: since, order: "ready_at ASC, placed_at ASC" });
  const cooking = (await db.prepare("SELECT COUNT(*) n FROM kitchen_tickets WHERE status = 'open'").first()).n;
  return { now: isoNow(), ...src, tickets, cooking };
}

async function ticketRow(db, id) {
  const t = await db.prepare("SELECT * FROM kitchen_tickets WHERE order_id = ?").bind(id).first();
  if (!t) throw new HttpError(404, "That ticket isn't here anymore.");
  return t;
}

export async function setItemDone(env, actor, orderId, uid, body) {
  const db = env.DB;
  const t = await ticketRow(db, orderId);
  if (t.status !== "open") throw new HttpError(409, t.status === "ready" ? "That ticket is already marked Ready." : "That ticket is closed.");
  const done = body.done !== false;
  const who = await whoIs(db, actor, body.cook);
  const r = done
    ? await db.prepare("UPDATE kitchen_ticket_items SET done_at = ?, done_by = ? WHERE order_id = ? AND uid = ? AND done_at IS NULL").bind(isoNow(), who, orderId, uid).run()
    : await db.prepare("UPDATE kitchen_ticket_items SET done_at = NULL, done_by = NULL WHERE order_id = ? AND uid = ?").bind(orderId, uid).run();
  const exists = await db.prepare("SELECT 1 x FROM kitchen_ticket_items WHERE order_id = ? AND uid = ?").bind(orderId, uid).first();
  if (!exists) throw new HttpError(404, "That item isn't on the ticket.");
  return { ok: true, changed: !!r.meta.changes };
}

export async function markReady(env, actor, orderId, body) {
  const db = env.DB;
  const t = await ticketRow(db, orderId);
  if (t.status === "ready") return { ok: true, already: true };
  if (t.status !== "open") throw new HttpError(409, "That ticket is closed.");
  const left = (await db.prepare("SELECT COUNT(*) n FROM kitchen_ticket_items WHERE order_id = ? AND done_at IS NULL").bind(orderId).first()).n;
  if (left) throw new HttpError(409, `Check off every item first (${left} left).`);
  const who = await whoIs(db, actor, body.cook);
  const r = await db.prepare("UPDATE kitchen_tickets SET status = 'ready', ready_at = ?, ready_by = ? WHERE order_id = ? AND status = 'open'").bind(isoNow(), who, orderId).run();
  return { ok: true, changed: !!r.meta.changes };
}

export async function reopenTicket(env, orderId) {
  const t = await ticketRow(env.DB, orderId);
  if (t.status !== "ready") throw new HttpError(409, "Only a Ready ticket can be brought back.");
  await env.DB.prepare("UPDATE kitchen_tickets SET status = 'open', ready_at = NULL, ready_by = NULL WHERE order_id = ? AND status = 'ready'").bind(orderId).run();
  return { ok: true };
}

export async function markPickedUp(env, actor, orderId) {
  const t = await ticketRow(env.DB, orderId);
  if (t.status === "picked_up") return { ok: true, already: true };
  if (t.status !== "ready") throw new HttpError(409, "That order isn't Ready yet.");
  await env.DB.prepare("UPDATE kitchen_tickets SET status = 'picked_up', picked_up_at = ?, picked_up_by = ? WHERE order_id = ? AND status = 'ready'").bind(isoNow(), actor.name, orderId).run();
  return { ok: true };
}

/** Manager-only: put a Picked up order back on the Server iPad's Ready list (the tap was a mistake). */
export async function undoPickedUp(env, orderId) {
  const t = await ticketRow(env.DB, orderId);
  if (t.status !== "picked_up") throw new HttpError(409, "Only an order marked Picked up can be put back.");
  await env.DB.prepare("UPDATE kitchen_tickets SET status = 'ready', picked_up_at = NULL, picked_up_by = NULL WHERE order_id = ? AND status = 'picked_up'").bind(orderId).run();
  return { ok: true };
}

export async function recentPickedUp(env) {
  const since = new Date(Date.now() - 12 * 3600000).toISOString();
  const rows = (await env.DB.prepare("SELECT order_id, order_no, customer_no, customer_name, table_label, picked_up_at, picked_up_by, is_example FROM kitchen_tickets WHERE status = 'picked_up' AND picked_up_at >= ? ORDER BY picked_up_at DESC LIMIT 10").bind(since).all()).results;
  return { orders: rows.map((r) => ({ id: r.order_id, order_no: r.order_no, customer_no: r.customer_no, customer_name: r.customer_name, table: r.table_label, picked_up_at: r.picked_up_at, picked_up_by: r.picked_up_by, example: !!r.is_example })) };
}

// ---------------- admin config ----------------
export async function kitchenConfig(env) {
  const db = env.DB;
  const s = await kitchenSettings(db);
  const call = await squareCallFor(env);
  let known = exampleCategories();
  if (call) { try { known = (await loadCatalog(env, call)).categories; } catch { known = []; } }
  const seen = (await db.prepare("SELECT DISTINCT category FROM kitchen_ticket_items WHERE category IS NOT NULL").all()).results.map((r) => r.category);
  const base = (env.APP_BASE_URL || "").replace(/\/$/, "");
  return {
    ...s, ...(await sourceInfo(env)), known_categories: [...new Set([...known, ...seen, ...s.food_categories])].sort((a, b) => a.localeCompare(b)),
    webhook_url: `${base}/api/square/webhook`, webhook_key_set: !!env.SQUARE_WEBHOOK_SIGNATURE_KEY,
    last_webhook: await getSetting(db, "kitchen_last_webhook"), last_poll: Number(await getSetting(db, "kitchen_last_poll")) || null
  };
}

export async function saveKitchenConfig(env, admin, body, { ip } = {}) {
  const db = env.DB;
  if (body.food_categories !== undefined) {
    if (!Array.isArray(body.food_categories)) throw new HttpError(400, "Send the list of food categories.");
    const cats = [...new Set(body.food_categories.map((c) => String(c).trim().slice(0, 60)).filter(Boolean))].slice(0, 60);
    if (!cats.length) throw new HttpError(400, "Pick at least one food category, or the kitchen board will always be empty.");
    await putSetting(db, "kitchen_food_categories", JSON.stringify(cats));
    await writeAudit(db, { actor: admin, action: "kitchen_categories", detail: `Food categories: ${cats.join(", ")}`, ip });
  }
  if (body.warn_min !== undefined || body.late_min !== undefined) {
    const cur = await kitchenSettings(db);
    const warn = body.warn_min === undefined ? cur.warn_min : Math.round(Number(body.warn_min));
    const late = body.late_min === undefined ? cur.late_min : Math.round(Number(body.late_min));
    for (const v of [warn, late]) if (!(v >= 1 && v <= 120)) throw new HttpError(400, "Minutes must be between 1 and 120.");
    if (late <= warn) throw new HttpError(400, "The 'red' minutes must be more than the 'yellow' minutes.");
    await putSetting(db, "kitchen_warn_min", warn);
    await putSetting(db, "kitchen_late_min", late);
  }
  return kitchenConfig(env);
}

// ---------------- routes ----------------
export function registerKitchenRoutes(route) {
  route("GET", "/api/kitchen/board", "device:kitchen", async ({ env }) => json(await kitchenBoard(env)));
  route("POST", "/api/kitchen/tickets/:id/items/:uid", "device:kitchen", async ({ env, user, params, request }) => json(await setItemDone(env, user, params.id, params.uid, await readJson(request))));
  route("POST", "/api/kitchen/tickets/:id/ready", "device:kitchen", async ({ env, user, params, request }) => json(await markReady(env, user, params.id, await readJson(request))));
  route("POST", "/api/kitchen/tickets/:id/reopen", "device:kitchen", async ({ env, params }) => json(await reopenTicket(env, params.id)));
  route("GET", "/api/server/board", "device:server", async ({ env }) => json(await serverBoard(env)));
  route("POST", "/api/server/tickets/:id/picked-up", "device:server", async ({ env, user, params }) => json(await markPickedUp(env, user, params.id)));

  route("GET", "/api/kitchen/picked-up", "admin", async ({ env }) => json(await recentPickedUp(env)));
  route("POST", "/api/kitchen/tickets/:id/undo-picked-up", "admin", async ({ env, params }) => json(await undoPickedUp(env, params.id)));
  route("GET", "/api/kitchen/config", "admin", async ({ env }) => json(await kitchenConfig(env)));
  route("PUT", "/api/kitchen/config", "admin", async ({ env, user, request }) => json(await saveKitchenConfig(env, user, await readJson(request), { ip: clientIp(request) })));
  route("POST", "/api/kitchen/examples", "admin", async ({ env, request }) => {
    const b = await readJson(request);
    if ((await sourceInfo(env)).mode === "live") throw new HttpError(409, "Square is connected, so example orders are turned off.");
    if (b.action === "add") return json({ ok: true, id: await addExampleOrder(env) });
    return json({ ok: true, count: await loadExampleOrders(env) });
  });
  // Square calls this. No cookie or Origin header: the HMAC signature is the credential.
  route("POST", "/api/square/webhook", null, async ({ env, request }) => json(await handleWebhook(env, request)));
}
