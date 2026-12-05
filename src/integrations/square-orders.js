// Square Orders adapter for the kitchen: turns Square Order objects into kitchen tickets.
// Works the same in every mode: fixture mode feeds it example orders shaped exactly like Square's Order object, and live
// mode feeds it orders from the webhook (order.created / order.updated) or the polling fallback (/v2/orders/search).
import { squareConfig, squareClient, catalogIndex } from "./square.js";
import { loadTokens } from "./tokens.js";
import { HttpError } from "../lib/http.js";
import { timingSafeEqual } from "../lib/crypto.js";

const enc = new TextEncoder();

export const DEFAULT_FOOD_CATEGORIES = ["Kitchen", "Food", "Burgers", "Sandwiches", "Sides", "Salads", "Soups", "Appetizers", "Starters", "Entrees", "Wings", "Kids"];

// ---------------- connection ----------------
/** A function call(method, path, body) that talks to Square, or null when Square isn't connected (fixture mode). */
export async function squareCallFor(env) {
  if (env.SQUARE_CALL) return env.SQUARE_CALL; // tests inject a fake Square here
  const cfg = squareConfig(env);
  if (!cfg.configured) return null;
  if (!(await loadTokens(env, "square"))) return null;
  return squareClient(env);
}

// ---------------- signature ----------------
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

/** Square signs notificationUrl + rawBody with HMAC-SHA256 and sends it base64 in x-square-hmacsha256-signature. */
export async function squareSignature(url, body, key) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(await crypto.subtle.sign("HMAC", k, enc.encode(url + body)));
}

export async function verifySquareSignature({ url, body, signature, key }) {
  if (!key || !signature) return false;
  const expected = enc.encode(await squareSignature(url, body, key));
  return timingSafeEqual(expected, enc.encode(String(signature)));
}

// ---------------- mapping ----------------
const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
export function isFoodCategory(category, foodCategories) {
  if (!category) return false;
  return foodCategories.some((c) => same(c, category));
}

