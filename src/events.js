// Events and ticket sales (in-house replacement for SimpleTix).
//   Owners (admin role) create, edit, duplicate and cancel events, see reports, export attendees and refund orders.
//   The public tickets page (no login) lists published events and sells through Square hosted checkout.
//   Tickets are issued only after Square confirms the payment (webhook, the buyer's return to the confirmation page,
//   or the every-minute sweep, which all re-read the order from Square). A checkout holds its tickets for a few minutes.
//   Door check-in: any staff login, or a door phone unlocked with the event's door PIN (scoped to that event).
// EVENT_TICKETS: "0" off (default) | "sample" fake events + simulated checkout | "1" live through Square.
import { json, HttpError, readJson, parseCookies } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { sha256, randomToken, hashPassword, verifyPassword } from "./lib/crypto.js";
import { dateInTz, addDays, DEFAULT_TZ } from "./lib/time.js";
import { qrSvg } from "./lib/qr.js";
import { assertNotLocked, recordFailure } from "./lib/ratelimit.js";
import {
  eventsMode, computeTotals, newTicketCode, formatCode, normalizeCode, QR_PREFIX, slugify,
  validateEventInput, validateBuyer, availability, salesState, googleCalendarUrl, outlookWebUrl, eventIcs
} from "./events-core.js";
import { renderTicketEmail, qrPng, qrSig, emailReadiness, sendViaBrevo } from "./events-email.js";
import {
  eventsSquareCall, friendlyEventSquareError, eventLocationId, findOrCreateCustomer, paymentLinkBody, createPaymentLink,
  deletePaymentLink, squarePaidStatus, refundPayment, loyaltyForOrder, listSquareTaxes
} from "./events-square.js";
import { SAMPLE_EVENTS, SAMPLE_TAXES, SAMPLE_NOTE } from "./data/eventsSample.js";
import {
  createFromInput, updateThisOccurrence, updateSeriesFromEvent, attachStandaloneToNewSeries,
  skipOccurrence, cancelSeriesFuture, loadSeriesView, calendarRecurrence, ensureAllHorizons,
  previewRecurrence, seriesLabel, sellOneGate, applyGateToEvent, ticketsOpenAfterLabel
} from "./events-series.js";

const MIN = 60000;
const nowIso = () => new Date().toISOString();
const tz = (env) => env.BUSINESS_TZ || DEFAULT_TZ;
const VENUE = { name: "GravCap Brewing", address: "14 N. Washington Street, Oxford, MI 48371" };
const MAX_TICKETS_PER_ORDER = 20;
const DOOR_COOKIE = "gc_door";

const niceLocal = (l) => { const [d, t] = String(l || "").split("T"); if (!t) return l || ""; const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return `${new Date(Date.UTC(y, m - 1, dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })} at ${h % 12 || 12}${mi ? `:${String(mi).padStart(2, "0")}` : ""} ${h >= 12 ? "PM" : "AM"}`; };
// ---------------- settings ----------------
async function getSetting(db, key) { const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first(); return r ? r.value : null; }
async function putSetting(db, key, value) { await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run(); }

export const DEFAULT_CONFIG = {
  fee_per_ticket_cents: 0, fee_pct: 0, fee_name: "Service fee", fee_taxable: false,
  taxes: [],                 // [{ id, name, percentage }] picked from the Square catalog (Dashboard: Items, Taxes)
  hold_minutes: 15, location_id: null, rewards_checkbox: true, support_email: null,
  // Venue (public pages, calendar files and the ticket email). "Where inside" is for the floor/room once it's known.
  venue_name: VENUE.name, venue_address: VENUE.address, venue_floor: "", venue_phone: "",
  // Ticket email. Provider "preview" saves emails for the owner to look at; "brevo" sends (only when EVENT_TICKETS = "1").
  email_provider: "preview", email_from_name: "GravCap Brewing", email_from: null, email_reply_to: null,
  email_default_headline: "Your Tickets", email_default_header_image_id: null,
  email_good_to_know: "Show the QR code at the door, on your phone or printed. Each ticket gets one person in.\nEach code works once, so please don't share screenshots of your tickets."
};
export const venueOf = (cfg) => ({ name: cfg.venue_name || VENUE.name, address: cfg.venue_address || VENUE.address, floor: cfg.venue_floor || "", phone: cfg.venue_phone || "" });
export async function eventsConfig(db) {
  let saved = {};
  try { saved = JSON.parse((await getSetting(db, "events_config")) || "{}") || {}; } catch { saved = {}; }
  return { ...DEFAULT_CONFIG, ...saved };
}

// ---------------- rate limiting ----------------
async function rateHit(env, bucket, limit, minutes) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM event_rate WHERE bucket = ? AND at > datetime('now', ?)").bind(bucket, `-${minutes} minutes`).first();
  if ((r?.n || 0) >= limit) throw new HttpError(429, "Too many tries from this connection. Please wait a few minutes and try again.");
  await env.DB.prepare("INSERT INTO event_rate (bucket) VALUES (?)").bind(bucket).run();
  if (Math.random() < 0.05) await env.DB.prepare("DELETE FROM event_rate WHERE at < datetime('now', '-1 day')").run();
}

// ---------------- loading ----------------
async function typesFor(db, eventId) {
  return (await db.prepare("SELECT * FROM event_ticket_types WHERE event_id = ? ORDER BY sort, id").bind(eventId).all()).results;
}
/** Map(typeId -> sold + currently held). */
async function usedByType(db, eventId, now = nowIso()) {
  const rows = (await db.prepare(
    `SELECT i.ticket_type_id AS t, SUM(i.qty) AS n FROM event_order_items i JOIN event_orders o ON o.id = i.order_id
      WHERE o.event_id = ? AND (o.status = 'paid' OR (o.status = 'pending' AND o.hold_expires_at > ?)) GROUP BY i.ticket_type_id`
  ).bind(eventId, now).all()).results;
  return new Map(rows.map((r) => [r.t, r.n]));
}
async function soldByType(db, eventId) {
  const rows = (await db.prepare(
    `SELECT i.ticket_type_id AS t, SUM(i.qty) AS n, SUM(i.qty * i.unit_cents) AS gross FROM event_order_items i JOIN event_orders o ON o.id = i.order_id
      WHERE o.event_id = ? AND o.status = 'paid' GROUP BY i.ticket_type_id`
  ).bind(eventId).all()).results;
  return new Map(rows.map((r) => [r.t, { n: r.n, gross: r.gross }]));
}
async function eventBySlug(env, slug) {
  const mode = eventsMode(env);
  const ev = await env.DB.prepare("SELECT * FROM events WHERE slug = ?").bind(String(slug || "").slice(0, 100)).first();
  // With sales off (EVENT_TICKETS = "0") only free events are public; a paid event's page, calendar file and checkout 404.
  if (!ev || ev.status === "draft" || ev.series_edit === "skipped" || (ev.is_sample && mode !== "sample") || (mode === "off" && !ev.is_free)) throw new HttpError(404, "That event isn't available.");
  return ev;
}
const imageUrl = (ev) => (ev.image_id ? `/api/public/event-images/${ev.image_id}` : null);

// ---------------- sample events ----------------
export async function ensureSampleEvents(env, { force = false } = {}) {
  if (eventsMode(env) !== "sample") return;
  const db = env.DB;
  const flag = await getSetting(db, "events_sample_loaded");
  if (!force && flag) return;
  const today = dateInTz(new Date(), tz(env));
  for (const s of SAMPLE_EVENTS) {
    const day = addDays(today, s.days);
    const input = validateEventInput({
      title: s.title, description: s.description, starts_local: `${day}T${s.start}`, doors_local: s.doors ? `${day}T${s.doors}` : "", ends_local: `${day}T${s.end}`,
      capacity: s.capacity, status: "published", is_free: !!s.free, ticket_types: (s.types || []).map((t) => ({ ...t, price_cents: t.price_cents }))
    }, { tz: tz(env) });
    const slug = `sample-${s.key}-${day}`;
    if (await db.prepare("SELECT 1 x FROM events WHERE slug = ?").bind(slug).first()) continue;
    await insertEvent(env, { name: "Sample data" }, input, { slug, isSample: 1 });
  }
  await putSetting(db, "events_sample_loaded", "1");
}
async function removeSampleEvents(env) {
  const db = env.DB;
  const ids = (await db.prepare("SELECT id FROM events WHERE is_sample = 1").all()).results.map((r) => r.id);
  for (const id of ids) await deleteEventRows(db, id);
  await putSetting(db, "events_sample_loaded", "removed");
  return ids.length;
}
async function deleteEventRows(db, id) {
  await db.prepare("DELETE FROM event_checkins WHERE event_id = ?").bind(id).run();
  await db.prepare("DELETE FROM event_tickets WHERE event_id = ?").bind(id).run();
  await db.prepare("DELETE FROM event_order_items WHERE order_id IN (SELECT id FROM event_orders WHERE event_id = ?)").bind(id).run();
  await db.prepare("DELETE FROM event_orders WHERE event_id = ?").bind(id).run();
  await db.prepare("DELETE FROM event_door_passes WHERE event_id = ?").bind(id).run();
  await db.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(id).run();
  await db.prepare("DELETE FROM events WHERE id = ?").bind(id).run();
}

