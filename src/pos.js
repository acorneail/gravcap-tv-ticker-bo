// Server ordering from the phone. A server builds an order from the Square menu; we create it in Square (Orders API, OPEN order,
// one per tab) and fan it out by category:
//   FOOD   -> the kitchen iPad (a normal kitchen ticket with the Square order id, so Square's own webhook/poll can never double it)
//   DRINKS -> the Bar screen + a phone alert to bartenders (+ the existing drink check-in timer)
// Why drinks aren't sent to the register: Square shows an API-created order in Point of Sale / Order Manager only AFTER it is paid.
// An unpaid tab never appears there, so the bartender needs our Bar screen. See SETUP.md "Server ordering".
import { HttpError, json, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { groupsOf } from "./recipes.js";
import { squareCallFor, ticketFromOrder, isFoodCategory } from "./integrations/square-orders.js";
import { catalogIndex } from "./integrations/square.js";
import { saveTicket, kitchenSettings, loadExampleOrders } from "./kitchen.js";
import { recordDrinkOrder, drinkTypes, typeForCategory } from "./drinks.js";
import { pushToGroup } from "./push.js";
import { sampleSquare, SAMPLE_CATALOG } from "./data/posSample.js";
import { registerPosPayRoutes } from "./pos-pay.js";
import { withMenuVideos } from "./watch-videos.js";
import { registerPosGuestRoutes, resolveCustomer, noteGuestOnTab, alcoholicCount, limitWarnings, logAlcohol, tabCadence, guestPace } from "./pos-guests.js";

const MENU_TTL_MS = 10 * 60000;
const STALE_TAB_HOURS = 14;
const MAX_LINES = 40, MAX_QTY = 20;
const NO_ROUTE_DEFAULT = ["merch", "merchandise", "retail", "gift card", "gift cards", "apparel"];
export const lc = (s) => String(s || "").trim().toLowerCase();
export const iso = () => new Date().toISOString();

export async function getSetting(db, key) { const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first(); return r ? r.value : null; }
export async function putSetting(db, key, value) { await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run(); }
async function jsonSetting(db, key, dflt) { try { const v = JSON.parse((await getSetting(db, key)) || "null"); return v ?? dflt; } catch { return dflt; } }

// ---------------- connection ----------------
/** Live Square call, or the built-in sample Square while Square isn't connected. */
export async function posCall(env) {
  const live = await squareCallFor(env);
  return live ? { call: live, live: true } : { call: sampleSquare(env), live: false };
}
export function friendlySquareError(e) {
  const msg = String((e && e.message) || e);
  if (/scope|permission|forbidden|unauthori[sz]ed|ORDERS_WRITE/i.test(msg)) return new HttpError(409, "Square hasn't given this app permission to create orders yet. Ask Aaron to reconnect Square (Settings, Square, Connect).");
  return new HttpError(502, "Square didn't take the order. Nothing was sent to the kitchen or bar. Tap Send again; it will not double up.");
}

// ---------------- access + config ----------------
export async function posAccess(env, user) {
  const groups = user.role === "admin" ? [] : await groupsOf(env.DB, user.id);
  const admin = user.role === "admin";
  const enabled = (await getSetting(env.DB, "pos_enabled")) === "1";
  return { admin, server: admin || groups.includes("server"), bartender: admin || groups.includes("bartender"), enabled, can_order: enabled && (admin || groups.includes("server")), can_bar: admin || groups.includes("bartender") };
}
async function requireOrdering(env, user) {
  const a = await posAccess(env, user);
  if (!a.server) throw new HttpError(403, "Ordering is for servers and managers. Ask a manager to add you to the Server group.");
  if (!a.enabled) throw new HttpError(409, "Ordering from the app isn't turned on yet. A manager turns it on in the order screen's manager tools.");
  return a;
}

// ---------------- routing: Square category -> kitchen | bar | none, with manager overrides ----------------
export async function categoryOverrides(db) { return jsonSetting(db, "pos_category_routes", {}); }

/** The default for a category, before any manager override. Unknown categories go to the kitchen so food is never missed. */
export function defaultRoute(category, { foodCategories, types }) {
  if (isFoodCategory(category, foodCategories)) return "food";
  if (typeForCategory(types, category)) return "drink";
  if (NO_ROUTE_DEFAULT.includes(lc(category))) return "none";
  return "food";
}
export function routeFor(category, ctx) {
  const o = ctx.overrides[lc(category)];
  return o === "food" || o === "drink" || o === "none" ? o : defaultRoute(category, ctx);
}
export async function routingContext(db) {
  const ks = await kitchenSettings(db); // already includes the manager's overrides, so the kitchen and this screen always agree
  return { overrides: await categoryOverrides(db), foodCategories: ks.food_categories, types: await drinkTypes(db) };
}

// ---------------- menu: Square catalog -> cached, normalized menu ----------------
const cents = (m) => (m && Number.isFinite(Number(m.amount)) ? Number(m.amount) : null);

export function normalizeMenu(objects, locationId) {
  const cats = new Map(), lists = new Map();
  for (const o of objects) {
    if (o.is_deleted) continue;
    if (o.type === "CATEGORY") cats.set(o.id, o.category_data?.name || "");
    if (o.type === "MODIFIER_LIST") lists.set(o.id, o.modifier_list_data);
  }
  const here = (o) => !o.is_deleted && (o.present_at_all_locations ? !(o.absent_at_location_ids || []).includes(locationId) : (o.present_at_location_ids || []).includes(locationId));
  const items = [];
  for (const o of objects) {
    if (o.type !== "ITEM" || !here(o)) continue;
    const d = o.item_data || {};
    if (d.product_type && d.product_type !== "REGULAR") continue;
    const catId = d.reporting_category?.id || d.categories?.[0]?.id || d.category_id;
    const variations = (d.variations || []).filter((v) => here(v) || v.present_at_all_locations === undefined).map((v) => {
      const vd = v.item_variation_data || {};
      const ov = (vd.location_overrides || []).find((x) => x.location_id === locationId);
      const price = cents(vd.price_money);
      return { id: v.id, name: vd.name || "Regular", price_cents: price, variable: vd.pricing_type === "VARIABLE_PRICING" || price === null, sold_out: !!(ov && ov.sold_out) };
    });
    if (!variations.length) continue;
    const modifier_lists = [];
    for (const info of d.modifier_list_info || []) {
      if (info.enabled === false) continue;
      const l = lists.get(info.modifier_list_id);
      if (!l) continue;
      const mods = (l.modifiers || []).filter((m) => !m.is_deleted).map((m) => ({ id: m.id, name: m.modifier_data?.name || "", price_cents: cents(m.modifier_data?.price_money) || 0, default: !!m.modifier_data?.on_by_default }));
      if (!mods.length) continue;
      const single = l.selection_type === "SINGLE";
      const min = Math.max(0, Number(info.min_selected_modifiers ?? -1)), maxRaw = Number(info.max_selected_modifiers ?? -1);
      modifier_lists.push({ id: info.modifier_list_id, name: l.name || "Options", selection: single ? "single" : "multiple", min, max: maxRaw > 0 ? maxRaw : single ? 1 : mods.length, modifiers: mods });
    }
    items.push({ id: o.id, name: d.name || "Item", description: d.description || "", category_id: catId || null, category: cats.get(catId) || "Other", variations, modifier_lists });
  }
  items.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const categories = [...new Map(items.map((i) => [i.category, i.category])).keys()].map((name) => ({ name, count: items.filter((i) => i.category === name).length }));
  const index = [...catalogIndex(objects.filter((o) => !o.is_deleted)).entries()];
  return { location_id: locationId, categories, items, index };
}

async function listAll(call, path) {
  const objects = [];
  let cursor, guard = 0;
  do {
    const page = await call("GET", `${path}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    objects.push(...(page.objects || []));
    cursor = page.cursor;
  } while (cursor && ++guard < 50);
  return objects;
}

async function pickLocation(env, call) {
  const set = await getSetting(env.DB, "pos_location_id");
  if (set) return set;
  const locs = ((await call("GET", "/v2/locations")).locations || []).filter((l) => l.status === "ACTIVE");
  if (!locs.length) throw new HttpError(409, "Square has no active location for this account.");
  return locs[0].id;
}

/** The menu, cached in D1 for 10 minutes. A failed refresh falls back to the last good copy and says so. */
export async function getMenu(env, { force = false } = {}) {
  const db = env.DB;
  const { call, live } = await posCall(env);
  const row = await db.prepare("SELECT * FROM pos_menu WHERE id = 1").first();
  const sourceOk = row && row.source === (live ? "square" : "example");
  const fresh = sourceOk && Date.now() - Date.parse(String(row.fetched_at).replace(" ", "T") + "Z") < MENU_TTL_MS;
  if (fresh && !force) return { ...JSON.parse(row.json), fetched_at: row.fetched_at, example: !live, stale: false };
  try {
    const location = await pickLocation(env, call);
    const objects = await listAll(call, "/v2/catalog/list?types=ITEM,CATEGORY,MODIFIER_LIST");
    const menu = normalizeMenu(objects, location);
    await db.prepare("INSERT INTO pos_menu (id, location_id, json, source, fetched_at) VALUES (1, ?, ?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET location_id = excluded.location_id, json = excluded.json, source = excluded.source, fetched_at = excluded.fetched_at")
      .bind(location, JSON.stringify(menu), live ? "square" : "example").run();
    return { ...menu, fetched_at: iso(), example: !live, stale: false };
  } catch (e) {
    if (sourceOk) return { ...JSON.parse(row.json), fetched_at: row.fetched_at, example: !live, stale: true, warning: "Couldn't reach Square just now. Showing the menu from earlier." };
    throw friendlySquareError(e);
  }
}

/** What the order screen gets: hidden categories removed, and every item tagged with where it will go. */
export async function menuForScreen(env, user, { refresh = false } = {}) {
  const access = await posAccess(env, user);
  if (!access.server) throw new HttpError(403, "Ordering is for servers and managers.");
  const menu = await getMenu(env, { force: refresh && access.admin });
  const hidden = new Set((await jsonSetting(env.DB, "pos_hidden_categories", [])).map(lc));
  const ctx = await routingContext(env.DB);
  const items = await withMenuVideos(env.DB, menu.items.filter((i) => !hidden.has(lc(i.category))).map((i) => ({ ...i, route: routeFor(i.category, ctx) })));
  const categories = menu.categories.filter((c) => !hidden.has(lc(c.name))).map((c) => ({ ...c, route: routeFor(c.name, ctx) }));
  return { enabled: access.enabled, example: menu.example, stale: menu.stale, warning: menu.warning || null, fetched_at: menu.fetched_at, categories, items };
}

// ---------------- validating an order ----------------
export function cleanText(v, max) { return String(v ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max); }

export function ticketName(tab, table) {
  const t = cleanText(tab, 30), tb = table ? `Table ${table}` : "";
  const base = /^\d{1,6}$/.test(t) ? `Cust ${t}` : t;
  if (!tb) return base.slice(0, 30);
  return `${base.slice(0, Math.max(0, 30 - tb.length - 3))}${base ? " · " : ""}${tb}`.slice(0, 30);
}

function validateLines(menu, raw, hiddenSet) {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, "Add at least one item first.");
  if (raw.length > MAX_LINES) throw new HttpError(400, `That's a lot for one send (max ${MAX_LINES} lines). Send it in two parts.`);
  const byVar = new Map();
  for (const it of menu.items) for (const v of it.variations) byVar.set(v.id, { item: it, v });
  return raw.map((l, n) => {
    const hit = byVar.get(String(l.variation_id || ""));
    if (!hit || hiddenSet.has(lc(hit.item.category))) throw new HttpError(400, `Line ${n + 1}: that item isn't on the menu anymore. Remove it and add it again.`);
    const { item, v } = hit;
    if (v.sold_out) throw new HttpError(409, `${item.name} is sold out.`);
    if (v.variable) throw new HttpError(400, `${item.name} has no fixed price. Ring it in on Square.`);
    const qty = Number(l.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) throw new HttpError(400, `${item.name}: quantity must be 1 to ${MAX_QTY}.`);
    const picked = [...new Set((Array.isArray(l.modifier_ids) ? l.modifier_ids : []).map(String))];
    const known = new Map();
    for (const ml of item.modifier_lists) for (const m of ml.modifiers) known.set(m.id, ml);
    for (const id of picked) if (!known.has(id)) throw new HttpError(400, `${item.name}: one of the options isn't available anymore.`);
    for (const ml of item.modifier_lists) {
      const n = picked.filter((id) => known.get(id) === ml).length;
      if (n < ml.min) throw new HttpError(400, `${item.name}: choose ${ml.min === 1 ? "one" : ml.min} for “${ml.name}”.`);
      if (n > ml.max) throw new HttpError(400, `${item.name}: “${ml.name}” allows up to ${ml.max}.`);
    }
    const mods = picked.map((id) => known.get(id).modifiers.find((m) => m.id === id));
    const note = cleanText(l.note, 200);
    return { item, v, qty, mods, note, each_cents: (v.price_cents || 0) + mods.reduce((s, m) => s + m.price_cents, 0) };
  });
}

// ---------------- sending ----------------
const MS_SENDING_LOCK = 45000;

/** Create a tab (new) or add a round to a tab (add). Safe to retry with the same client_request_id. */
export async function sendOrder(env, user, body, { ip } = {}) {
  const db = env.DB;
  await requireOrdering(env, user);
  const crid = String(body.client_request_id || "");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(crid)) throw new HttpError(400, "Reload the order screen and try again.");
  const prior = await db.prepare("SELECT * FROM pos_sends WHERE client_request_id = ?").bind(crid).first();
  if (prior) {
    if (prior.user_id !== user.id) throw new HttpError(409, "That order was already sent.");
    if (prior.state === "sent") return { ...JSON.parse(prior.result_json), duplicate: true };
    if (prior.state === "sending" && Date.now() - Date.parse(String(prior.created_at).replace(" ", "T") + "Z") < MS_SENDING_LOCK) throw new HttpError(409, "Still sending. Give it a few seconds.");
  }
  const menu = await getMenu(env);
  const hidden = new Set((await jsonSetting(db, "pos_hidden_categories", [])).map(lc));
  const lines = validateLines(menu, body.items, hidden);
  const kind = body.tab_id ? "add" : "new";
  let tab = null, tabName = null, table = null;
  if (kind === "add") {
    tab = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(Number(body.tab_id)).first();
    if (!tab) throw new HttpError(404, "That tab isn't here anymore.");
    if (tab.user_id !== user.id && user.role !== "admin") throw new HttpError(403, "That's another server's tab. Ask a manager.");
    if (tab.state !== "open") throw new HttpError(409, "That tab was canceled.");
    if (tab.paid_at) throw new HttpError(409, "That tab was already paid. Start a new one.");
    const paying = await db.prepare("SELECT id FROM pos_checkouts WHERE tab_id = ? AND status IN ('PENDING','IN_PROGRESS','CANCEL_REQUESTED')").bind(tab.id).first();
    if (paying) throw new HttpError(409, "This tab is being paid on the Terminal right now. Cancel that payment first if you need to add items.");
    const k = tab.order_id ? await db.prepare("SELECT square_state FROM kitchen_tickets WHERE order_id = ?").bind(tab.order_id).first() : null;
    if (k && (k.square_state === "COMPLETED" || k.square_state === "CANCELED")) throw new HttpError(409, "That tab was already closed in Square. Start a new one.");
  } else {
    tabName = cleanText(body.tab_name, 30);
    const tb = cleanText(body.table, 6).replace(/^table\s*#?/i, "");
    if (tb && !/^[A-Za-z]?\d{1,3}[A-Za-z]?$/.test(tb)) throw new HttpError(400, "Table should be a number like 6 (or B2).");
    table = tb ? tb.toUpperCase() : null;
    if (!tabName && !table) throw new HttpError(400, "Enter a table number or a name for the tab.");
  }
  const round = kind === "add" ? tab.rounds + 1 : 1;
  const { call, live } = await posCall(env);
  // the guest, picked with "Find customer" before the first send (later: POST /api/pos/tabs/:id/customer)
  const guest = kind === "new" && body.customer_id ? await resolveCustomer(env, call, body.customer_id, { live }) : null;
  const sqLines = lines.map((l, i) => ({
    uid: `r${round}-${i}`, catalog_object_id: l.v.id, quantity: String(l.qty), ...(l.note ? { note: l.note } : {}),
    ...(l.mods.length ? { modifiers: l.mods.map((m) => ({ catalog_object_id: m.id, quantity: "1" })) } : {})
  }));
  // owner's drink limits: a warning the server must acknowledge, never a block. Logged either way.
  const custId = guest?.id || tab?.customer_id || null, custName = guest?.name || tab?.customer_name || null;
  const adding = await alcoholicCount(env, sqLines, new Map(menu.index));
  const limitMsgs = adding ? await limitWarnings(env, { tab, customerId: custId, adding }) : [];
  if (limitMsgs.length) {
    await logAlcohol(env, { tab, customerId: custId, customerName: custName, user, role: "server", warnings: limitMsgs, overridden: !!body.alcohol_ack, example: !live });
    if (!body.alcohol_ack) throw new HttpError(409, limitMsgs.join(" "), "alcohol_limit");
  }
  await db.prepare("INSERT INTO pos_sends (client_request_id, tab_id, user_id, kind, items_json, state, is_example) VALUES (?, ?, ?, ?, ?, 'sending', ?) ON CONFLICT(client_request_id) DO UPDATE SET state = 'sending', error = NULL, created_at = datetime('now')")
    .bind(crid, tab?.id || null, user.id, kind, JSON.stringify(sqLines), live ? 0 : 1).run();

  // ---- Square ----
  let order;
  try {
    if (kind === "new") {
      const name = ticketName(tabName, table);
      const r = await call("POST", "/v2/orders", {
        idempotency_key: crid,
        order: {
          location_id: menu.location_id, reference_id: crid.slice(0, 40), ticket_name: name, state: "OPEN", line_items: sqLines, ...(guest ? { customer_id: guest.id } : {}),
          // tax and discounts set up in Square's catalog are applied by Square, so the order total (what the Terminal collects) is the real total
          pricing_options: { auto_apply_taxes: true, auto_apply_discounts: true },
          metadata: { source: "gravcap-app", server: cleanText(user.name, 60), ...(table ? { table } : {}) }
        }
      });
      order = r.order;
      tabName = tabName || null;
      tab = { ticket_name: name };
    } else {
      const put = async (version) => (await call("PUT", `/v2/orders/${encodeURIComponent(tab.order_id)}`, { idempotency_key: crid, order: { location_id: menu.location_id, version, line_items: sqLines, pricing_options: { auto_apply_taxes: true, auto_apply_discounts: true } } })).order;
      try { order = await put(tab.square_version); }
      catch (e) {
        if (!/version|conflict/i.test(String(e && (e.message || e.code)))) throw e;
        const cur = (await call("GET", `/v2/orders/${encodeURIComponent(tab.order_id)}`)).order; // someone changed it: take the latest version and try once more
        order = await put(cur.version);
      }
    }
    if (!order || !order.id) throw new Error("Square returned no order");
  } catch (e) {
    console.error("pos order failed", e && e.message);
    await db.prepare("UPDATE pos_sends SET state = 'failed', error = ? WHERE client_request_id = ?").bind(String((e && e.message) || e).slice(0, 300), crid).run();
    throw friendlySquareError(e);
  }

  // ---- our tab record ----
  const total = order.total_money?.amount ?? lines.reduce((s, l) => s + l.each_cents * l.qty, 0);
  let tabId;
  if (kind === "new") {
    const r = await db.prepare(
      `INSERT INTO pos_tabs (order_id, user_id, user_name, server_team_member_id, tab_name, table_label, ticket_name, square_version, order_json, total_cents, rounds, is_example)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT(order_id) DO UPDATE SET updated_at = datetime('now')`
    ).bind(order.id, user.id, user.name, user.square_team_member_id || null, tabName, table, tab.ticket_name, order.version ?? null, JSON.stringify(order), total, live ? 0 : 1).run();
    tabId = r.meta.last_row_id || (await db.prepare("SELECT id FROM pos_tabs WHERE order_id = ?").bind(order.id).first()).id;
  } else {
    tabId = tab.id;
    await db.prepare("UPDATE pos_tabs SET square_version = ?, order_json = ?, total_cents = ?, rounds = ?, updated_at = datetime('now') WHERE id = ?").bind(order.version ?? null, JSON.stringify(order), total, round, tabId).run();
  }
  if (guest) await noteGuestOnTab(env, { id: tabId, order_id: order.id, customer_id: null }, guest, { example: !live });
  const tabRow = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(tabId).first();

  // ---- fan out: kitchen ticket, bar ticket, drink timer. Square already has the order, so a problem here is reported, never fatal. ----
  const warnings = [];
  const ctx = await routingContext(db);
  const catalog = new Map(menu.index);
  const server = { id: tabRow.server_team_member_id, name: tabRow.user_name };
  const routed = { kitchen: 0, bar: 0, none: 0 };
  const thisRound = new Set(sqLines.map((l) => l.uid));
  const mine = (order.line_items || []).filter((li) => thisRound.has(li.uid));
  for (const li of mine) {
    const r = routeFor(catalog.get(li.catalog_object_id)?.category, ctx);
    routed[r === "food" ? "kitchen" : r === "drink" ? "bar" : "none"] += Math.max(1, Math.ceil(parseFloat(li.quantity || "1")) || 1);
  }
  let ticketNo = null;
  try {
    if (!live && !(await getSetting(db, "kitchen_examples_seeded"))) await loadExampleOrders(env); // seed first, or the first board load would wipe this example ticket
    const t = ticketFromOrder(order, { catalog, foodCategories: ctx.foodCategories, server });
    for (let attempt = 0; ; attempt++) {
      try { await saveTicket(env, t, { isExample: !live }); break; } catch (e) { if (attempt) throw e; } // a Square webhook may have just created it: the 2nd try updates instead
    }
    if (tabRow.customer_name) await db.prepare("UPDATE kitchen_tickets SET customer_name = ? WHERE order_id = ?").bind(tabRow.customer_name, order.id).run();
    ticketNo = (await db.prepare("SELECT order_no FROM kitchen_tickets WHERE order_id = ?").bind(order.id).first())?.order_no ?? null;
  } catch (e) { console.error("pos kitchen ticket failed", e && e.message); warnings.push("The order is in Square, but the kitchen screen may be a few seconds late."); }
  try { await recordDrinkOrder(env, order, { catalog, server, isExample: !live }); } catch (e) { console.error("pos drink timer failed", e && e.message); }
  let barTicketId = null;
  try {
    const drinks = mine.filter((li) => routeFor(catalog.get(li.catalog_object_id)?.category, ctx) === "drink");
    if (drinks.length) barTicketId = await createBarTicket(env, tabRow, round, order, drinks, { example: !live, warning: limitMsgs.length ? `${user.name} was warned and sent anyway: ${limitMsgs.join(" ")}` : null });
  } catch (e) { console.error("pos bar ticket failed", e && e.message); warnings.push("The drinks are in Square, but didn't reach the Bar screen. Tell the bartender."); }

  const result = {
    ok: true, tab: { id: tabId, order_id: order.id, name: tabRow.ticket_name, table: tabRow.table_label, rounds: tabRow.rounds, total_cents: tabRow.total_cents },
    routed, ticket_no: ticketNo, bar_ticket_id: barTicketId, example: !live, warnings
  };
  await db.prepare("UPDATE pos_sends SET state = 'sent', tab_id = ?, result_json = ?, error = NULL WHERE client_request_id = ?").bind(tabId, JSON.stringify(result), crid).run();
  await writeAudit(db, { actor: user, action: "pos_order_sent", detail: `${kind === "new" ? "New tab" : "Round " + round} “${tabRow.ticket_name}”: ${routed.kitchen} food, ${routed.bar} drinks${live ? "" : " (example)"}`, ip }).catch(() => {});
  return result;
}

// ---------------- bar queue ----------------
async function createBarTicket(env, tab, round, order, drinkLines, { example, warning = null }) {
  const db = env.DB;
  const ins = await db.prepare("INSERT INTO bar_tickets (tab_id, order_id, round_no, tab_label, table_label, server_name, placed_at, is_example, customer_name, alcohol_warning) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(tab.id, order.id, round, tab.tab_name, tab.table_label, tab.user_name, iso(), example ? 1 : 0, tab.customer_name || null, warning).run();
  const id = ins.meta.last_row_id;
  let pos = 0;
  for (const li of drinkLines) {
    const variation = li.variation_name && lc(li.variation_name) !== "regular" && lc(li.variation_name) !== lc(li.name) ? li.variation_name : null;
    await db.prepare("INSERT INTO bar_ticket_items (bar_ticket_id, uid, position, name, variation, quantity, note, modifiers) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, li.uid, pos++, li.name, variation, Math.max(1, Math.ceil(parseFloat(li.quantity || "1")) || 1), li.note || null, JSON.stringify((li.modifiers || []).map((m) => m.name).filter(Boolean))).run();
  }
  const count = drinkLines.reduce((n, li) => n + (Math.max(1, Math.ceil(parseFloat(li.quantity || "1")) || 1)), 0);
  const where = [tab.table_label ? `Table ${tab.table_label}` : "", tab.tab_name || ""].filter(Boolean).join(" · ");
  pushToGroup(env, "bartender", { title: `Drinks: ${where || "new order"}`, body: `${count} drink${count === 1 ? "" : "s"} from ${tab.user_name}`, url: "/pos.html#bar", tag: `bar-${id}` }, { kind: "bar_order", ttl: 600, urgency: "high" })
    .catch((e) => console.error("bar push failed", e && e.message));
  return id;
}

async function barTicketsJson(db, where, params) {
  const t = (await db.prepare(`SELECT * FROM bar_tickets WHERE ${where} ORDER BY placed_at ASC, id ASC`).bind(...params).all()).results;
  if (!t.length) return [];
  const items = (await db.prepare(`SELECT i.* FROM bar_ticket_items i JOIN bar_tickets b ON b.id = i.bar_ticket_id WHERE ${where.replace(/\b(status|placed_at|done_at|tab_id|id)\b/g, "b.$1")} ORDER BY i.bar_ticket_id, i.position`).bind(...params).all()).results;
  return t.map((b) => ({
    id: b.id, tab_id: b.tab_id, round: b.round_no, tab: b.tab_label, table: b.table_label, server: b.server_name, placed_at: b.placed_at, done_at: b.done_at, status: b.status, example: !!b.is_example,
    guest: b.customer_name || null, warning: b.alcohol_warning || null, warning_ok_by: b.alcohol_ack_by || null,
    items: items.filter((i) => i.bar_ticket_id === b.id).map((i) => ({ uid: i.uid, name: i.name, variation: i.variation, quantity: i.quantity, note: i.note, modifiers: JSON.parse(i.modifiers || "[]"), done: !!i.done_at }))
  }));
}

/** The bartender made a drink the server was warned about: log who went ahead (once per ticket). */
async function barWarningSeen(env, user, b) {
  if (!b.alcohol_warning || b.alcohol_ack_by) return;
  const r = await env.DB.prepare("UPDATE bar_tickets SET alcohol_ack_by = ? WHERE id = ? AND alcohol_ack_by IS NULL").bind(user.name, b.id).run();
  if (r.meta.changes) {
    const tab = await env.DB.prepare("SELECT id, customer_id, customer_name FROM pos_tabs WHERE id = ?").bind(b.tab_id).first();
    await logAlcohol(env, { tab, customerId: tab?.customer_id, customerName: tab?.customer_name, user, role: "bartender", warnings: [b.alcohol_warning], overridden: true, example: !!b.is_example });
  }
}

export async function barQueue(env, user) {
  const a = await posAccess(env, user);
  if (!a.can_bar) throw new HttpError(403, "The Bar screen is for bartenders and managers.");
  const since = new Date(Date.now() - 12 * 3600000).toISOString();
  const open = await barTicketsJson(env.DB, "status = 'open' AND placed_at >= ?", [since]);
  const recent = await barTicketsJson(env.DB, "status = 'done' AND done_at >= ?", [new Date(Date.now() - 2 * 3600000).toISOString()]);
  return { now: iso(), open, recent: recent.reverse().slice(0, 10) };
}

export async function barItemDone(env, user, id, uid, done) {
  const a = await posAccess(env, user);
  if (!a.can_bar) throw new HttpError(403, "The Bar screen is for bartenders and managers.");
  const b = await env.DB.prepare("SELECT * FROM bar_tickets WHERE id = ?").bind(Number(id)).first();
  if (!b) throw new HttpError(404, "That drink ticket isn't here anymore.");
  if (b.status !== "open") throw new HttpError(409, "That drink ticket is closed.");
  await barWarningSeen(env, user, b);
  await env.DB.prepare("UPDATE bar_ticket_items SET done_at = ? WHERE bar_ticket_id = ? AND uid = ?").bind(done === false ? null : iso(), b.id, uid).run();
  const left = (await env.DB.prepare("SELECT COUNT(*) n FROM bar_ticket_items WHERE bar_ticket_id = ? AND done_at IS NULL").bind(b.id).first()).n;
  if (!left) await env.DB.prepare("UPDATE bar_tickets SET status = 'done', done_at = ?, done_by = ? WHERE id = ?").bind(iso(), user.name, b.id).run();
  return { ok: true, closed: !left };
}

export async function barAllDone(env, user, id) {
  const a = await posAccess(env, user);
  if (!a.can_bar) throw new HttpError(403, "The Bar screen is for bartenders and managers.");
  const b = await env.DB.prepare("SELECT * FROM bar_tickets WHERE id = ?").bind(Number(id)).first();
  if (!b) throw new HttpError(404, "That drink ticket isn't here anymore.");
  if (b.status !== "open") throw new HttpError(409, "That drink ticket is closed.");
  await barWarningSeen(env, user, b);
  await env.DB.prepare("UPDATE bar_ticket_items SET done_at = COALESCE(done_at, ?) WHERE bar_ticket_id = ?").bind(iso(), b.id).run();
  await env.DB.prepare("UPDATE bar_tickets SET status = 'done', done_at = ?, done_by = ? WHERE id = ?").bind(iso(), user.name, b.id).run();
  return { ok: true };
}

// ---------------- tabs ----------------
const ACTIVE_CHECKOUT = "('PENDING','IN_PROGRESS','CANCEL_REQUESTED')";
/** Tabs as the screens show them. Servers see their own; managers and bartenders can see everyone's (?all=1). */
export async function myTabs(env, user, { all = false, onlyId = null } = {}) {
  const db = env.DB;
  const a = await posAccess(env, user);
  if (!a.server && !a.can_bar) throw new HttpError(403, "Ordering is for servers and managers.");
  const seeAll = all && a.can_bar; // managers + bartenders (the register view needs every server's tabs)
  const since = new Date(Date.now() - STALE_TAB_HOURS * 3600000).toISOString().slice(0, 19).replace("T", " ");
  const where = onlyId ? "t.id = ?" : `t.state = 'open' AND t.paid_at IS NULL AND t.created_at >= ? ${seeAll ? "" : "AND t.user_id = ?"}`;
  const binds = onlyId ? [Number(onlyId)] : seeAll ? [since] : [since, user.id];
  const rows = (await db.prepare(
    `SELECT t.*, k.status AS k_status, k.square_state AS k_state FROM pos_tabs t LEFT JOIN kitchen_tickets k ON k.order_id = t.order_id
      WHERE ${where} ORDER BY t.created_at DESC`
  ).bind(...binds).all()).results.filter((r) => onlyId || (r.k_state !== "COMPLETED" && r.k_state !== "CANCELED"));
  const ctx = await routingContext(db);
  const menu = await db.prepare("SELECT json FROM pos_menu WHERE id = 1").first();
  const catalog = new Map(menu ? JSON.parse(menu.json).index : []);
  const tabs = [];
  const paces = new Map();
  const paceFor = async (id) => { if (!paces.has(id)) paces.set(id, await guestPace(env, id)); return paces.get(id); };
  for (const r of rows) {
    if (onlyId && !seeAll && r.user_id !== user.id && !a.can_bar) throw new HttpError(403, "That's another server's tab.");
    const order = r.order_json ? JSON.parse(r.order_json) : { line_items: [] };
    const kItems = r.order_id ? (await db.prepare("SELECT uid, done_at FROM kitchen_ticket_items WHERE order_id = ?").bind(r.order_id).all()).results : [];
    const bItems = (await db.prepare("SELECT i.uid, i.done_at FROM bar_ticket_items i JOIN bar_tickets b ON b.id = i.bar_ticket_id WHERE b.tab_id = ?").bind(r.id).all()).results;
    const kDone = new Map(kItems.map((i) => [i.uid, !!i.done_at])), bDone = new Map(bItems.map((i) => [i.uid, !!i.done_at]));
    const items = (order.line_items || []).map((li) => {
      const route = routeFor(catalog.get(li.catalog_object_id)?.category, ctx);
      const state = route === "food" ? (kDone.has(li.uid) ? (kDone.get(li.uid) ? "done" : "cooking") : "pending") : route === "drink" ? (bDone.has(li.uid) ? (bDone.get(li.uid) ? "done" : "making") : "pending") : "none";
      return { uid: li.uid, name: li.name, variation: li.variation_name && lc(li.variation_name) !== "regular" ? li.variation_name : null, quantity: li.quantity, note: li.note || null, modifiers: (li.modifiers || []).map((m) => m.name), route, state, cents: li.total_money?.amount ?? null };
    });
    const checkout = await db.prepare(`SELECT c.id, c.status, c.amount_cents, c.tip_cents, c.paid_cents, t.name AS terminal_name FROM pos_checkouts c LEFT JOIN pos_terminals t ON t.id = c.terminal_id WHERE c.tab_id = ? AND c.status IN ${ACTIVE_CHECKOUT} ORDER BY c.id DESC LIMIT 1`).bind(r.id).first();
    const tax = order.total_tax_money?.amount ?? 0;
    tabs.push({
      id: r.id, name: r.ticket_name, tab: r.tab_name, table: r.table_label, server: r.user_name, mine: r.user_id === user.id, rounds: r.rounds, total_cents: r.total_cents, tax_cents: tax, subtotal_cents: r.total_cents - tax,
      created_at: r.created_at, example: !!r.is_example, kitchen_status: r.k_status || null, items,
      paid_at: r.paid_at, paid_via: r.paid_via, paid_cents: r.paid_cents, tip_cents: r.tip_cents, pay_requested_at: r.pay_requested_at, pay_requested_by: r.pay_requested_by, square_cleanup: r.square_cleanup || null, canceled: r.state === "canceled",
      checkout: checkout || null,
      guest: r.customer_id ? { id: r.customer_id, name: r.customer_name, phone: r.customer_phone, member: !!r.loyalty_account_id, points_earned: r.loyalty_points_earned, loyalty_note: r.loyalty_note } : null,
      cadence: r.order_id && !r.paid_at && r.state === "open" ? await tabCadence(env, { orderId: r.order_id, customerKey: r.loyalty_account_id ? r.customer_id : null, pace: r.loyalty_account_id ? await paceFor(r.customer_id) : null }) : null
    });
  }
  // who's due first: a "Check on guest" that's due, then the soonest coming up, then tabs with no drinks out
  const rank = (t) => { const c = t.cadence; if (!c || c.status === "none" || c.status === "checked" || c.due_in_min == null) return 1e6; return c.due_in_min; };
  if (!onlyId) tabs.sort((x, y) => rank(x) - rank(y) || String(y.created_at).localeCompare(String(x.created_at)));
  const out = { now: iso(), enabled: a.enabled, can_order: a.can_order, can_bar: a.can_bar, admin: a.admin, tabs };
  if (!onlyId) {
    const paidSince = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 19).replace("T", " ");
    out.paid = (await db.prepare(`SELECT id, ticket_name, table_label, user_name, user_id, paid_at, paid_via, paid_cents, tip_cents, total_cents, is_example FROM pos_tabs WHERE paid_at >= ? ${seeAll ? "" : "AND user_id = ?"} ORDER BY paid_at DESC LIMIT 12`).bind(...(seeAll ? [paidSince] : [paidSince, user.id])).all()).results
      .map((p) => ({ id: p.id, name: p.ticket_name, table: p.table_label, server: p.user_name, paid_at: p.paid_at, via: p.paid_via, paid_cents: p.paid_cents ?? p.total_cents, tip_cents: p.tip_cents, example: !!p.is_example }));
  }
  return out;
}

export async function cancelTab(env, user, id, { ip } = {}) {
  const db = env.DB;
  if (user.role !== "admin") throw new HttpError(403, "Managers only.");
  const tab = await db.prepare("SELECT * FROM pos_tabs WHERE id = ?").bind(Number(id)).first();
  if (!tab) throw new HttpError(404, "That tab isn't here anymore.");
  if (tab.state !== "open") throw new HttpError(409, "That tab is already canceled.");
  if (tab.paid_at) throw new HttpError(409, "That tab was already paid, so it can't be canceled. Refund it in Square if needed.");
  if (await db.prepare("SELECT id FROM pos_checkouts WHERE tab_id = ? AND status IN ('PENDING','IN_PROGRESS','CANCEL_REQUESTED')").bind(tab.id).first()) throw new HttpError(409, "A Terminal payment is in progress on this tab. Cancel it first.");
  const { call, live } = await posCall(env);
  let order = JSON.parse(tab.order_json || "{}");
  try {
    const put = async (version) => (await call("PUT", `/v2/orders/${encodeURIComponent(tab.order_id)}`, { idempotency_key: `cancel-${tab.id}-${version}`, order: { location_id: order.location_id, version, state: "CANCELED" } })).order;
    try { order = await put(tab.square_version); }
    catch (e) { if (!/version|conflict/i.test(String(e && e.message))) throw e; order = await put((await call("GET", `/v2/orders/${encodeURIComponent(tab.order_id)}`)).order.version); }
  } catch (e) { throw friendlySquareError(e); }
  await db.prepare("UPDATE pos_tabs SET state = 'canceled', square_version = ?, order_json = ?, updated_at = datetime('now') WHERE id = ?").bind(order.version ?? null, JSON.stringify(order), tab.id).run();
  await db.prepare("UPDATE bar_tickets SET status = 'canceled' WHERE tab_id = ? AND status = 'open'").bind(tab.id).run();
  await db.prepare("UPDATE kitchen_tickets SET status = 'canceled', square_state = 'CANCELED' WHERE order_id = ? AND status IN ('open','ready')").bind(tab.order_id).run();
  await writeAudit(db, { actor: user, action: "pos_tab_canceled", detail: `Canceled tab “${tab.ticket_name}” (${tab.user_name})${live ? "" : " (example)"}`, ip }).catch(() => {});
  return { ok: true };
}

// ---------------- manager config ----------------
export async function posConfig(env) {
  const db = env.DB;
  const menu = await getMenu(env).catch(() => null);
  const ctx = await routingContext(db);
  const hidden = await jsonSetting(db, "pos_hidden_categories", []);
  const names = menu ? menu.categories.map((c) => c.name) : [];
  return {
    enabled: (await getSetting(db, "pos_enabled")) === "1", example: menu ? menu.example : true, fetched_at: menu?.fetched_at || null, stale: !!menu?.stale,
    categories: names.map((name) => {
      const def = defaultRoute(name, ctx), ov = ctx.overrides[lc(name)] || null;
      return { name, count: menu.categories.find((c) => c.name === name).count, route: ov || def, default_route: def, overridden: !!ov && ov !== def, hidden: hidden.map(lc).includes(lc(name)) };
    })
  };
}

export async function savePosConfig(env, user, body, { ip } = {}) {
  const db = env.DB;
  if (body.enabled !== undefined) await putSetting(db, "pos_enabled", body.enabled ? "1" : "0");
  if (body.routes && typeof body.routes === "object") {
    const ctx = await routingContext(db);
    const next = { ...ctx.overrides };
    for (const [cat, r] of Object.entries(body.routes)) {
      const key = lc(cat);
      if (!key) continue;
      if (r === null || r === "default") { delete next[key]; continue; }
      if (!["food", "drink", "none"].includes(r)) throw new HttpError(400, "Pick Kitchen, Bar or Square only.");
      next[key] = r;
    }
    await putSetting(db, "pos_category_routes", JSON.stringify(next));
  }
  if (Array.isArray(body.hidden_categories)) await putSetting(db, "pos_hidden_categories", JSON.stringify(body.hidden_categories.map((c) => cleanText(c, 60)).filter(Boolean).slice(0, 100)));
  await writeAudit(db, { actor: user, action: "pos_config_changed", detail: "Changed server ordering settings", ip }).catch(() => {});
  return posConfig(env);
}

export function registerPosRoutes(route) {
  registerPosPayRoutes(route);
  registerPosGuestRoutes(route);
  route("GET", "/api/pos/access", "any", async ({ env, user }) => json(await posAccess(env, user)));
  route("GET", "/api/pos/menu", "any", async ({ env, user, url }) => json(await menuForScreen(env, user, { refresh: url.searchParams.get("refresh") === "1" })));
  route("POST", "/api/pos/orders", "any", async ({ env, user, request }) => json(await sendOrder(env, user, await readJson(request), { ip: clientIp(request) })));
  route("GET", "/api/pos/tabs", "any", async ({ env, user, url }) => json(await myTabs(env, user, { all: url.searchParams.get("all") === "1" })));
  route("POST", "/api/pos/tabs/:id/cancel", "admin", async ({ env, user, params, request }) => json(await cancelTab(env, user, params.id, { ip: clientIp(request) })));
  route("GET", "/api/pos/bar", "any", async ({ env, user }) => json(await barQueue(env, user)));
  route("POST", "/api/pos/bar/:id/items/:uid", "any", async ({ env, user, params, request }) => json(await barItemDone(env, user, params.id, params.uid, (await readJson(request)).done)));
  route("POST", "/api/pos/bar/:id/done", "any", async ({ env, user, params }) => json(await barAllDone(env, user, params.id)));
  route("GET", "/api/pos/config", "admin", async ({ env }) => json(await posConfig(env)));
  route("PUT", "/api/pos/config", "admin", async ({ env, user, request }) => json(await savePosConfig(env, user, await readJson(request), { ip: clientIp(request) })));
}