/** "Cust 12", "Customer #12", "#12", "12", "Cust 12 · Table 4" -> "12" */
export function customerNumber(ticketName) {
  const s = String(ticketName || "");
  const m = /(?:cust(?:omer)?\.?\s*#?|#)\s*(\d{1,6})/i.exec(s) || /^\s*(\d{1,6})\s*$/.exec(s);
  return m ? m[1] : null;
}
export function tableLabel(ticketName, order) {
  const m = /\b(?:table|tbl|tb)\.?\s*#?\s*([A-Za-z]?\d{1,3}[A-Za-z]?)\b/i.exec(String(ticketName || ""));
  if (m) return `Table ${m[1].toUpperCase()}`;
  const meta = order.metadata && (order.metadata.table || order.metadata.Table);
  return meta ? String(meta).slice(0, 20) : null;
}
function recipientName(order) {
  for (const f of order.fulfillments || []) {
    const r = f.pickup_details?.recipient || f.delivery_details?.recipient || f.shipment_details?.recipient;
    if (r?.display_name) return r.display_name;
  }
  return null;
}
function customerName(order) {
  const rec = recipientName(order);
  if (rec) return rec;
  const t = String(order.ticket_name || "")
    .replace(/(?:cust(?:omer)?\.?\s*#?|#)\s*\d{1,6}/ig, "").replace(/\b(?:table|tbl|tb)\.?\s*#?\s*[A-Za-z]?\d{1,3}[A-Za-z]?\b/ig, "")
    .replace(/^\s*\d{1,6}\s*$/, "").replace(/[·|,\-–]+/g, " ").replace(/\s+/g, " ").trim();
  return t || null;
}

/**
 * Square Order -> kitchen ticket. `catalog` is a Map of variation id -> {item, category}.
 * Only items in a food category are kept; a ticket with no food items comes back with items = [].
 */
export function ticketFromOrder(order, { catalog = new Map(), foodCategories = DEFAULT_FOOD_CATEGORIES, server = null } = {}) {
  const items = [];
  (order.line_items || []).forEach((li, i) => {
    const cat = catalog.get(li.catalog_object_id) || {};
    const category = cat.category || li.item_type_category || null;
    if (!isFoodCategory(category, foodCategories)) return;
    const qty = Math.max(1, Math.ceil(parseFloat(li.quantity || "1")) || 1);
    const variation = li.variation_name && !same(li.variation_name, "Regular") && !same(li.variation_name, li.name) ? li.variation_name : null;
    items.push({
      uid: li.uid || `li-${i}`, position: i, name: li.name || cat.item || "Item", variation, quantity: qty,
      note: li.note ? String(li.note).slice(0, 300) : null,
      modifiers: (li.modifiers || []).map((m) => m.name).filter(Boolean).slice(0, 20), category
    });
  });
  return {
    order_id: order.id, location_id: order.location_id || null,
    customer_no: customerNumber(order.ticket_name), customer_name: customerName(order),
    table_label: tableLabel(order.ticket_name, order), source: order.source?.name || null,
    server_name: server?.name || null, server_team_member_id: server?.id || null,
    square_state: order.state || "OPEN", square_version: order.version ?? null,
    placed_at: order.created_at, square_updated_at: order.updated_at || order.created_at, items
  };
}

// ---------------- live calls ----------------
/** Catalog (variation id -> item/category) plus the list of category names, cached in `settings` for 15 minutes. */
export async function loadCatalog(env, call, { force = false } = {}) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'kitchen_catalog'").first();
  if (row && !force) {
    try {
      const c = JSON.parse(row.value);
      if (Date.now() - c.at < 15 * 60000) return { index: new Map(c.items), categories: c.categories };
    } catch { /* refetch */ }
  }
  const objects = [];
  let cursor, guard = 0;
  do {
    const page = await call("GET", `/v2/catalog/list?types=ITEM,CATEGORY${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    objects.push(...(page.objects || []));
    cursor = page.cursor;
  } while (cursor && ++guard < 50);
  const index = catalogIndex(objects);
  const categories = objects.filter((o) => o.type === "CATEGORY").map((o) => o.category_data?.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
  const payload = JSON.stringify({ at: Date.now(), items: [...index.entries()], categories });
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('kitchen_catalog', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(payload).run();
  return { index, categories };
}

/** Who rang it in: the team member on the order's payment. Unpaid open tabs have no payment yet, so no server. */
export async function findServer(env, call, order) {
  for (const t of order.tenders || []) {
    let tm = t.team_member_id || t.employee_id || null;
    if (!tm && t.payment_id) {
      try { tm = (await call("GET", `/v2/payments/${encodeURIComponent(t.payment_id)}`)).payment?.team_member_id || null; } catch { /* needs PAYMENTS_READ */ }
    }
    if (!tm) continue;
    const row = await env.DB.prepare("SELECT name FROM team_members WHERE id = ?").bind(tm).first();
    if (row) return { id: tm, name: row.name };
    try {
      const m = (await call("GET", `/v2/team-members/${encodeURIComponent(tm)}`)).team_member;
      return { id: tm, name: [m?.given_name, m?.family_name].filter(Boolean).join(" ") || null };
    } catch { return { id: tm, name: null }; }
  }
  return null;
}

export async function fetchOrder(call, orderId) {
  const r = await call("GET", `/v2/orders/${encodeURIComponent(orderId)}`);
  if (!r.order) throw new HttpError(502, "Square didn't return that order.");
  return r.order;
}

/** Polling fallback: every order touched since `sinceIso` (open, completed or canceled), oldest update first. */
export async function fetchOrdersSince(call, sinceIso) {
  const locs = await call("GET", "/v2/locations");
  const locationIds = (locs.locations || []).filter((l) => l.status === "ACTIVE").map((l) => l.id).slice(0, 10);
  if (!locationIds.length) return [];
  const out = [];
  let cursor, guard = 0;
  do {
    const page = await call("POST", "/v2/orders/search", {
      location_ids: locationIds,
      query: {
        filter: { state_filter: { states: ["OPEN", "COMPLETED", "CANCELED"] }, date_time_filter: { updated_at: { start_at: sinceIso } } },
        sort: { sort_field: "UPDATED_AT", sort_order: "ASC" }
      },
      limit: 100, cursor
    });
    out.push(...(page.orders || []));
    cursor = page.cursor;
  } while (cursor && ++guard < 20);
  return out;
}
