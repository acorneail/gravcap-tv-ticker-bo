// Square integration: OAuth (server-side code flow with client secret), token refresh,
// and sync of Team Members, Scheduled Shifts, and Orders + Payments (employee attribution).
import { saveTokens, loadTokens, needsRefresh } from "./tokens.js";
import { HttpError } from "../lib/http.js";
import { dateInTz, DEFAULT_TZ } from "../lib/time.js";
import { bucketFor } from "../../public/js/shared/analytics.js";

export const SQUARE_VERSION = "2026-11-18";
export const SQUARE_SCOPES = ["MERCHANT_PROFILE_READ", "EMPLOYEES_READ", "TIMECARDS_READ", "ORDERS_READ", "PAYMENTS_READ", "ITEMS_READ"];

export function squareConfig(env) {
  const mode = (env.SQUARE_MODE || "fixture").toLowerCase(); // fixture | sandbox | production
  const base = mode === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
  const configured = !!(env.SQUARE_CLIENT_ID && env.SQUARE_CLIENT_SECRET) && mode !== "fixture";
  return { mode, base, configured, redirectUri: `${env.APP_BASE_URL}/api/square/callback` };
}

export function squareAuthorizeUrl(env, state) {
  const c = squareConfig(env);
  if (!c.configured) throw new HttpError(400, "Square app credentials are not set yet. See SETUP.md.");
  const u = new URL(`${c.base}/oauth2/authorize`);
  u.searchParams.set("client_id", env.SQUARE_CLIENT_ID);
  // Optional write permissions, asked for only when switched on: schedule changes, and servers placing orders from the app.
  const scopes = [...SQUARE_SCOPES];
  if (String(env.SQUARE_SCHEDULE_WRITE || "") === "1") scopes.push("TIMECARDS_WRITE");
  // Server ordering: create orders, take payment on a Square Terminal (PAYMENTS_WRITE), and pair Terminals (DEVICE_CREDENTIAL_MANAGEMENT)
  if (String(env.POS_ORDERING || "") === "1") scopes.push("ORDERS_WRITE", "PAYMENTS_WRITE", "DEVICE_CREDENTIAL_MANAGEMENT", "CUSTOMERS_READ", "CUSTOMERS_WRITE", "LOYALTY_READ", "LOYALTY_WRITE"); // + loyalty lookup / new members / points
  // Event ticket sales (events branch): hosted checkout + refunds, buyers in Square Customers, rewards points.
  if (String(env.EVENT_TICKETS || "") === "1") scopes.push("ORDERS_WRITE", "PAYMENTS_WRITE", "CUSTOMERS_READ", "CUSTOMERS_WRITE", "LOYALTY_READ", "LOYALTY_WRITE");
  u.searchParams.set("scope", [...new Set(scopes)].join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("redirect_uri", c.redirectUri);
  if (c.mode === "production") u.searchParams.set("session", "false");
  return u.toString();
}

async function tokenRequest(env, body, fetchImpl = fetch) {
  const c = squareConfig(env);
  const res = await fetchImpl(`${c.base}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/json", "Square-Version": SQUARE_VERSION },
    body: JSON.stringify({ client_id: env.SQUARE_CLIENT_ID, client_secret: env.SQUARE_CLIENT_SECRET, ...body })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, `Square sign-in failed: ${data.message || data.errors?.[0]?.detail || res.status}`);
  return data;
}

export async function squareExchangeCode(env, code, fetchImpl = fetch) {
  const c = squareConfig(env);
  const data = await tokenRequest(env, { code, grant_type: "authorization_code", redirect_uri: c.redirectUri }, fetchImpl);
  await saveTokens(env, "square", data, { merchant_id: data.merchant_id, mode: c.mode });
}

async function accessToken(env, fetchImpl = fetch) {
  const t = await loadTokens(env, "square");
  if (!t) throw new HttpError(400, "Square is not connected.");
  if (needsRefresh(t.expires_at, 3 * 86400) && t.refresh_token) {
    const data = await tokenRequest(env, { refresh_token: t.refresh_token, grant_type: "refresh_token" }, fetchImpl);
    await saveTokens(env, "square", data);
    return data.access_token;
  }
  return t.access_token;
}

export function squareClient(env, fetchImpl = fetch) {
  const c = squareConfig(env);
  return async function call(method, path, body) {
    const token = await accessToken(env, fetchImpl);
    const res = await fetchImpl(`${c.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "Square-Version": SQUARE_VERSION },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpError(502, `Square API ${path}: ${data.errors?.[0]?.detail || res.status}`);
    return data;
  };
}

async function paged(fn) {
  const out = [];
  let cursor;
  let guard = 0;
  do {
    const page = await fn(cursor);
    out.push(page);
    cursor = page.cursor;
  } while (cursor && ++guard < 200);
  return out;
}

export async function syncTeam(env, call) {
  const pages = await paged((cursor) => call("POST", "/v2/team-members/search", { query: { filter: { status: "ACTIVE" } }, limit: 200, cursor }));
  const members = pages.flatMap((p) => p.team_members || []);
  const stmts = [env.DB.prepare("DELETE FROM team_members WHERE is_example = 1")];
  for (const m of members) {
    let job = null;
    try {
      const ws = await call("GET", `/v2/team-members/${encodeURIComponent(m.id)}/wage-setting`);
      job = ws.wage_setting?.job_assignments?.[0]?.job_title || null;
    } catch { /* wage settings need extra permission on some accounts; job title is optional */ }
    stmts.push(env.DB.prepare(
      `INSERT INTO team_members (id, name, email, job_title, status, is_example, synced_at) VALUES (?, ?, ?, ?, ?, 0, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, email=excluded.email, job_title=COALESCE(excluded.job_title, team_members.job_title), status=excluded.status, synced_at=excluded.synced_at`
    ).bind(m.id, [m.given_name, m.family_name].filter(Boolean).join(" ") || m.id, m.email_address || null, job, m.status || "ACTIVE"));
  }
  await env.DB.batch(stmts);
  return members.length;
}

/** Map a Square ScheduledShift to our row; null for deleted/unpublished shifts. */
export function mapScheduledShift(s) {
  const d = s.published_shift_details;
  if (!d || d.is_deleted) return null;
  return { id: s.id, team_member_id: d.team_member_id || null, location_id: d.location_id || null, start_at: d.start_at, end_at: d.end_at, job_id: d.job_id || null };
}

export async function syncShifts(env, call, { fromIso, toIso }) {
  const pages = await paged((cursor) => call("POST", "/v2/labor/scheduled-shifts/search", {
    query: { filter: { scheduled_shift_statuses: ["PUBLISHED"], start: { start_at: fromIso, end_at: toIso } }, sort: { field: "START_AT", order: "ASC" } },
    limit: 50, cursor
  }));
  const rows = pages.flatMap((p) => p.scheduled_shifts || []).map(mapScheduledShift).filter(Boolean);
  // Changes made in the app that haven't been made in Square yet must survive a sync.
  const held = new Set((await env.DB.prepare("SELECT id FROM shifts WHERE pending_square IS NOT NULL").all()).results.map((r) => r.id));
  const stmts = [
    env.DB.prepare("DELETE FROM shifts WHERE is_example = 1"),
    env.DB.prepare("DELETE FROM shifts WHERE is_example = 0 AND pending_square IS NULL AND start_at >= ? AND start_at <= ?").bind(fromIso, toIso)
  ];
  for (const r of rows.filter((x) => !held.has(x.id))) {
    stmts.push(env.DB.prepare(
      "INSERT OR REPLACE INTO shifts (id, team_member_id, location_id, job_title, start_at, end_at, status, is_example, synced_at) VALUES (?, ?, ?, NULL, ?, ?, 'PUBLISHED', 0, datetime('now'))"
    ).bind(r.id, r.team_member_id, r.location_id, r.start_at, r.end_at));
  }
  await env.DB.batch(stmts);
  return rows.length;
}

/** Build variation id -> {item, category} from catalog ITEM + CATEGORY objects. */
export function catalogIndex(objects) {
  const cats = new Map();
  for (const o of objects) if (o.type === "CATEGORY") cats.set(o.id, o.category_data?.name || "");
  const idx = new Map();
  for (const o of objects) {
    if (o.type !== "ITEM") continue;
    const d = o.item_data || {};
    const catId = d.reporting_category?.id || d.categories?.[0]?.id || d.category_id;
    const category = cats.get(catId) || "";
    for (const v of d.variations || []) idx.set(v.id, { item: d.name, category });
  }
  return idx;
}

/** Turn Square orders + payments into sales_lines rows. */
export function mapOrdersToLines(orders, payments, catalog, tz = DEFAULT_TZ) {
  const byOrder = new Map();
  for (const p of payments) {
    const tm = p.team_member_id || p.employee_id;
    if (p.order_id && tm && !byOrder.has(p.order_id)) byOrder.set(p.order_id, tm);
  }
  const lines = [];
  for (const o of orders) {
    if (o.state !== "COMPLETED") continue;
    const closed = o.closed_at || o.created_at;
    const date = dateInTz(new Date(closed), tz);
    const tm = byOrder.get(o.id) || null;
    for (const li of o.line_items || []) {
      const cat = catalog.get(li.catalog_object_id) || {};
      const name = cat.item || li.name || "Custom amount";
      lines.push({
        id: `${o.id}:${li.uid}`,
        order_id: o.id,
        business_date: date,
        closed_at: closed,
        team_member_id: tm,
        item_name: name,
        variation_id: li.catalog_object_id || null,
        category_name: cat.category || null,
        bucket: bucketFor(cat.category, name),
        quantity: parseFloat(li.quantity || "1"),
        gross_cents: li.gross_sales_money?.amount ?? 0,
        discount_cents: li.total_discount_money?.amount ?? 0,
        is_void: 0
      });
    }
  }
  return lines;
}

export async function syncSales(env, call, { fromIso, toIso }) {
  const locs = await call("GET", "/v2/locations");
  const locationIds = (locs.locations || []).filter((l) => l.status === "ACTIVE").map((l) => l.id);
  if (!locationIds.length) return 0;
  const catPages = await paged((cursor) => call("GET", `/v2/catalog/list?types=ITEM,CATEGORY${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`));
  const catalog = catalogIndex(catPages.flatMap((p) => p.objects || []));
  const orderPages = await paged((cursor) => call("POST", "/v2/orders/search", {
    location_ids: locationIds.slice(0, 10),
    query: {
      filter: { state_filter: { states: ["COMPLETED"] }, date_time_filter: { closed_at: { start_at: fromIso, end_at: toIso } } },
      sort: { sort_field: "CLOSED_AT", sort_order: "ASC" }
    },
    limit: 500, cursor
  }));
  const orders = orderPages.flatMap((p) => p.orders || []);
  const payPages = await paged((cursor) => {
    const q = new URLSearchParams({ begin_time: fromIso, end_time: toIso, limit: "100" });
    if (cursor) q.set("cursor", cursor);
    return call("GET", `/v2/payments?${q}`);
  });
  const payments = payPages.flatMap((p) => p.payments || []);
  const tz = env.BUSINESS_TZ || DEFAULT_TZ;
  const lines = mapOrdersToLines(orders, payments, catalog, tz);
  const stmts = [env.DB.prepare("DELETE FROM sales_lines WHERE is_example = 1")];
  for (const l of lines) {
    stmts.push(env.DB.prepare(
      `INSERT OR REPLACE INTO sales_lines (id, order_id, business_date, closed_at, team_member_id, item_name, variation_id, category_name, bucket, quantity, gross_cents, discount_cents, is_void, is_example)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).bind(l.id, l.order_id, l.business_date, l.closed_at, l.team_member_id, l.item_name, l.variation_id, l.category_name, l.bucket, l.quantity, l.gross_cents, l.discount_cents, l.is_void));
  }
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return lines.length;
}

export async function squareSyncAll(env, { days = 35 } = {}, fetchImpl = fetch) {
  const call = squareClient(env, fetchImpl);
  const now = Date.now();
  const fromIso = new Date(now - days * 86400000).toISOString();
  const toIso = new Date(now).toISOString();
  const shiftsTo = new Date(now + 28 * 86400000).toISOString();
  const team = await syncTeam(env, call);
  const shifts = await syncShifts(env, call, { fromIso: new Date(now - 14 * 86400000).toISOString(), toIso: shiftsTo });
  const sales = await syncSales(env, call, { fromIso, toIso });
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('square_last_sync', ?)").bind(new Date().toISOString()).run();
  return { team, shifts, sales };
}

// ---- Applying an approved schedule change back to Square --------------------------------
// UpdateScheduledShift + PublishScheduledShift need TIMECARDS_WRITE. Writes are opt-in via
// SQUARE_SCHEDULE_WRITE=1 (and the scope added at connect time). Otherwise the request is
// marked "approved_update_square" so the manager changes it in Square by hand.
export function squareCanWriteSchedule(env) {
  return squareConfig(env).configured && String(env.SQUARE_SCHEDULE_WRITE || "") === "1";
}

/** Draft shift details for an approved request, given the current Square shift. */
export function draftForRequest(current, req) {
  const d = { ...(current.published_shift_details || current.draft_shift_details || {}) };
  if (req.request_type === "day_off") d.is_deleted = true;
  else if (req.request_type === "different_hours") { d.start_at = req.proposed_start_at; d.end_at = req.proposed_end_at; }
  else if (req.request_type === "swap") d.team_member_id = req.swap_team_member_id;
  return d;
}

export async function applyScheduleRequest(env, req, fetchImpl = fetch) {
  const call = squareClient(env, fetchImpl);
  const got = await call("GET", `/v2/labor/scheduled-shifts/${encodeURIComponent(req.shift_id)}`);
  const shift = got.scheduled_shift;
  if (!shift) throw new HttpError(502, "Square could not find that shift.");
  const upd = await call("PUT", `/v2/labor/scheduled-shifts/${encodeURIComponent(req.shift_id)}`, {
    scheduled_shift: { draft_shift_details: draftForRequest(shift, req), version: shift.version }
  });
  await call("POST", `/v2/labor/scheduled-shifts/${encodeURIComponent(req.shift_id)}/publish`, {
    idempotency_key: `gravcap-req-${req.id}`, version: upd.scheduled_shift?.version, scheduled_shift_notification_audience: "AFFECTED"
  });
  return "Updated and published in Square";
}

// ---- Manager edits to the schedule (add / edit / remove) --------------------------------
function squareShiftDetails(d) {
  const out = { team_member_id: d.team_member_id, start_at: d.start_at, end_at: d.end_at };
  if (d.location_id) out.location_id = d.location_id;
  if (d.note) out.notes = d.note;
  return out;
}

async function publishShift(call, id, version, key) {
  await call("POST", `/v2/labor/scheduled-shifts/${encodeURIComponent(id)}/publish`, {
    idempotency_key: key, version, scheduled_shift_notification_audience: "AFFECTED"
  });
}

/** Create + publish a new scheduled shift. Returns the Square shift id. */
export async function squareCreateShift(env, d, key, fetchImpl = fetch) {
  const call = squareClient(env, fetchImpl);
  let locationId = d.location_id;
  if (!locationId) {
    const locs = await call("GET", "/v2/locations");
    locationId = (locs.locations || []).find((l) => l.status === "ACTIVE")?.id;
  }
  if (!locationId) throw new HttpError(502, "Square has no active location to put the shift on.");
  const created = await call("POST", "/v2/labor/scheduled-shifts", {
    idempotency_key: key,
    scheduled_shift: { draft_shift_details: squareShiftDetails({ ...d, location_id: locationId }) }
  });
  const shift = created.scheduled_shift;
  if (!shift?.id) throw new HttpError(502, "Square did not return the new shift.");
  await publishShift(call, shift.id, shift.version, `${key}-pub`);
  return { id: shift.id, location_id: locationId };
}

/** Update (or delete with remove=true) an existing shift and publish it. */
export async function squareChangeShift(env, id, d, { remove = false, key }, fetchImpl = fetch) {
  const call = squareClient(env, fetchImpl);
  const got = await call("GET", `/v2/labor/scheduled-shifts/${encodeURIComponent(id)}`);
  const current = got.scheduled_shift;
  if (!current) throw new HttpError(502, "Square could not find that shift.");
  const base = { ...(current.published_shift_details || current.draft_shift_details || {}) };
  const details = remove ? { ...base, is_deleted: true } : { ...base, ...squareShiftDetails({ ...d, location_id: base.location_id }) };
  const upd = await call("PUT", `/v2/labor/scheduled-shifts/${encodeURIComponent(id)}`, {
    scheduled_shift: { draft_shift_details: details, version: current.version }
  });
  await publishShift(call, id, upd.scheduled_shift?.version, key);
}