// ---------------- owner: create / edit ----------------
async function uniqueSlug(db, base, exceptId = 0) {
  let slug = base, n = 2;
  while (await db.prepare("SELECT 1 x FROM events WHERE slug = ? AND id != ?").bind(slug, exceptId).first()) slug = `${base}-${n++}`;
  return slug;
}
async function insertEvent(env, user, v, { slug, isSample = 0 } = {}) {
  const db = env.DB;
  const s = slug || await uniqueSlug(db, slugify(v.title, v.starts_local.slice(0, 10)));
  const pin = v.door_pin ? await hashPassword(v.door_pin) : null;
  const r = await db.prepare(
    `INSERT INTO events (slug, title, description, starts_local, starts_at, doors_local, doors_at, ends_local, ends_at, capacity,
       sales_start_at, sales_end_at, sales_start_local, sales_end_local, status, image_id, door_pin_hash, is_sample, created_by, created_by_name, updated_by_name,
       is_free, email_header_image_id, email_headline)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(s, v.title, v.description, v.starts_local, v.starts_at, v.doors_local, v.doors_at, v.ends_local, v.ends_at, v.capacity,
    v.sales_start_at, v.sales_end_at, v.sales_start_local, v.sales_end_local, v.status, v.image_id, pin, isSample, user.id ?? null, user.name, user.name,
    v.is_free ? 1 : 0, v.email_header_image_id ?? null, v.email_headline ?? null).run();
  const id = r.meta.last_row_id;
  for (const t of v.types) {
    await db.prepare("INSERT INTO event_ticket_types (event_id, name, description, price_cents, qty, max_per_order, sort, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, t.name, t.description, t.price_cents, t.qty, t.max_per_order, t.sort, t.active).run();
  }
  return id;
}

async function updateEvent(env, user, id, v) {
  const db = env.DB;
  const ev = await db.prepare("SELECT * FROM events WHERE id = ?").bind(id).first();
  if (!ev) throw new HttpError(404, "Event not found.");
  if (ev.status === "canceled") throw new HttpError(409, "This event was canceled. Duplicate it to set up a new date.");
  const existing = await typesFor(db, id);
  const sold = await soldByType(db, id);
  const held = await usedByType(db, id);
  const hasOrders = !!(await db.prepare("SELECT 1 x FROM event_orders WHERE event_id = ? LIMIT 1").bind(id).first());
  // Slug (the public link) stays put once anyone could have shared it.
  const slug = ev.status === "draft" && !hasOrders ? await uniqueSlug(db, slugify(v.title, v.starts_local.slice(0, 10)), id) : ev.slug;
  if (v.is_free && !ev.is_free) {
    const live = await db.prepare("SELECT 1 x FROM event_orders WHERE event_id = ? AND (status = 'paid' OR (status = 'pending' AND hold_expires_at > ?)) LIMIT 1").bind(id, nowIso()).first();
    if (live) throw new HttpError(409, "People already have tickets for this event, so it can't become a free (no-ticket) event. Cancel it with refunds, or keep it ticketed.");
  }
  for (const t of v.types) {
    if (t.id && !existing.some((e) => e.id === t.id)) throw new HttpError(400, "A ticket type doesn't belong to this event.");
    const used = held.get(t.id) || 0;
    if (t.id && t.qty < used) throw new HttpError(400, `${t.name}: ${used} are already sold or in someone's checkout, so the quantity can't go below ${used}.`);
  }
  const totalUsed = [...held.values()].reduce((s, n) => s + n, 0);
  if (v.capacity != null && v.capacity < totalUsed) throw new HttpError(400, `${totalUsed} tickets are already sold or held, so capacity can't go below ${totalUsed}.`);
  let pinSql = "", pinArgs = [];
  if (v.door_pin !== undefined) { pinSql = ", door_pin_hash = ?"; pinArgs = [v.door_pin ? await hashPassword(v.door_pin) : null]; }
  await db.prepare(
    `UPDATE events SET slug = ?, title = ?, description = ?, starts_local = ?, starts_at = ?, doors_local = ?, doors_at = ?, ends_local = ?, ends_at = ?,
       capacity = ?, sales_start_at = ?, sales_end_at = ?, sales_start_local = ?, sales_end_local = ?, status = ?, image_id = ?,
       is_free = ?, email_header_image_id = ?, email_headline = ?,
       updated_by_name = ?, updated_at = datetime('now')${pinSql} WHERE id = ?`
  ).bind(slug, v.title, v.description, v.starts_local, v.starts_at, v.doors_local, v.doors_at, v.ends_local, v.ends_at, v.capacity,
    v.sales_start_at, v.sales_end_at, v.sales_start_local, v.sales_end_local, v.status, v.image_id,
    v.is_free ? 1 : 0, v.email_header_image_id ?? null, v.email_headline ?? null, user.name, ...pinArgs, id).run();
  if (v.is_free) return; // a free event keeps its old ticket types (if any) untouched; they come back if it's made ticketed again
  const keep = new Set();
  for (const t of v.types) {
    if (t.id) {
      keep.add(t.id);
      await db.prepare("UPDATE event_ticket_types SET name = ?, description = ?, price_cents = ?, qty = ?, max_per_order = ?, sort = ?, active = ? WHERE id = ? AND event_id = ?")
        .bind(t.name, t.description, t.price_cents, t.qty, t.max_per_order, t.sort, t.active, t.id, id).run();
    } else {
      await db.prepare("INSERT INTO event_ticket_types (event_id, name, description, price_cents, qty, max_per_order, sort, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, t.name, t.description, t.price_cents, t.qty, t.max_per_order, t.sort, t.active).run();
    }
  }
  for (const e of existing) {
    if (keep.has(e.id)) continue;
    const anyOrder = await db.prepare("SELECT 1 x FROM event_order_items WHERE ticket_type_id = ? LIMIT 1").bind(e.id).first();
    if (anyOrder || sold.get(e.id)) await db.prepare("UPDATE event_ticket_types SET active = 0 WHERE id = ?").bind(e.id).run(); // keep history, stop selling
    else await db.prepare("DELETE FROM event_ticket_types WHERE id = ?").bind(e.id).run();
  }
}

async function adminEventView(env, ev, { seriesCache, gateCache } = {}) {
  const db = env.DB;
  const types = await typesFor(db, ev.id);
  const sold = await soldByType(db, ev.id);
  const used = await usedByType(db, ev.id);
  const left = availability(types, used, ev.capacity);
  const ticketsSold = [...sold.values()].reduce((s, x) => s + x.n, 0);
  const checkedIn = (await db.prepare("SELECT COUNT(*) AS n FROM event_tickets WHERE event_id = ? AND status = 'valid' AND checked_in_at IS NOT NULL").bind(ev.id).first()).n;
  const { door_pin_hash, ...rest } = ev;
  let series = null;
  if (ev.series_id) {
    if (seriesCache && seriesCache.has(ev.series_id)) series = seriesCache.get(ev.series_id);
    else {
      series = await loadSeriesView(env, ev);
      if (seriesCache) seriesCache.set(ev.series_id, series);
    }
  }
  const gate = await sellOneGate(env, ev, { cache: gateCache || seriesCache?.gate || undefined });
  const evg = applyGateToEvent(ev, gate);
  const openAfter = gate.gated ? ticketsOpenAfterLabel(gate.tickets_open_after_local) : "";
  return {
    ...rest, has_door_pin: !!door_pin_hash, image_url: imageUrl(ev), sample: !!ev.is_sample, is_free: !!ev.is_free,
    email_header_url: ev.email_header_image_id ? `/api/public/event-images/${ev.email_header_image_id}` : null,
    state: salesState(evg, { left: [...left.values()].reduce((s, n) => s + n, 0) }),
    tickets_sold: ticketsSold, checked_in: checkedIn, series,
    sell_one_gated: !!gate.gated, tickets_open_after_local: gate.tickets_open_after_local || null,
    tickets_open_after_label: openAfter || null,
    ticket_types: types.map((t) => ({ ...t, active: !!t.active, sold: sold.get(t.id)?.n || 0, held_or_sold: used.get(t.id) || 0, left: left.get(t.id) || 0 }))
  };
}

// ---------------- public views ----------------
function publicTypes(types, left) {
  return types.filter((t) => t.active).map((t) => {
    const n = left.get(t.id) || 0;
    return { id: t.id, name: t.name, description: t.description, price_cents: t.price_cents, max_per_order: Math.min(t.max_per_order, n), left: n <= 10 ? n : null, sold_out: n <= 0 };
  });
}
function publicConfig(cfg) {
  return { fee_per_ticket_cents: cfg.fee_per_ticket_cents, fee_pct: cfg.fee_pct, fee_name: cfg.fee_name, fee_taxable: !!cfg.fee_taxable,
    taxes: (cfg.taxes || []).map((t) => ({ name: t.name, percentage: t.percentage })), hold_minutes: cfg.hold_minutes, rewards_checkbox: !!cfg.rewards_checkbox };
}
function calendarLinks(env, ev, venue, rec = {}) {
  const base = (env.APP_BASE_URL || "").replace(/\/$/, "");
  const location = `${venue.name}, ${venue.address}`;
  const page = `${base}/tickets/event?e=${encodeURIComponent(ev.slug)}`;
  const repeats = rec.label ? ` Repeats: ${rec.label}.` : "";
  const details = `${String(ev.description || "").replace(SAMPLE_NOTE, "").trim()}${ev.description ? "\n\n" : ""}Free, no tickets needed.${repeats}${venue.floor ? `\n${venue.floor}` : ""}\n${page}`.trim();
  return {
    google: googleCalendarUrl(ev, { location, details, rrule: rec.rrule }),
    outlook_web: outlookWebUrl(ev, { location, details }),
    ics: `/api/public/events/${encodeURIComponent(ev.slug)}/calendar.ics`,
    _ics: () => eventIcs(ev, { location, details, url: page, rrule: rec.rrule, exdates: rec.exdates, uid: rec.uid })
  };
}
async function recurrenceFor(env, ev) {
  if (!ev.series_id || ev.series_edit === "skipped") return {};
  const s = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(ev.series_id).first();
  if (!s) return {};
  const nights = (await env.DB.prepare("SELECT starts_at, series_edit, status, occurrence_date FROM events WHERE series_id = ?").bind(s.id).all()).results;
  const rec = ev.series_edit === "follows" ? calendarRecurrence(env, ev, s, nights) : { rrule: "", exdates: [], uid: "" };
  rec.label = seriesLabel(s);
  return rec;
}
async function publicEventView(env, ev, { full = false, cfg = null } = {}) {
  if (ev.is_free) {
    const c = cfg || await eventsConfig(env.DB);
    const venue = venueOf(c);
    const out = {
      slug: ev.slug, title: ev.title, starts_local: ev.starts_local, doors_local: ev.doors_local, ends_local: ev.ends_local,
      image_url: imageUrl(ev), state: salesState(ev), sample: !!ev.is_sample, is_free: true, from_cents: null,
      cancel_reason: ev.status === "canceled" ? (ev.cancel_reason || null) : undefined
    };
    const rec = await recurrenceFor(env, ev);
    const { _ics, ...cal } = calendarLinks(env, ev, venue, rec);
    if (ev.status !== "canceled") out.calendar = cal; // the list shows the calendar buttons too
    if (rec.label) out.repeats = rec.label;
    if (full) Object.assign(out, { description: ev.description, ticket_types: [], venue, calendar: cal, repeats: rec.label || undefined });
    return out;
  }
  const types = await typesFor(env.DB, ev.id);
  const left = availability(types, await usedByType(env.DB, ev.id), ev.capacity);
  const totalLeft = [...left.values()].reduce((s, n) => s + n, 0);
  const pt = publicTypes(types, left);
  const gate = await sellOneGate(env, ev, { cache: cfg && cfg._gateCache });
  const evg = applyGateToEvent(ev, gate);
  const openAfter = gate.gated ? ticketsOpenAfterLabel(gate.tickets_open_after_local) : "";
  const out = {
    slug: ev.slug, title: ev.title, starts_local: ev.starts_local, doors_local: ev.doors_local, ends_local: ev.ends_local,
    image_url: imageUrl(ev), state: salesState(evg, { left: totalLeft }), sample: !!ev.is_sample,
    from_cents: pt.length ? Math.min(...pt.map((t) => t.price_cents)) : null,
    sales_start_local: evg.sales_start_local, cancel_reason: ev.status === "canceled" ? (ev.cancel_reason || null) : undefined,
    tickets_open_after_local: gate.gated ? gate.tickets_open_after_local : undefined,
    tickets_open_after_label: openAfter || undefined
  };
  if (full) Object.assign(out, { description: ev.description, ticket_types: pt, venue: venueOf(cfg || await eventsConfig(env.DB)) });
  return out;
}

// ---------------- checkout ----------------
async function createCheckout(env, request, slug, b) {
  const mode = eventsMode(env);
  if (mode === "off") throw new HttpError(404, "That event isn't available.");
  const ip = clientIp(request);
  await rateHit(env, `co:${ip}`, 8, 10);
  if (String(b.website || "").trim() || String(b.fax || "").trim()) { // honeypot fields people never see
    throw new HttpError(400, "We couldn't start that checkout. Please refresh the page and try again.");
  }
  const ev = await eventBySlug(env, slug);
  if (ev.is_free) throw new HttpError(409, "This event is free. No tickets needed, just come by.");
  const db = env.DB;
  const types = await typesFor(db, ev.id);
  const leftNow = availability(types, await usedByType(db, ev.id), ev.capacity);
  const gate = await sellOneGate(env, ev);
  const evg = applyGateToEvent(ev, gate);
  const state = salesState(evg, { left: [...leftNow.values()].reduce((s, n) => s + n, 0) });
  if (state !== "on_sale") throw new HttpError(409, {
    canceled: "This event was canceled.", sold_out: "Sorry, this event is sold out.",
    not_yet: gate.gated && gate.tickets_open_after_local
      ? `Tickets for this night open after the ${ticketsOpenAfterLabel(gate.tickets_open_after_local)} show ends.`
      : "Tickets aren't on sale yet.",
    ended: "Online ticket sales for this event have ended.", past: "This event already happened.", draft: "That event isn't available."
  }[state] || "Tickets aren't available.");
  const buyer = validateBuyer(b);
  const wanted = (Array.isArray(b.items) ? b.items : []).map((i) => ({ id: Number(i.ticket_type_id), qty: Number(i.qty) })).filter((i) => i.qty > 0);
  if (!wanted.length) throw new HttpError(400, "Choose at least one ticket.");
  const lines = [];
  for (const w of wanted) {
    const t = types.find((x) => x.id === w.id && x.active);
    if (!t || !Number.isInteger(w.qty)) throw new HttpError(400, "One of those ticket types isn't available any more. Please refresh.");
    if (w.qty > t.max_per_order) throw new HttpError(400, `${t.name}: up to ${t.max_per_order} per order.`);
    if (lines.some((l) => l.ticket_type_id === t.id)) throw new HttpError(400, "Each ticket type only once, please.");
    lines.push({ ticket_type_id: t.id, name: t.name, qty: w.qty, unit_cents: t.price_cents, price_cents: t.price_cents });
  }
  const qty = lines.reduce((s, l) => s + l.qty, 0);
  if (qty > MAX_TICKETS_PER_ORDER) throw new HttpError(400, `Up to ${MAX_TICKETS_PER_ORDER} tickets per order.`);
  const holds = await db.prepare("SELECT COUNT(*) AS n FROM event_orders WHERE status = 'pending' AND hold_expires_at > ? AND (buyer_email = ? OR ip = ?)").bind(nowIso(), buyer.email, ip).first();
  if (holds.n >= 3) throw new HttpError(429, "You already have checkouts open. Finish or cancel one of them first.");
  const cfg = await eventsConfig(db);
  const totals = computeTotals(lines, cfg);
  const publicId = randomToken(18);
  const hold = new Date(Date.now() + Math.min(30, Math.max(5, Number(cfg.hold_minutes) || 15)) * MIN).toISOString();
  const ins = await db.prepare(
    `INSERT INTO event_orders (public_id, event_id, status, buyer_name, buyer_email, buyer_phone, rewards_opt_in, qty, subtotal_cents, fee_cents, tax_cents, total_cents, hold_expires_at, is_sample, ip)
     VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(publicId, ev.id, buyer.name, buyer.email, buyer.phone, b.rewards_opt_in && buyer.phone ? 1 : 0, qty, totals.subtotal_cents, totals.fee_cents, totals.tax_cents, totals.total_cents, hold, mode === "sample" ? 1 : 0, ip).run();
  const orderId = ins.meta.last_row_id;
  await db.batch(lines.map((l) => db.prepare("INSERT INTO event_order_items (order_id, ticket_type_id, name, qty, unit_cents) VALUES (?, ?, ?, ?, ?)").bind(orderId, l.ticket_type_id, l.name, l.qty, l.unit_cents)));
  // Hold first, then check (two buyers racing for the last seats can't both get them; the later one is told right away).
  const release = async () => {
    await db.prepare("DELETE FROM event_order_items WHERE order_id = ?").bind(orderId).run();
    await db.prepare("DELETE FROM event_orders WHERE id = ?").bind(orderId).run();
  };
  const used = await usedByType(db, ev.id);
  const totalUsed = [...used.values()].reduce((s, n) => s + n, 0);
  for (const l of lines) {
    const t = types.find((x) => x.id === l.ticket_type_id);
    if ((used.get(t.id) || 0) > t.qty || (ev.capacity != null && totalUsed > ev.capacity)) {
      await release();
      const left = Math.max(0, Math.min(t.qty - ((used.get(t.id) || 0) - l.qty), ev.capacity == null ? Infinity : ev.capacity - (totalUsed - qty)));
      throw new HttpError(409, left ? `Only ${left} ${t.name} ticket${left === 1 ? "" : "s"} left. Please lower the number and try again.` : `${t.name} just sold out.`);
    }
  }
  let row = await db.prepare("SELECT * FROM event_orders WHERE id = ?").bind(orderId).first();
  const base = (env.APP_BASE_URL || new URL(request.url).origin).replace(/\/$/, "");
  const orderPage = `/tickets/order?o=${encodeURIComponent(publicId)}`;
  if (totals.total_cents === 0) { // free tickets: nothing to charge
    await issueTickets(env, row, { payment_id: null, free: true });
    return { order: publicId, next: orderPage };
  }
  if (mode === "sample") return { order: publicId, next: `/tickets/sample-pay?o=${encodeURIComponent(publicId)}`, sample: true };
  const call = await eventsSquareCall(env);
  if (!call) { await release(); throw new HttpError(503, "Online ticket sales are paused right now. Please try again later."); }
  try {
    const locationId = cfg.location_id || await eventLocationId(env, call, getSetting);
    let customerId = null;
    try { customerId = await findOrCreateCustomer(call, buyer, { idempotencyKey: `evc-${publicId}` }); } catch (e) { console.error("event customer link failed", e && e.message); }
    const body = paymentLinkBody({ order: row, event: ev, items: lines, cfg, locationId, customerId, redirectUrl: `${base}${orderPage}&back=1`, supportEmail: cfg.support_email });
    const link = await createPaymentLink(call, body);
    await db.prepare("UPDATE event_orders SET square_order_id = ?, square_payment_link_id = ?, checkout_url = ?, square_customer_id = ? WHERE id = ?")
      .bind(link.order_id, link.id, link.url, customerId, orderId).run();
    return { order: publicId, next: link.url };
  } catch (e) {
    await release();
    if (e instanceof HttpError && e.status < 500 && e.status !== 502) throw e;
    console.error("event checkout failed", e && e.message);
    throw friendlyEventSquareError(e);
  }
}

// ---------------- issuing ----------------
/** Mark the order paid (once) and make its tickets. Safe to call from the webhook, the return page and the sweep at the same time. */
export async function issueTickets(env, row, info = {}) {
  const db = env.DB;
  const claim = await db.prepare(
    `UPDATE event_orders SET status = 'paid', paid_at = ?, square_payment_id = COALESCE(?, square_payment_id),
       total_cents = COALESCE(?, total_cents), tax_cents = COALESCE(?, tax_cents), fee_cents = COALESCE(?, fee_cents),
       square_customer_id = COALESCE(square_customer_id, ?)
     WHERE id = ? AND status IN ('pending','expired','abandoned')`
  ).bind(nowIso(), info.payment_id ?? null, info.total_cents ?? null, info.tax_cents ?? null, info.fee_cents ?? null, info.customer_id ?? null, row.id).run();
  if (!claim.meta.changes) return false;
  if (row.status !== "pending" || row.hold_expires_at < nowIso()) {
    // Paid after the hold ran out: still honored (they paid), but tell the owner if that pushed the event over.
    const ev = await db.prepare("SELECT * FROM events WHERE id = ?").bind(row.event_id).first();
    const types = await typesFor(db, ev.id);
    const used = await usedByType(db, ev.id);
    const over = types.some((t) => (used.get(t.id) || 0) > t.qty) || (ev.capacity != null && [...used.values()].reduce((s, n) => s + n, 0) > ev.capacity);
    if (over) await db.prepare("UPDATE event_orders SET oversold = 1 WHERE id = ?").bind(row.id).run();
  }
  const items = (await db.prepare("SELECT * FROM event_order_items WHERE order_id = ? ORDER BY ticket_type_id").bind(row.id).all()).results;
  let seq = 0;
  for (const it of items) {
    for (let k = 0; k < it.qty; k++) {
      seq++;
      for (let attempt = 0; ; attempt++) {
        try {
          await db.prepare("INSERT INTO event_tickets (code, order_id, event_id, ticket_type_id, seq) VALUES (?, ?, ?, ?, ?)").bind(newTicketCode(), row.id, row.event_id, it.ticket_type_id, seq).run();
          break;
        } catch (e) { if (attempt >= 4 || !/UNIQUE/i.test(String(e && e.message))) throw e; }
      }
    }
  }
  // Rewards points (live) are a bonus: never let them stop the tickets.
  if (row.is_sample) {
    await db.prepare("UPDATE event_orders SET loyalty_note = ?, square_customer_id = COALESCE(square_customer_id, ?) WHERE id = ?")
      .bind("Sample: would link to Square Customers", `SAMPLE-CUST-${(await sha256(row.buyer_email)).slice(0, 10)}`, row.id).run();
  } else if (row.square_order_id) {
    try {
      const call = await eventsSquareCall(env);
      const fresh = await db.prepare("SELECT * FROM event_orders WHERE id = ?").bind(row.id).first();
      if (call) {
        const cfg = await eventsConfig(db);
        const note = await loyaltyForOrder(call, {
          customerId: fresh.square_customer_id, phoneE164: fresh.buyer_phone ? `+1${fresh.buyer_phone}` : null, optIn: !!fresh.rewards_opt_in,
          squareOrderId: fresh.square_order_id, locationId: cfg.location_id || await eventLocationId(env, call, getSetting), key: `evp-${fresh.public_id}`
        });
        await db.prepare("UPDATE event_orders SET loyalty_note = ? WHERE id = ?").bind(note, row.id).run();
      }
    } catch (e) {
      await db.prepare("UPDATE event_orders SET loyalty_note = ? WHERE id = ?").bind("Points not added (Square didn't answer). Add them in Square if needed.", row.id).run();
    }
  }
  // The ticket email is a bonus too: the tickets are already on the confirmation page.
  try { await deliverTicketEmail(env, row.id, { kind: "tickets" }); } catch (e) { console.error("ticket email failed", e && e.message); }
  return true;
}

// ---------------- ticket email ----------------
const absBase = (env) => (env.APP_BASE_URL || "").replace(/\/$/, "");
async function emailModel(env, { ev, order, tickets, items, cfg, test = false }) {
  const base = absBase(env);
  const headerId = ev.email_header_image_id || ev.image_id || cfg.email_default_header_image_id;
  const venue = venueOf(cfg);
  return {
    event: ev, venue, buyer_name: order.buyer_name, order_ref: order.ref, items, total_cents: order.total_cents,
    tickets: await Promise.all(tickets.map(async (t) => ({ ...t, qr_url: `${base}/api/public/qr/${encodeURIComponent(t.raw)}.png?k=${await qrSig(env, t.raw)}` }))),
    header: { image_url: headerId ? `${base}/api/public/event-images/${headerId}` : null, headline: ev.email_headline || cfg.email_default_headline || "Your Tickets" },
    view_url: `${base}/tickets/order?o=${encodeURIComponent(order.public_id)}`,
    support_email: cfg.support_email, logo_url: `${base}/assets/gravcap-logo.png`,
    good_to_know: String(cfg.email_good_to_know || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 8),
    sample: !!(ev.is_sample || order.is_sample), test
  };
}
/** Render the order's ticket email and send it (live) or save it as a preview. Returns the event_emails row summary. */
export async function deliverTicketEmail(env, orderId, { kind = "tickets", by = null } = {}) {
  const db = env.DB;
  const order = await db.prepare("SELECT * FROM event_orders WHERE id = ?").bind(orderId).first();
  if (!order) throw new HttpError(404, "Order not found.");
  if (order.status !== "paid") throw new HttpError(409, "Only paid orders have tickets to email.");
  const ev = await db.prepare("SELECT * FROM events WHERE id = ?").bind(order.event_id).first();
  const cfg = await eventsConfig(db);
  const rows = (await db.prepare("SELECT t.code, t.seq, tt.name AS type FROM event_tickets t JOIN event_ticket_types tt ON tt.id = t.ticket_type_id WHERE t.order_id = ? AND t.status = 'valid' ORDER BY t.seq").bind(order.id).all()).results;
  const items = (await db.prepare("SELECT name, qty, unit_cents FROM event_order_items WHERE order_id = ?").bind(order.id).all()).results;
  const tickets = rows.map((t) => ({ raw: t.code, code: formatCode(t.code), seq: t.seq, of: order.qty, type: t.type }));
  const msg = renderTicketEmail(await emailModel(env, { ev, order: { ...order, ref: `EV-${order.id}` }, tickets, items, cfg }));
  return recordEmail(env, cfg, { order, ev, kind, to: order.buyer_email, toName: order.buyer_name, msg, by });
}
async function recordEmail(env, cfg, { order = null, ev, kind, to, toName, msg, by }) {
  const db = env.DB;
  const ready = emailReadiness(env, cfg);
  let status = "preview", providerId = null, error = null;
  if (ready.live && !(order?.is_sample || ev?.is_sample)) {
    try { providerId = (await sendViaBrevo(env, cfg, { to, toName, ...msg })).id; status = "sent"; }
    catch (e) { status = "failed"; error = String(e && e.message || e).slice(0, 300); }
  } else if (env.EVENT_TICKETS === "1" && cfg.email_provider === "brevo") status = "not_configured";
  const r = await db.prepare(
    "INSERT INTO event_emails (order_id, event_id, kind, to_email, subject, html, text_body, status, provider, provider_id, error, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(order?.id ?? null, ev?.id ?? null, kind, to, msg.subject, msg.html, msg.text, status, status === "sent" || status === "failed" ? "brevo" : null, providerId, error, by).run();
  if (order) await db.prepare("UPDATE event_orders SET email_status = ?, email_sent_at = CASE WHEN ? = 'sent' THEN ? ELSE email_sent_at END WHERE id = ?").bind(status, status, nowIso(), order.id).run();
  return { email_id: r.meta.last_row_id, status, error, to, subject: msg.subject, preview_url: `/api/events/admin/emails/${r.meta.last_row_id}` };
}
/** Owner's test: the chosen event's email with made-up tickets, to the address they typed. */
async function testEmail(env, user, { eventId, to }) {
  const db = env.DB;
  const cfg = await eventsConfig(db);
  const addr = String(to || user?.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(addr)) throw new HttpError(400, "Enter the email address to send the test to.");
  let ev = eventId ? await db.prepare("SELECT * FROM events WHERE id = ?").bind(+eventId).first() : null;
  if (!ev) ev = await db.prepare("SELECT * FROM events WHERE is_free = 0 AND status != 'canceled' ORDER BY starts_at >= ? DESC, starts_at LIMIT 1").bind(nowIso()).first();
  if (!ev) throw new HttpError(409, "Set up a ticketed event first; the test uses its details.");
  if (ev.is_free) throw new HttpError(409, "Free events don't send emails (no tickets). Pick a ticketed event.");
  const types = (await typesFor(db, ev.id)).filter((t) => t.active);
  const t1 = types[0]?.name || "General admission";
  const tickets = [{ raw: "TESTTICKT1", code: "TESTT-ICKT1", seq: 1, of: 2, type: t1 }, { raw: "TESTTICKT2", code: "TESTT-ICKT2", seq: 2, of: 2, type: t1 }];
  const fake = { buyer_name: user?.name || "Test Guest", ref: "EV-TEST", total_cents: (types[0]?.price_cents || 0) * 2, public_id: "test", is_sample: 0 };
  const msg = renderTicketEmail(await emailModel(env, { ev, order: fake, tickets, items: [{ name: t1, qty: 2, unit_cents: types[0]?.price_cents || 0 }], cfg, test: true }));
  return recordEmail(env, cfg, { ev: { ...ev, is_sample: 0 }, kind: "test", to: addr, toName: user?.name, msg, by: user?.name });
}

/** Ask Square about a pending order and issue tickets if it's paid. Throttled so a refreshing confirmation page can't hammer Square. */
export async function confirmOrder(env, row, { force = false } = {}) {
  if (!row || !row.square_order_id || row.is_sample) return row;
  if (!["pending", "expired", "abandoned"].includes(row.status)) return row;
  if (!force && row.last_checked_at && Date.now() - Date.parse(row.last_checked_at) < 3000) return row;
  const db = env.DB;
  await db.prepare("UPDATE event_orders SET last_checked_at = ? WHERE id = ?").bind(nowIso(), row.id).run();
  const call = await eventsSquareCall(env);
  if (!call) return row;
  const st = await squarePaidStatus(call, row.square_order_id);
  if (st.paid) await issueTickets(env, row, st);
  return db.prepare("SELECT * FROM event_orders WHERE id = ?").bind(row.id).first();
}

async function expireOrder(env, row, status = "expired") {
  const r = await env.DB.prepare("UPDATE event_orders SET status = ? WHERE id = ? AND status = 'pending'").bind(status, row.id).run();
  if (r.meta.changes && row.square_payment_link_id) {
    const call = await eventsSquareCall(env).catch(() => null);
    if (call) await deletePaymentLink(call, row.square_payment_link_id); // so a stale Square page can't take money for released seats
  }
}

/** Cron (every minute): holds that ran out are checked with Square one last time, then released. */
export async function sweepEventOrders(env) {
  if (eventsMode(env) === "off") return { checked: 0 };
  const rows = (await env.DB.prepare("SELECT * FROM event_orders WHERE status = 'pending' AND hold_expires_at < ? ORDER BY id LIMIT 25").bind(nowIso()).all()).results;
  for (const r of rows) {
    try {
      const fresh = await confirmOrder(env, r, { force: true });
      if (fresh.status === "pending") await expireOrder(env, fresh);
    } catch (e) { console.error("event sweep failed", r.id, e && e.message); }
  }
  return { checked: rows.length };
}

// ---------------- refunds ----------------
async function markRefunded(db, row, { refundId, cents, reason, by }) {
  const r = await db.prepare("UPDATE event_orders SET status = 'refunded', refund_id = ?, refund_cents = ?, refund_reason = ?, refunded_at = ?, refunded_by_name = ? WHERE id = ? AND status = 'paid'")
    .bind(refundId, cents, reason || null, nowIso(), by, row.id).run();
  if (r.meta.changes) await db.prepare("UPDATE event_tickets SET status = 'void', void_reason = 'refunded' WHERE order_id = ?").bind(row.id).run();
  return !!r.meta.changes;
}
export async function refundOrder(env, user, orderId, { reason } = {}) {
  const db = env.DB;
  const row = await db.prepare("SELECT * FROM event_orders WHERE id = ?").bind(orderId).first();
  if (!row) throw new HttpError(404, "Order not found.");
  if (row.status === "refunded") return { ok: true, already: true };
  if (row.status !== "paid") throw new HttpError(409, "Only paid orders can be refunded.");
  let refundId = null;
  if (row.total_cents > 0 && !row.is_sample) {
    const call = await eventsSquareCall(env);
    if (!call) throw new HttpError(409, "Square isn't connected, so the refund can't be made from here.");
    if (!row.square_payment_id) throw new HttpError(409, "This order has no Square payment on file. Refund it in the Square Dashboard.");
    try { refundId = (await refundPayment(call, { paymentId: row.square_payment_id, amountCents: row.total_cents, key: `evr-${row.public_id}`, reason })).id; }
    catch (e) { throw e instanceof HttpError ? e : friendlyEventSquareError(e, "refund"); }
  } else if (row.is_sample) refundId = `SAMPLE-REFUND-${row.id}`;
  await markRefunded(db, row, { refundId, cents: row.total_cents, reason, by: user.name });
  await writeAudit(db, { actor: user, action: "event_refund", detail: `Order EV-${row.id} (${row.buyer_name}) $${(row.total_cents / 100).toFixed(2)}${reason ? `: ${String(reason).slice(0, 100)}` : ""}` });
  return { ok: true, refund_id: refundId };
}

// ---------------- Square webhook (called from kitchen.js handleWebhook before the kitchen looks at it) ----------------
/** Returns a response object when the event belongs to an event-ticket order, otherwise null so the kitchen handles it. */
export async function handleEventWebhook(env, evt) {
  const type = String(evt?.type || "");
  const obj = evt?.data?.object || {};
  const db = env.DB;
  if (type.startsWith("refund.")) {
    const rf = obj.refund || {};
    if (!rf.payment_id) return null;
    const row = await db.prepare("SELECT * FROM event_orders WHERE square_payment_id = ?").bind(rf.payment_id).first();
    if (!row) return null;
    if (!["FAILED", "REJECTED"].includes(rf.status) && (rf.amount_money?.amount || 0) >= row.total_cents) {
      await markRefunded(db, row, { refundId: rf.id, cents: rf.amount_money?.amount || 0, reason: rf.reason || "Refunded in Square", by: "Square Dashboard" });
    }
    return { ok: true, event_order: row.id };
  }
  let orderId = null;
  if (type.startsWith("payment.")) orderId = obj.payment?.order_id;
  else if (type.startsWith("order.")) orderId = evt.data?.id || obj.order_created?.order_id || obj.order_updated?.order_id || obj.order_fulfillment_updated?.order_id;
  if (!orderId) return null;
  const row = await db.prepare("SELECT * FROM event_orders WHERE square_order_id = ?").bind(orderId).first();
  if (!row) return null;
  await confirmOrder(env, row, { force: true });
  return { ok: true, event_order: row.id };
}

// ---------------- public order view ----------------
const svgDataUrl = (svg) => `data:image/svg+xml;base64,${btoa(svg)}`;
function maskEmail(e) { const [u, d] = String(e).split("@"); return `${u.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, u.length - 2)))}@${d}`; }
async function publicOrderView(env, row) {
  const db = env.DB;
  const ev = await db.prepare("SELECT * FROM events WHERE id = ?").bind(row.event_id).first();
  const items = (await db.prepare("SELECT name, qty, unit_cents FROM event_order_items WHERE order_id = ?").bind(row.id).all()).results;
  const tickets = row.status === "paid" || row.status === "refunded"
    ? (await db.prepare("SELECT t.code, t.seq, t.status, t.checked_in_at, tt.name AS type FROM event_tickets t JOIN event_ticket_types tt ON tt.id = t.ticket_type_id WHERE t.order_id = ? ORDER BY t.seq").bind(row.id).all()).results
      .map((t) => ({ code: formatCode(t.code), seq: t.seq, of: row.qty, type: t.type, status: t.status, checked_in: !!t.checked_in_at, qr: t.status === "valid" ? svgDataUrl(qrSvg(QR_PREFIX + t.code)) : null }))
    : [];
  return {
    order: row.public_id, ref: `EV-${row.id}`, status: row.status, sample: !!row.is_sample,
    buyer_name: row.buyer_name, buyer_email: maskEmail(row.buyer_email),
    items, subtotal_cents: row.subtotal_cents, fee_cents: row.fee_cents, tax_cents: row.tax_cents, total_cents: row.total_cents,
    hold_expires_at: row.status === "pending" ? row.hold_expires_at : null,
    checkout_url: row.status === "pending" ? row.checkout_url || (row.is_sample ? `/tickets/sample-pay?o=${encodeURIComponent(row.public_id)}` : null) : null,
    paid_at: row.paid_at, refunded_at: row.refunded_at,
    event: { slug: ev.slug, title: ev.title, starts_local: ev.starts_local, doors_local: ev.doors_local, ends_local: ev.ends_local, image_url: imageUrl(ev), canceled: ev.status === "canceled", cancel_reason: ev.cancel_reason, venue: venueOf(await eventsConfig(db)) },
    email_status: row.email_status || null,
    tickets
  };
}
async function orderByPublicId(env, request, pid) {
  await rateHit(env, `ol:${clientIp(request)}`, 300, 10);
  const row = await env.DB.prepare("SELECT * FROM event_orders WHERE public_id = ?").bind(String(pid || "").slice(0, 40)).first();
  if (!row) throw new HttpError(404, "We couldn't find that order. Check the link in your confirmation.");
  return row;
}

// ---------------- door check-in ----------------
function doorCookie(token, maxAge = 14 * 3600) { return `${DOOR_COOKIE}=${token}; Path=/api/events/checkin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`; }
/** Who is checking people in: a staff login (any event) or a door-PIN phone (one event). */
async function doorActor(env, request, user) {
  if (user && !user.device && !user.needs_enroll) return { name: user.name, eventId: null, staff: true, owner: user.role === "admin" };
  const tok = parseCookies(request)[DOOR_COOKIE];
  if (tok) {
    const p = await env.DB.prepare("SELECT * FROM event_door_passes WHERE token_hash = ? AND expires_at > ?").bind(await sha256(tok), nowIso()).first();
    if (p) return { name: p.label || "Door (PIN)", eventId: p.event_id, staff: false, owner: false };
  }
  throw new HttpError(401, "Sign in with your staff login, or enter the event's door PIN.");
}
function actorCan(actor, eventId) { if (actor.eventId && actor.eventId !== eventId) throw new HttpError(403, "This door phone is set up for a different event."); }

async function checkinCounts(db, eventId) {
  const r = await db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN checked_in_at IS NOT NULL THEN 1 ELSE 0 END) AS inn FROM event_tickets WHERE event_id = ? AND status = 'valid'").bind(eventId).first();
  return { total: r.total || 0, checked_in: r.inn || 0 };
}
export async function scanTicket(env, actor, eventId, rawCode) {
  const db = env.DB;
  const ev = await db.prepare("SELECT id, title, starts_local, status FROM events WHERE id = ?").bind(eventId).first();
  if (!ev) throw new HttpError(404, "Event not found.");
  actorCan(actor, eventId);
  const code = normalizeCode(rawCode);
  const log = (result, ticketId = null) => db.prepare("INSERT INTO event_checkins (event_id, ticket_id, code, result, by_name) VALUES (?, ?, ?, ?, ?)").bind(eventId, ticketId, code || String(rawCode || "").slice(0, 40), result, actor.name).run();
  if (!code) { await log("not_found"); return { result: "not_found", message: "That isn't a GravCap ticket code.", counts: await checkinCounts(db, eventId) }; }
  const t = await db.prepare(
    `SELECT t.*, tt.name AS type, o.buyer_name, o.qty AS of, o.status AS order_status, e.title AS event_title, e.starts_local AS event_starts
       FROM event_tickets t JOIN event_ticket_types tt ON tt.id = t.ticket_type_id JOIN event_orders o ON o.id = t.order_id JOIN events e ON e.id = t.event_id WHERE t.code = ?`
  ).bind(code).first();
  if (!t) { await log("not_found"); return { result: "not_found", message: "No ticket with that code.", counts: await checkinCounts(db, eventId) }; }
  const ticket = { id: t.id, code: formatCode(t.code), type: t.type, buyer_name: t.buyer_name, seq: t.seq, of: t.of, checked_in_at: t.checked_in_at, checked_in_by: t.checked_in_by };
  if (t.event_id !== eventId) { await log("wrong_event", t.id); return { result: "wrong_event", message: `This ticket is for ${t.event_title} on ${niceLocal(t.event_starts)}.`, ticket, counts: await checkinCounts(db, eventId) }; }
  if (t.status === "void" || t.order_status !== "paid") { await log("refunded", t.id); return { result: "refunded", message: "This ticket was refunded and isn't valid.", ticket, counts: await checkinCounts(db, eventId) }; }
  if (t.checked_in_at) { await log("already", t.id); return { result: "already", message: "Already checked in.", ticket, counts: await checkinCounts(db, eventId) }; }
  const at = nowIso();
  const r = await db.prepare("UPDATE event_tickets SET checked_in_at = ?, checked_in_by = ? WHERE id = ? AND checked_in_at IS NULL AND status = 'valid'").bind(at, actor.name, t.id).run();
  if (!r.meta.changes) { await log("already", t.id); const again = await db.prepare("SELECT checked_in_at, checked_in_by FROM event_tickets WHERE id = ?").bind(t.id).first(); return { result: "already", message: "Already checked in.", ticket: { ...ticket, ...again }, counts: await checkinCounts(db, eventId) }; }
  await log("ok", t.id);
  return { result: "ok", message: "Welcome in!", ticket: { ...ticket, checked_in_at: at, checked_in_by: actor.name }, counts: await checkinCounts(db, eventId) };
}
async function undoCheckin(env, actor, eventId, ticketId) {
  const db = env.DB;
  actorCan(actor, eventId);
  const r = await db.prepare("UPDATE event_tickets SET checked_in_at = NULL, checked_in_by = NULL WHERE id = ? AND event_id = ? AND checked_in_at IS NOT NULL").bind(ticketId, eventId).run();
  if (r.meta.changes) await db.prepare("INSERT INTO event_checkins (event_id, ticket_id, result, by_name) VALUES (?, ?, 'undone', ?)").bind(eventId, ticketId, actor.name).run();
  return { ok: true, counts: await checkinCounts(db, eventId) };
}
async function searchAttendees(env, actor, eventId, q) {
  actorCan(actor, eventId);
  const s = String(q || "").trim().slice(0, 60);
  if (s.length < 2) return { orders: [] };
  const like = `%${s.replace(/[%_]/g, "")}%`;
  const codeLike = `${(normalizeCode(s.padEnd(10, "0")) ? s.toUpperCase().replace(/[^0-9A-Z]/g, "") : "~~")}%`;
  const orders = (await env.DB.prepare(
    `SELECT DISTINCT o.id, o.buyer_name, o.buyer_email, o.status, o.qty FROM event_orders o LEFT JOIN event_tickets t ON t.order_id = o.id
      WHERE o.event_id = ? AND o.status IN ('paid','refunded') AND (o.buyer_name LIKE ? OR o.buyer_email LIKE ? OR t.code LIKE ?) ORDER BY o.buyer_name LIMIT 25`
  ).bind(eventId, like, like, codeLike).all()).results;
  for (const o of orders) {
    o.buyer_email = maskEmail(o.buyer_email);
    o.tickets = (await env.DB.prepare("SELECT t.id, t.code, t.seq, t.status, t.checked_in_at, t.checked_in_by, tt.name AS type FROM event_tickets t JOIN event_ticket_types tt ON tt.id = t.ticket_type_id WHERE t.order_id = ? ORDER BY t.seq").bind(o.id).all()).results
      .map((t) => ({ ...t, code: formatCode(t.code) }));
  }
  return { orders };
}

// ---------------- owner reports ----------------
async function eventReport(env, id) {
  const db = env.DB;
  const ev = await db.prepare("SELECT * FROM events WHERE id = ?").bind(id).first();
  if (!ev) throw new HttpError(404, "Event not found.");
  const types = await typesFor(db, id);
  const sold = await soldByType(db, id);
  const refundedByType = new Map((await db.prepare(
    "SELECT i.ticket_type_id AS t, SUM(i.qty) AS n FROM event_order_items i JOIN event_orders o ON o.id = i.order_id WHERE o.event_id = ? AND o.status = 'refunded' GROUP BY 1"
  ).bind(id).all()).results.map((r) => [r.t, r.n]));
  const inByType = new Map((await db.prepare("SELECT ticket_type_id AS t, COUNT(*) AS n FROM event_tickets WHERE event_id = ? AND status = 'valid' AND checked_in_at IS NOT NULL GROUP BY 1").bind(id).all()).results.map((r) => [r.t, r.n]));
  const money = await db.prepare(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(qty),0) AS tickets, COALESCE(SUM(subtotal_cents),0) AS subtotal, COALESCE(SUM(fee_cents),0) AS fees,
            COALESCE(SUM(tax_cents),0) AS tax, COALESCE(SUM(total_cents),0) AS total FROM event_orders WHERE event_id = ? AND status = 'paid'`
  ).bind(id).first();
  const refunds = await db.prepare("SELECT COUNT(*) AS orders, COALESCE(SUM(refund_cents),0) AS cents FROM event_orders WHERE event_id = ? AND status = 'refunded'").bind(id).first();
  const pending = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(qty),0) AS q FROM event_orders WHERE event_id = ? AND status = 'pending' AND hold_expires_at > ?").bind(id, nowIso()).first();
  const counts = await checkinCounts(db, id);
  const orders = (await db.prepare(
    "SELECT id, public_id, status, buyer_name, buyer_email, buyer_phone, qty, total_cents, fee_cents, tax_cents, paid_at, refunded_at, refund_reason, refunded_by_name, oversold, loyalty_note, square_customer_id, email_status, email_sent_at, created_at FROM event_orders WHERE event_id = ? AND status IN ('paid','refunded') ORDER BY id DESC LIMIT 500"
  ).bind(id).all()).results;
  const scans = (await db.prepare("SELECT result, COUNT(*) AS n FROM event_checkins WHERE event_id = ? GROUP BY result").bind(id).all()).results;
  return {
    event: { id: ev.id, title: ev.title, starts_local: ev.starts_local, status: ev.status, capacity: ev.capacity, sample: !!ev.is_sample, slug: ev.slug, is_free: !!ev.is_free },
    by_type: types.map((t) => ({ id: t.id, name: t.name, price_cents: t.price_cents, qty: t.qty, active: !!t.active, sold: sold.get(t.id)?.n || 0, gross_cents: sold.get(t.id)?.gross || 0, refunded: refundedByType.get(t.id) || 0, checked_in: inByType.get(t.id) || 0 })),
    totals: { orders: money.orders, tickets: money.tickets, ticket_sales_cents: money.subtotal, fees_cents: money.fees, tax_cents: money.tax, collected_cents: money.total, refunded_orders: refunds.orders, refunded_cents: refunds.cents, pending_orders: pending.n, pending_tickets: pending.q },
    checkins: { ...counts, scans: Object.fromEntries(scans.map((s) => [s.result, s.n])) },
    orders: orders.map((o) => ({ ...o, ref: `EV-${o.id}`, oversold: !!o.oversold }))
  };
}
const csvCell = (v) => { const s = String(v ?? ""); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : "") + s.replace(/"/g, '""')}"` : s; };
async function attendeesCsv(env, id) {
  const db = env.DB;
  const ev = await db.prepare("SELECT title, starts_local, slug FROM events WHERE id = ?").bind(id).first();
  if (!ev) throw new HttpError(404, "Event not found.");
  const rows = (await db.prepare(
    `SELECT t.code, tt.name AS type, t.seq, o.qty, o.buyer_name, o.buyer_email, o.buyer_phone, 'EV-' || o.id AS ref, t.status, t.void_reason, t.checked_in_at, t.checked_in_by, o.paid_at
       FROM event_tickets t JOIN event_ticket_types tt ON tt.id = t.ticket_type_id JOIN event_orders o ON o.id = t.order_id WHERE t.event_id = ? ORDER BY o.buyer_name, o.id, t.seq`
  ).bind(id).all()).results;
  const head = ["Ticket code", "Ticket type", "Ticket #", "Buyer", "Email", "Phone", "Order", "Status", "Checked in at", "Checked in by", "Paid at"];
  const lines = [head.join(",")].concat(rows.map((r) => [formatCode(r.code), r.type, `${r.seq} of ${r.qty}`, r.buyer_name, r.buyer_email, r.buyer_phone || "", r.ref,
    r.status === "void" ? `void (${r.void_reason || ""})` : "valid", r.checked_in_at || "", r.checked_in_by || "", r.paid_at || ""].map(csvCell).join(",")));
  return new Response("\ufeff" + lines.join("\r\n") + "\r\n", { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store", "content-disposition": `attachment; filename="attendees-${ev.slug}.csv"` } });
}

// ---------------- images ----------------
async function saveImage(env, b) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.data_url || ""));
  if (!m) throw new HttpError(400, "Upload a JPEG, PNG or WebP picture.");
  const bytes = Math.floor(m[2].length * 3 / 4);
  if (bytes > 1_500_000) throw new HttpError(413, "That picture is too big (1.5 MB at most after resizing).");
  const r = await env.DB.prepare("INSERT INTO event_images (event_id, mime, data_b64, bytes) VALUES (?, ?, ?, ?)").bind(b.event_id ? +b.event_id : null, m[1], m[2], bytes).run();
  return { image_id: r.meta.last_row_id, image_url: `/api/public/event-images/${r.meta.last_row_id}` };
}
async function serveImage(env, id, user) {
  const img = await env.DB.prepare("SELECT * FROM event_images WHERE id = ?").bind(+id).first();
  if (!img) throw new HttpError(404, "Not found.");
  const visible = user?.role === "admin"
    || await env.DB.prepare(`SELECT 1 x FROM events WHERE (image_id = ? OR email_header_image_id = ?) AND status != 'draft'${eventsMode(env) === "off" ? " AND is_free = 1" : ""}`).bind(img.id, img.id).first()
    || (await eventsConfig(env.DB)).email_default_header_image_id === img.id;
  if (!visible) throw new HttpError(404, "Not found.");
  const bin = Uint8Array.from(atob(img.data_b64), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { "content-type": img.mime, "cache-control": visible === true ? "private, max-age=300" : "public, max-age=86400, immutable", "x-gc-corp": "cross-origin" } });
}

// ---------------- routes ----------------
export function registerEventRoutes(route) {
  // ---- public (no login) ----
  route("GET", "/api/public/events", null, async ({ env }) => {
    const mode = eventsMode(env);
    // Sales off: free nights (no tickets) still show with their calendar buttons; paid events stay hidden entirely.
    if (mode !== "off") await ensureSampleEvents(env);
    await ensureAllHorizons(env);
    const since = new Date(Date.now() - 6 * 3600000).toISOString();
    const rows = (await env.DB.prepare(
      `SELECT * FROM events WHERE status IN ('published','canceled') AND series_edit != 'skipped' AND COALESCE(ends_at, starts_at) > ? ${mode === "sample" ? "" : "AND is_sample = 0"} ${mode === "off" ? "AND is_free = 1" : ""} ORDER BY starts_at LIMIT 60`
    ).bind(since).all()).results;
    const events = [];
    const cfg = await eventsConfig(env.DB);
    cfg._gateCache = { series: new Map(), nights: new Map() };
    for (const ev of rows) events.push(await publicEventView(env, ev, { cfg }));
    return json({ enabled: true, sales: mode !== "off", sample: mode === "sample", venue: venueOf(await eventsConfig(env.DB)), events: events.filter((e) => e.state !== "past") });
  });
  route("GET", "/api/public/events/:slug", null, async ({ env, params }) => {
    if (eventsMode(env) !== "off") await ensureSampleEvents(env);
    const ev = await eventBySlug(env, params.slug);
    return json({ event: await publicEventView(env, ev, { full: true }), config: publicConfig(await eventsConfig(env.DB)), sample: eventsMode(env) === "sample" });
  });
  route("POST", "/api/public/events/:slug/checkout", null, async ({ env, request, params }) => json(await createCheckout(env, request, params.slug, await readJson(request, 20_000)), 201));
  // Free events: a calendar file for Outlook (desktop) and Apple Calendar.
  route("GET", "/api/public/events/:slug/calendar.ics", null, async ({ env, params }) => {
    const ev = await eventBySlug(env, params.slug);
    if (ev.status === "canceled") throw new HttpError(410, "This event was canceled.");
    const rec = await recurrenceFor(env, ev);
    const ics = calendarLinks(env, ev, venueOf(await eventsConfig(env.DB)), rec)._ics();
    const name = `${ev.slug}.ics`.replace(/[^a-z0-9.-]/gi, "-");
    return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "public, max-age=300" } });
  });
  // QR picture for the ticket email (email apps don't show SVG). The link is signed so it only draws real ticket codes.
  route("GET", "/api/public/qr/:file", null, async ({ env, params, url }) => {
    const m = /^([0-9A-Z]{10})\.png$/.exec(params.file || "");
    if (!m || url.searchParams.get("k") !== await qrSig(env, m[1])) throw new HttpError(404, "Not found.");
    return new Response(await qrPng(QR_PREFIX + m[1]), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable", "x-gc-corp": "cross-origin" } });
  });
  route("GET", "/api/public/event-images/:id", null, async ({ env, params, user }) => serveImage(env, params.id, user));
  route("GET", "/api/public/orders/:pid", null, async ({ env, request, params }) => {
    let row = await orderByPublicId(env, request, params.pid);
    if (row.status === "pending" || (row.status === "expired" && row.square_order_id)) {
      try { row = await confirmOrder(env, row); } catch (e) { console.error("event order check failed", e && e.message); }
      if (row.status === "pending" && row.hold_expires_at < nowIso()) {
        await expireOrder(env, row);
        row = await env.DB.prepare("SELECT * FROM event_orders WHERE id = ?").bind(row.id).first();
      }
    }
    return json(await publicOrderView(env, row));
  });
  route("POST", "/api/public/orders/:pid/cancel", null, async ({ env, request, params }) => {
    let row = await orderByPublicId(env, request, params.pid);
    if (row.status === "pending") {
      try { row = await confirmOrder(env, row, { force: true }); } catch { /* treat as unpaid */ }
      if (row.status === "pending") await expireOrder(env, row, "abandoned");
    }
    row = await env.DB.prepare("SELECT * FROM event_orders WHERE id = ?").bind(row.id).first();
    return json(await publicOrderView(env, row));
  });
  // Sample mode only: the stand-in for Square's checkout page.
  route("POST", "/api/public/orders/:pid/sample-pay", null, async ({ env, request, params }) => {
    if (eventsMode(env) !== "sample") throw new HttpError(404, "Not found.");
    const row = await orderByPublicId(env, request, params.pid);
    if (!row.is_sample) throw new HttpError(404, "Not found.");
    const b = await readJson(request, 2000);
    if (row.status !== "pending") return json(await publicOrderView(env, row));
    if (row.hold_expires_at < nowIso()) { await expireOrder(env, row); throw new HttpError(409, "This sample checkout timed out. Go back and choose tickets again."); }
    if (b.action === "cancel") await expireOrder(env, row, "abandoned");
    else await issueTickets(env, row, { payment_id: `SAMPLE-PAY-${row.id}` });
    return json(await publicOrderView(env, await env.DB.prepare("SELECT * FROM event_orders WHERE id = ?").bind(row.id).first()));
  });

  // ---- door check-in (staff login or door PIN) ----
  route("GET", "/api/events/checkin/events", null, async ({ env, request, user }) => {
    const actor = await doorActor(env, request, user).catch(() => null);
    if (!actor) return json({ signed_in: false, mode: eventsMode(env) });
    await ensureSampleEvents(env);
    const from = new Date(Date.now() - 18 * 3600000).toISOString(), to = new Date(Date.now() + 8 * 86400000).toISOString();
    const rows = actor.eventId
      ? (await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(actor.eventId).all()).results
      : (await env.DB.prepare(`SELECT * FROM events WHERE status IN ('published','canceled') AND is_free = 0 AND starts_at BETWEEN ? AND ? ${eventsMode(env) === "sample" ? "" : "AND is_sample = 0"} ORDER BY starts_at`).bind(from, to).all()).results;
    const events = [];
    for (const e of rows) events.push({ id: e.id, title: e.title, starts_local: e.starts_local, doors_local: e.doors_local, status: e.status, sample: !!e.is_sample, ...(await checkinCounts(env.DB, e.id)) });
    return json({ signed_in: true, who: actor.name, door_pass: !actor.staff, events });
  });
  route("POST", "/api/events/checkin/door", null, async ({ env, request }) => {
    const ip = clientIp(request);
    await assertNotLocked(env.DB, { ip, kind: "door" });
    const b = await readJson(request, 2000);
    const ev = await env.DB.prepare("SELECT id, door_pin_hash, title FROM events WHERE id = ? AND status IN ('published','canceled')").bind(Number(b.event_id) || 0).first();
    const ok = ev && ev.door_pin_hash && /^\d{4,8}$/.test(String(b.pin || "")) && await verifyPassword(String(b.pin), ev.door_pin_hash);
    if (!ok) { await recordFailure(env.DB, { ip, kind: "door" }); throw new HttpError(401, "That PIN didn't work for this event."); }
    const token = randomToken(24);
    const label = `Door: ${String(b.label || "").trim().slice(0, 30) || "PIN"}`;
    await env.DB.prepare("INSERT INTO event_door_passes (token_hash, event_id, label, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256(token), ev.id, label, new Date(Date.now() + 14 * 3600000).toISOString()).run();
    return json({ ok: true, event_id: ev.id }, 200, { "set-cookie": doorCookie(token) });
  });
  route("GET", "/api/events/checkin/door-events", null, async ({ env }) => {
    // For the PIN screen: which events today have a door PIN (titles only, nothing private).
    const from = new Date(Date.now() - 18 * 3600000).toISOString(), to = new Date(Date.now() + 2 * 86400000).toISOString();
    const rows = (await env.DB.prepare(`SELECT id, title, starts_local FROM events WHERE status = 'published' AND door_pin_hash IS NOT NULL AND starts_at BETWEEN ? AND ? ${eventsMode(env) === "sample" ? "" : "AND is_sample = 0"} ORDER BY starts_at`).bind(from, to).all()).results;
    return json({ events: rows });
  });
  route("POST", "/api/events/checkin/door/end", null, async ({ env, request }) => {
    const tok = parseCookies(request)[DOOR_COOKIE];
    if (tok) await env.DB.prepare("DELETE FROM event_door_passes WHERE token_hash = ?").bind(await sha256(tok)).run();
    return json({ ok: true }, 200, { "set-cookie": doorCookie("", 0) });
  });
  route("GET", "/api/events/checkin/:id/summary", null, async ({ env, request, user, params }) => {
    const actor = await doorActor(env, request, user);
    actorCan(actor, +params.id);
    const ev = await env.DB.prepare("SELECT id, title, starts_local, doors_local, status, is_sample FROM events WHERE id = ?").bind(+params.id).first();
    if (!ev) throw new HttpError(404, "Event not found.");
    const recent = (await env.DB.prepare(
      `SELECT c.result, c.at, c.by_name, c.code, o.buyer_name, tt.name AS type FROM event_checkins c LEFT JOIN event_tickets t ON t.id = c.ticket_id
         LEFT JOIN event_orders o ON o.id = t.order_id LEFT JOIN event_ticket_types tt ON tt.id = t.ticket_type_id WHERE c.event_id = ? ORDER BY c.id DESC LIMIT 8`
    ).bind(ev.id).all()).results;
    return json({ event: { ...ev, sample: !!ev.is_sample }, counts: await checkinCounts(env.DB, ev.id), recent, who: actor.name });
  });
  route("POST", "/api/events/checkin/:id/scan", null, async ({ env, request, user, params }) => {
    const actor = await doorActor(env, request, user);
    await rateHit(env, `scan:${clientIp(request)}`, 600, 10);
    const b = await readJson(request, 2000);
    return json(await scanTicket(env, actor, +params.id, b.code));
  });
  route("POST", "/api/events/checkin/:id/undo", null, async ({ env, request, user, params }) => {
    const actor = await doorActor(env, request, user);
    const b = await readJson(request, 2000);
    return json(await undoCheckin(env, actor, +params.id, Number(b.ticket_id) || 0));
  });
  route("GET", "/api/events/checkin/:id/search", null, async ({ env, request, user, params, url }) => {
    const actor = await doorActor(env, request, user);
    return json(await searchAttendees(env, actor, +params.id, url.searchParams.get("q")));
  });

  // ---- owner (admin role): scheduling, settings, reports, refunds ----
  route("GET", "/api/events/admin/settings", "admin", async ({ env }) => {
    const mode = eventsMode(env);
    const cfg = await eventsConfig(env.DB);
    let taxes = [], taxes_error = null, square = false;
    if (mode === "sample") taxes = SAMPLE_TAXES;
    else {
      const call = await eventsSquareCall(env);
      square = !!call;
      if (call) { try { taxes = await listSquareTaxes(call); } catch (e) { taxes_error = "Square didn't return its tax list."; } }
    }
    const base = (env.APP_BASE_URL || "").replace(/\/$/, "");
    return json({ mode, config: cfg, square_connected: square, square_taxes: taxes, taxes_error, public_url: `${base}/tickets/`, checkin_url: `${base}/checkin.html`, webhook_url: `${base}/api/square/webhook`, webhook_key_set: !!env.SQUARE_WEBHOOK_SIGNATURE_KEY,
      email: { ...emailReadiness(env, cfg), brevo_key_set: !!env.BREVO_API_KEY }, default_header_url: cfg.email_default_header_image_id ? `/api/public/event-images/${cfg.email_default_header_image_id}` : null });
  });
  route("PUT", "/api/events/admin/settings", "admin", async ({ env, request, user }) => {
    const b = await readJson(request, 20_000);
    const cur = await eventsConfig(env.DB);
    const str = (v, max, dflt) => (v === undefined ? dflt : String(v ?? "").trim().slice(0, max));
    const emailOrNull = (v, name, dflt) => {
      if (v === undefined) return dflt;
      const e = String(v || "").trim().toLowerCase();
      if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) throw new HttpError(400, `${name} doesn't look like an email address.`);
      return e || null;
    };
    const num = (v, name, min, max, dflt) => { if (v === undefined) return dflt; const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}.`); return n; };
    const taxes = Array.isArray(b.taxes) ? b.taxes.slice(0, 5).map((t) => ({ id: String(t.id || "").slice(0, 64), name: String(t.name || "Tax").slice(0, 60), percentage: String(parseFloat(t.percentage) || 0) })).filter((t) => t.id) : cur.taxes;
    const next = {
      fee_per_ticket_cents: Math.round(num(b.fee_per_ticket_cents, "Fee per ticket", 0, 5000, cur.fee_per_ticket_cents)),
      fee_pct: Math.round(num(b.fee_pct, "Fee percent", 0, 20, cur.fee_pct) * 100) / 100,
      fee_name: b.fee_name !== undefined ? (String(b.fee_name).trim().slice(0, 40) || "Service fee") : cur.fee_name,
      fee_taxable: b.fee_taxable !== undefined ? !!b.fee_taxable : cur.fee_taxable,
      taxes,
      hold_minutes: Math.round(num(b.hold_minutes, "Checkout hold", 5, 30, cur.hold_minutes)),
      location_id: b.location_id !== undefined ? (String(b.location_id || "").trim().slice(0, 64) || null) : cur.location_id,
      rewards_checkbox: b.rewards_checkbox !== undefined ? !!b.rewards_checkbox : cur.rewards_checkbox,
      support_email: b.support_email !== undefined ? (String(b.support_email || "").trim().slice(0, 120) || null) : cur.support_email,
      venue_name: str(b.venue_name, 80, cur.venue_name) || VENUE.name,
      venue_address: str(b.venue_address, 160, cur.venue_address) || VENUE.address,
      venue_floor: str(b.venue_floor, 160, cur.venue_floor) || "",
      venue_phone: str(b.venue_phone, 30, cur.venue_phone) || "",
      email_provider: b.email_provider !== undefined ? (b.email_provider === "brevo" ? "brevo" : "preview") : cur.email_provider,
      email_from_name: str(b.email_from_name, 60, cur.email_from_name) || "GravCap Brewing",
      email_from: emailOrNull(b.email_from, "From address", cur.email_from),
      email_reply_to: emailOrNull(b.email_reply_to, "Reply-to address", cur.email_reply_to),
      email_default_headline: str(b.email_default_headline, 80, cur.email_default_headline) || "Your Tickets",
      email_default_header_image_id: b.email_default_header_image_id !== undefined ? (Number(b.email_default_header_image_id) || null) : cur.email_default_header_image_id,
      email_good_to_know: str(b.email_good_to_know, 1500, cur.email_good_to_know) ?? ""
    };
    await putSetting(env.DB, "events_config", JSON.stringify(next));
    await writeAudit(env.DB, { actor: user, action: "event_settings", detail: `Fee ${next.fee_per_ticket_cents}c + ${next.fee_pct}% · taxes ${next.taxes.map((t) => t.name).join(", ") || "none"}` });
    return json({ config: next });
  });
  route("POST", "/api/events/admin/sample", "admin", async ({ env, request }) => {
    const b = await readJson(request, 2000);
    if (eventsMode(env) !== "sample") throw new HttpError(409, "Sample events only work when EVENT_TICKETS is \"sample\".");
    if (b.action === "remove") return json({ removed: await removeSampleEvents(env) });
    await ensureSampleEvents(env, { force: true });
    return json({ ok: true });
  });
  route("POST", "/api/events/admin/images", "admin", async ({ env, request }) => json(await saveImage(env, await readJson(request, 2_200_000)), 201));
  route("GET", "/api/events/admin/events", "admin", async ({ env }) => {
    await ensureSampleEvents(env);
    await ensureAllHorizons(env);
    const mode = eventsMode(env);
    const rows = (await env.DB.prepare(`SELECT * FROM events ${mode === "sample" ? "" : "WHERE is_sample = 0"} ORDER BY starts_at DESC LIMIT 200`).all()).results;
    const out = [];
    const seriesCache = new Map();
    const gateCache = { series: new Map(), nights: new Map() };
    seriesCache.gate = gateCache;
    for (const ev of rows) {
      const v = await adminEventView(env, ev, { seriesCache, gateCache });
      const m = await env.DB.prepare("SELECT COALESCE(SUM(total_cents),0) AS c FROM event_orders WHERE event_id = ? AND status = 'paid'").bind(ev.id).first();
      out.push({ ...v, collected_cents: m.c });
    }
    return json({ mode, events: out, timezone: tz(env) });
  });
  route("POST", "/api/events/admin/recurrence/preview", "admin", async ({ env, request }) => json(await previewRecurrence(env, await readJson(request, 5000))));
  route("POST", "/api/events/admin/events", "admin", async ({ env, request, user }) => {
    const body = await readJson(request, 50_000);
    const out = await createFromInput(env, user, body, { insertEvent });
    if (out.kind === "event") {
      const v = validateEventInput(body, { tz: tz(env) });
      await writeAudit(env.DB, { actor: user, action: "event_create", detail: `#${out.id} ${v.title} (${v.status})` });
    }
    return json(await adminEventView(env, await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(out.id).first()), 201);
  });
  route("GET", "/api/events/admin/events/:id", "admin", async ({ env, params }) => {
    const ev = await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(+params.id).first();
    if (!ev) throw new HttpError(404, "Event not found.");
    return json(await adminEventView(env, ev));
  });
  route("PUT", "/api/events/admin/events/:id", "admin", async ({ env, request, user, params }) => {
    const body = await readJson(request, 50_000);
    const ev = await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(+params.id).first();
    if (!ev) throw new HttpError(404, "Event not found.");
    const recOn = body.recurrence && body.recurrence.freq && body.recurrence.freq !== "none" && body.recurrence.freq !== "off";
    if (ev.series_id && body.scope === "series") await updateSeriesFromEvent(env, user, ev, body, { updateEvent });
    else if (ev.series_id) await updateThisOccurrence(env, user, ev, body, { updateEvent });
    else if (recOn) await attachStandaloneToNewSeries(env, user, ev, body);
    else {
      const v = validateEventInput(body, { tz: tz(env) });
      await updateEvent(env, user, ev.id, v);
      await writeAudit(env.DB, { actor: user, action: "event_edit", detail: `#${ev.id} ${v.title} (${v.status})` });
    }
    return json(await adminEventView(env, await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(+params.id).first()));
  });
  route("POST", "/api/events/admin/events/:id/skip", "admin", async ({ env, user, params }) => {
    const ev = await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(+params.id).first();
    if (!ev) throw new HttpError(404, "Event not found.");
    await skipOccurrence(env, user, ev, { skip: true });
    return json(await adminEventView(env, await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(ev.id).first()));
  });
  route("POST", "/api/events/admin/events/:id/unskip", "admin", async ({ env, user, params }) => {
    const ev = await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(+params.id).first();
    if (!ev) throw new HttpError(404, "Event not found.");
    await skipOccurrence(env, user, ev, { skip: false });
    return json(await adminEventView(env, await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(ev.id).first()));
  });
  route("POST", "/api/events/admin/events/:id/duplicate", "admin", async ({ env, user, params }) => {
    const ev = await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(+params.id).first();
    if (!ev) throw new HttpError(404, "Event not found.");
    const types = (await typesFor(env.DB, ev.id)).filter((t) => t.active);
    const shift = (local) => (local ? `${addDays(local.slice(0, 10), 7)}${local.slice(10)}` : "");
    const v = validateEventInput({
      title: ev.title, description: ev.description, starts_local: shift(ev.starts_local), doors_local: shift(ev.doors_local), ends_local: shift(ev.ends_local),
      sales_start_local: "", sales_end_local: "", capacity: ev.capacity, status: "draft", image_id: ev.image_id,
      is_free: !!ev.is_free, email_header_image_id: ev.email_header_image_id, email_headline: ev.email_headline,
      ticket_types: types.map((t) => ({ name: t.name, description: t.description, price_cents: t.price_cents, qty: t.qty, max_per_order: t.max_per_order }))
    }, { tz: tz(env) });
    const id = await insertEvent(env, user, v, { isSample: ev.is_sample });
    await writeAudit(env.DB, { actor: user, action: "event_duplicate", detail: `#${ev.id} -> #${id} ${v.title}` });
    return json(await adminEventView(env, await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(id).first()), 201);
  });
  route("POST", "/api/events/admin/events/:id/cancel", "admin", async ({ env, request, user, params }) => {
    const b = await readJson(request, 5000);
    const ev = await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(+params.id).first();
    if (!ev) throw new HttpError(404, "Event not found.");
    const reason = String(b.reason || "").trim().slice(0, 300) || null;
    const cancelOne = async (env, user, row, opts) => {
      if (row.status === "canceled") return { refunded: 0, failed: [] };
      await env.DB.prepare("UPDATE events SET status = 'canceled', cancel_reason = ?, canceled_at = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?").bind(opts.reason, nowIso(), user.name, row.id).run();
      for (const r of (await env.DB.prepare("SELECT * FROM event_orders WHERE event_id = ? AND status = 'pending'").bind(row.id).all()).results) await expireOrder(env, r, "abandoned");
      const results = { refunded: 0, failed: [] };
      if (opts.refund_all) {
        for (const o of (await env.DB.prepare("SELECT id, buyer_name FROM event_orders WHERE event_id = ? AND status = 'paid'").bind(row.id).all()).results) {
          try { await refundOrder(env, user, o.id, { reason: `Event canceled${opts.reason ? `: ${opts.reason}` : ""}` }); results.refunded++; }
          catch (e) { results.failed.push({ order: `EV-${o.id}`, buyer: o.buyer_name, error: e.message }); }
        }
      }
      return results;
    };
    if (b.scope === "series" && ev.series_id) {
      return json(await cancelSeriesFuture(env, user, ev, { reason, refund_all: !!b.refund_all, cancelOne }));
    }
    if (ev.status === "canceled") throw new HttpError(409, "Already canceled.");
    const results = await cancelOne(env, user, ev, { reason, refund_all: !!b.refund_all });
    await writeAudit(env.DB, { actor: user, action: "event_cancel", detail: `#${ev.id} ${ev.title}${b.refund_all ? ` · refunded ${results.refunded}, failed ${results.failed.length}` : ""}` });
    return json({ ok: true, ...results });
  });
  route("GET", "/api/events/admin/events/:id/report", "admin", async ({ env, params }) => json(await eventReport(env, +params.id)));
  route("GET", "/api/events/admin/events/:id/attendees.csv", "admin", async ({ env, params }) => attendeesCsv(env, +params.id));
  route("POST", "/api/events/admin/orders/:id/resend", "admin", async ({ env, user, params }) => {
    const out = await deliverTicketEmail(env, +params.id, { kind: "resend", by: user.name });
    await writeAudit(env.DB, { actor: user, action: "event_email_resend", target: `EV-${params.id}`, detail: out.status });
    return json(out);
  });
  route("GET", "/api/events/admin/orders/:id/emails", "admin", async ({ env, params }) => {
    const rows = (await env.DB.prepare("SELECT id, kind, to_email, subject, status, error, created_by_name, created_at FROM event_emails WHERE order_id = ? ORDER BY id DESC LIMIT 20").bind(+params.id).all()).results;
    return json({ emails: rows.map((r) => ({ ...r, preview_url: `/api/events/admin/emails/${r.id}` })) });
  });
  route("POST", "/api/events/admin/email-test", "admin", async ({ env, request, user }) => {
    const b = await readJson(request, 2000);
    const out = await testEmail(env, user, { eventId: b.event_id, to: b.to });
    await writeAudit(env.DB, { actor: user, action: "event_email_test", detail: `${out.to} · ${out.status}` });
    return json(out);
  });
  // The saved email exactly as it was (or would be) sent. Owners only; opens in a new tab.
  route("GET", "/api/events/admin/emails/:id", "admin", async ({ env, params, url }) => {
    const r = await env.DB.prepare("SELECT * FROM event_emails WHERE id = ?").bind(+params.id).first();
    if (!r) throw new HttpError(404, "Email not found.");
    if (url.searchParams.get("format") === "text") return new Response(r.text_body, { headers: { "content-type": "text/plain; charset=utf-8" } });
    return new Response(r.html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  });
  route("POST", "/api/events/admin/orders/:id/refund", "admin", async ({ env, request, user, params }) => {
    const b = await readJson(request, 5000);
    return json(await refundOrder(env, user, +params.id, { reason: String(b.reason || "").slice(0, 192) }));
  });
}
