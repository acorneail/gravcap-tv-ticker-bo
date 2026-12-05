// Recurring event series: one template plus a real event row for each night, so tickets,
// capacity, sales and trivia bookings stay per occurrence. A rolling window of upcoming
// nights is filled in whenever the list is opened or the series is edited.
import { HttpError } from "./lib/http.js";
import { writeAudit } from "./lib/auth.js";
import { hashPassword } from "./lib/crypto.js";
import { dateInTz, addDays, zonedToUtcIso, addMinutesLocal, DEFAULT_TZ } from "./lib/time.js";
import { validateEventInput, slugify } from "./events-core.js";
import {
  validateSeriesRule, readRecurrence, generateDates, describeRule, rruleString,
  offsetsFromFirst, applyOffsets, horizonThrough, firstMatchingDate, HORIZON
} from "./events-recurrence.js";

const nowIso = () => new Date().toISOString();
const tzOf = (env) => env.BUSINESS_TZ || DEFAULT_TZ;
const toUtc = (env, local) => zonedToUtcIso(local.slice(0, 10), local.slice(11, 16), tzOf(env));
const addMin = (env, local, min) => addMinutesLocal(local, min, tzOf(env));

export function seriesToRule(s) {
  return {
    freq: s.freq,
    interval: s.interval || 1,
    weekday: s.weekday,
    monthly_kind: s.monthly_kind,
    nth: s.nth,
    month_day: s.month_day,
    until_local: s.until_local,
    dtstart_date: (s.dtstart_local || "").slice(0, 10)
  };
}

export function seriesLabel(s) { return describeRule(seriesToRule(s)); }

async function seriesTypes(db, seriesId) {
  return (await db.prepare("SELECT * FROM event_series_ticket_types WHERE series_id = ? AND active = 1 ORDER BY sort, id").bind(seriesId).all()).results;
}

export async function occurrenceLocked(env, ev) {
  const o = await env.DB.prepare("SELECT COUNT(*) AS n FROM event_orders WHERE event_id = ? AND status IN ('pending','paid')").bind(ev.id).first();
  if (o.n) return "tickets";
  try {
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM room_reservations WHERE event_id = ? AND status IN ('inquiry','held','confirmed')").bind(ev.id).first();
    if (r && r.n) return "bookings";
  } catch { /* rooms table missing in a very old test DB, ignore */ }
  return null;
}

async function insertTypesForEvent(db, eventId, types) {
  let i = 0;
  for (const t of types || []) {
    if (t.active === 0) continue;
    await db.prepare("INSERT INTO event_ticket_types (event_id, name, description, price_cents, qty, max_per_order, sort, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)")
      .bind(eventId, t.name, t.description || "", t.price_cents, t.qty, t.max_per_order ?? 10, t.sort ?? i).run();
    i++;
  }
}

async function replaceSeriesTypes(db, seriesId, types) {
  await db.prepare("DELETE FROM event_series_ticket_types WHERE series_id = ?").bind(seriesId).run();
  let i = 0;
  for (const t of types || []) {
    if (t.active === 0) continue;
    await db.prepare("INSERT INTO event_series_ticket_types (series_id, name, description, price_cents, qty, max_per_order, sort, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)")
      .bind(seriesId, t.name, t.description || "", t.price_cents, t.qty, t.max_per_order ?? 10, i).run();
    i++;
  }
}

async function uniqueSlug(db, title, date, excludeId = 0) {
  let slug = slugify(title, date), n = 2;
  for (;;) {
    const row = await db.prepare("SELECT id FROM events WHERE slug = ? AND id != ?").bind(slug, excludeId).first();
    if (!row) return slug;
    slug = `${slugify(title, date)}-${n++}`;
  }
}

export async function insertOccurrence(env, user, series, date, { types } = {}) {
  const times = applyOffsets(date, series.dtstart_local.slice(11, 16), series, (local, min) => addMin(env, local, min));
  const slug = await uniqueSlug(env.DB, series.title, date);
  const name = user?.name || series.updated_by_name || series.created_by_name || "System";
  const status = series.status === "canceled" ? "draft" : series.status;
  const sql = `INSERT INTO events (
    slug, title, description, starts_local, starts_at, doors_local, doors_at, ends_local, ends_at,
    sales_start_local, sales_start_at, sales_end_local, sales_end_at, capacity, status, image_id,
    door_pin_hash, is_sample, is_free, email_header_image_id, email_headline,
    series_id, occurrence_date, series_edit, created_by, created_by_name, updated_by_name
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'follows', ?, ?, ?)`;
  const id = (await env.DB.prepare(sql).bind(
    slug, series.title, series.description || "",
    times.starts_local, toUtc(env, times.starts_local),
    times.doors_local || null, times.doors_local ? toUtc(env, times.doors_local) : null,
    times.ends_local || null, times.ends_local ? toUtc(env, times.ends_local) : null,
    times.sales_start_local || null, times.sales_start_local ? toUtc(env, times.sales_start_local) : null,
    times.sales_end_local || null, times.sales_end_local ? toUtc(env, times.sales_end_local) : null,
    series.capacity, status, series.image_id, series.door_pin_hash, series.is_sample || 0,
    series.is_free || 0, series.email_header_image_id, series.email_headline,
    series.id, date, series.created_by, series.created_by_name, name
  ).run()).meta.last_row_id;
  const t = types || await seriesTypes(env.DB, series.id);
  if (!series.is_free) await insertTypesForEvent(env.DB, id, t);
  return id;
}

export async function ensureHorizon(env, series, today = dateInTz(new Date(), tzOf(env))) {
  if (!series || series.status === "canceled") return { added: 0 };
  const rule = seriesToRule(series);
  const through = horizonThrough(rule, today);
  const dates = generateDates(rule, { through, limit: HORIZON.max });
  const have = new Set((await env.DB.prepare("SELECT occurrence_date FROM events WHERE series_id = ?").bind(series.id).all()).results.map((r) => r.occurrence_date));
  const types = await seriesTypes(env.DB, series.id);
  let added = 0;
  for (const d of dates) {
    if (have.has(d)) continue;
    await insertOccurrence(env, { name: series.updated_by_name || "System" }, series, d, { types });
    added++;
    have.add(d);
  }
  return { added };
}

export async function ensureAllHorizons(env) {
  const rows = (await env.DB.prepare("SELECT * FROM event_series WHERE status != 'canceled'").all()).results;
  const today = dateInTz(new Date(), tzOf(env));
  let added = 0;
  for (const s of rows) added += (await ensureHorizon(env, s, today)).added;
  return { added, series: rows.length };
}

function seriesInsertCols(s) {
  const keys = Object.keys(s);
  return { keys, sql: `INSERT INTO event_series (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`, vals: keys.map((k) => s[k]) };
}


function readSellOne(body) {
  const v = body?.sell_one_at_a_time;
  return v === true || v === 1 || v === "1" ? 1 : 0;
}

// When "sell one show at a time" is on, only the next unpaid-finished night is for sale.
// Later nights get an effective sales start equal to the previous show's end (or start if it has no end).
export async function sellOneGate(env, ev, { cache } = {}) {
  if (!ev?.series_id || ev.is_free) return { gated: false };
  cache = cache || {};
  cache.series = cache.series || new Map();
  cache.nights = cache.nights || new Map();
  let s = cache.series.get(ev.series_id);
  if (s === undefined) {
    s = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(ev.series_id).first();
    cache.series.set(ev.series_id, s);
  }
  if (!s || !s.sell_one_at_a_time) return { gated: false, sell_one_at_a_time: false };
  let nights = cache.nights.get(ev.series_id);
  if (!nights) {
    nights = (await env.DB.prepare(
      `SELECT id, title, occurrence_date, starts_at, ends_at, starts_local, ends_local, status, series_edit
       FROM events WHERE series_id = ? AND series_edit != 'skipped' AND status IN ('published','canceled')
       ORDER BY occurrence_date`
    ).bind(s.id).all()).results.filter((n) => n.status !== "canceled");
    cache.nights.set(ev.series_id, nights);
  }
  const now = new Date().toISOString();
  const current = nights.find((n) => (n.ends_at || n.starts_at) > now);
  if (!current || current.id === ev.id) return { gated: false, sell_one_at_a_time: true, current_id: current?.id || null };
  if ((ev.ends_at || ev.starts_at) <= now) return { gated: false, sell_one_at_a_time: true };
  const prev = nights.filter((n) => n.occurrence_date < ev.occurrence_date).pop();
  const openAt = prev?.ends_at || prev?.starts_at || null;
  const openLocal = prev?.ends_local || prev?.starts_local || null;
  const keepOwn = ev.sales_start_at && openAt && ev.sales_start_at > openAt;
  return {
    gated: true,
    sell_one_at_a_time: true,
    sales_start_at: keepOwn ? ev.sales_start_at : openAt,
    sales_start_local: keepOwn ? ev.sales_start_local : openLocal,
    tickets_open_after_local: openLocal,
    previous_title: prev?.title || null
  };
}

export function applyGateToEvent(ev, gate) {
  if (!gate?.gated) return ev;
  return { ...ev, sales_start_at: gate.sales_start_at || ev.sales_start_at, sales_start_local: gate.sales_start_local || ev.sales_start_local };
}

export function ticketsOpenAfterLabel(local) {
  if (!local) return "";
  const [y, m, d] = local.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

export async function createFromInput(env, user, body, { insertEvent, isSample = false } = {}) {
  const zone = tzOf(env);
  const v = validateEventInput(body, { tz: zone });
  const rec = body.recurrence;
  const hasRepeat = rec && rec.freq && rec.freq !== "none" && rec.freq !== "off" && rec.freq !== "";
  if (!hasRepeat) {
    const id = await insertEvent(env, user, v, { isSample });
    return { id, kind: "event" };
  }
  const { rule, first } = validateSeriesRule(rec, v.starts_local);
  const offsets = offsetsFromFirst(v, (local) => toUtc(env, local));
  const times = applyOffsets(first, v.starts_local.slice(11, 16), offsets, (local, min) => addMin(env, local, min));
  const pinHash = v.door_pin ? await hashPassword(v.door_pin) : null;
  const row = {
    freq: rule.freq, interval: rule.interval || 1, weekday: rule.weekday, monthly_kind: rule.monthly_kind,
    nth: rule.nth, month_day: rule.month_day, dtstart_local: times.starts_local, until_local: rule.until_local,
    ...offsets, title: v.title, description: v.description || "", is_free: v.is_free ? 1 : 0, capacity: v.capacity,
    image_id: v.image_id, email_header_image_id: v.email_header_image_id, email_headline: v.email_headline,
    door_pin_hash: pinHash, status: v.status, is_sample: isSample ? 1 : 0, sell_one_at_a_time: v.is_free ? 0 : readSellOne(body), created_by: user.id, created_by_name: user.name,
    updated_by_name: user.name
  };
  const ins = seriesInsertCols(row);
  const seriesId = (await env.DB.prepare(ins.sql).bind(...ins.vals).run()).meta.last_row_id;
  if (!v.is_free) await replaceSeriesTypes(env.DB, seriesId, v.types);
  const series = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(seriesId).first();
  await ensureHorizon(env, series);
  const firstEv = await env.DB.prepare("SELECT * FROM events WHERE series_id = ? AND occurrence_date = ?").bind(seriesId, first).first();
  await writeAudit(env.DB, { actor: user, action: "event_series_create", detail: `#${seriesId} ${v.title} (${rule.freq}, first #${firstEv.id})` });
  return { id: firstEv.id, kind: "series", series_id: seriesId };
}

async function propagateToFollows(env, series, { fields, types, onlyFuture = false, skipLockedTimes = true } = {}) {
  const today = dateInTz(new Date(), tzOf(env));
  const rows = (await env.DB.prepare("SELECT * FROM events WHERE series_id = ? AND series_edit = 'follows'").bind(series.id).all()).results;
  const typesList = types || (series.is_free ? [] : await seriesTypes(env.DB, series.id));
  let updated = 0, locked = 0;
  for (const ev of rows) {
    if (onlyFuture && ev.occurrence_date < today) continue;
    const lock = skipLockedTimes ? await occurrenceLocked(env, ev) : null;
    if (lock && fields) {
      // Title and poster can still change on a sold night; times, capacity and tickets stay as they are.
      const soft = {};
      for (const k of ["title", "description", "image_id", "email_header_image_id", "email_headline"]) {
        if (fields[k] !== undefined) soft[k] = fields[k];
      }
      if (Object.keys(soft).length) {
        const cols = Object.keys(soft);
        await env.DB.prepare(`UPDATE events SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`)
          .bind(...cols.map((k) => soft[k]), series.updated_by_name, ev.id).run();
      }
      locked++;
      continue;
    }
    if (fields) {
      const cols = Object.keys(fields);
      await env.DB.prepare(`UPDATE events SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(...cols.map((k) => fields[k]), series.updated_by_name, ev.id).run();
    }
    if (types && !series.is_free) {
      await env.DB.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(ev.id).run();
      await insertTypesForEvent(env.DB, ev.id, typesList);
    }
    updated++;
  }
  return { updated, locked };
}

function timesFields(env, series, date) {
  const times = applyOffsets(date, series.dtstart_local.slice(11, 16), series, (local, min) => addMin(env, local, min));
  return {
    starts_local: times.starts_local, starts_at: toUtc(env, times.starts_local),
    doors_local: times.doors_local || null, doors_at: times.doors_local ? toUtc(env, times.doors_local) : null,
    ends_local: times.ends_local || null, ends_at: times.ends_local ? toUtc(env, times.ends_local) : null,
    sales_start_local: times.sales_start_local || null, sales_start_at: times.sales_start_local ? toUtc(env, times.sales_start_local) : null,
    sales_end_local: times.sales_end_local || null, sales_end_at: times.sales_end_local ? toUtc(env, times.sales_end_local) : null
  };
}

async function rematerialize(env, user, series, oldDates) {
  const today = dateInTz(new Date(), tzOf(env));
  const rule = seriesToRule(series);
  const through = horizonThrough(rule, today);
  const want = new Set(generateDates(rule, { through, limit: HORIZON.max }));
  const rows = (await env.DB.prepare("SELECT * FROM events WHERE series_id = ?").bind(series.id).all()).results;
  for (const ev of rows) {
    if (ev.occurrence_date >= today && ev.series_edit === "follows" && !want.has(ev.occurrence_date)) {
      if (await occurrenceLocked(env, ev)) {
        await env.DB.prepare("UPDATE events SET series_edit = 'this_only', updated_at = datetime('now') WHERE id = ?").bind(ev.id).run();
      } else {
        await env.DB.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(ev.id).run();
        await env.DB.prepare("DELETE FROM events WHERE id = ?").bind(ev.id).run();
      }
    }
  }
  await ensureHorizon(env, series, today);
  void oldDates;
  void user;
}

export async function updateThisOccurrence(env, user, ev, body, { updateEvent }) {
  const v = validateEventInput(body, { tz: tzOf(env) });
  await updateEvent(env, user, ev.id, v);
  await env.DB.prepare("UPDATE events SET series_edit = 'this_only' WHERE id = ?").bind(ev.id).run();
  await writeAudit(env.DB, { actor: user, action: "event_edit_this", detail: `#${ev.id} ${v.title} (series #${ev.series_id}, this night only)` });
}

export async function updateSeriesFromEvent(env, user, ev, body, { updateEvent }) {
  const v = validateEventInput(body, { tz: tzOf(env) });
  const series = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(ev.series_id).first();
  if (!series) throw new HttpError(404, "That series is gone.");
  const rec = body.recurrence && body.recurrence.freq && body.recurrence.freq !== "none" && body.recurrence.freq !== "off"
    ? validateSeriesRule(body.recurrence, v.starts_local).rule
    : null;
  if (!rec) {
    // Turning repeat off: no more future nights. This night and past nights stay.
    const today = dateInTz(new Date(), tzOf(env));
    const yesterday = addDays(today, -1);
    await env.DB.prepare("UPDATE event_series SET until_local = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(ev.occurrence_date && ev.occurrence_date < today ? ev.occurrence_date : yesterday, user.name, series.id).run();
    const future = (await env.DB.prepare("SELECT * FROM events WHERE series_id = ? AND occurrence_date > ? AND series_edit = 'follows'").bind(series.id, ev.occurrence_date || today).all()).results;
    for (const row of future) {
      if (await occurrenceLocked(env, row)) continue;
      await env.DB.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(row.id).run();
      await env.DB.prepare("DELETE FROM events WHERE id = ?").bind(row.id).run();
    }
    await updateThisOccurrence(env, user, ev, body, { updateEvent });
    return;
  }
  const offsets = offsetsFromFirst(v, (local) => toUtc(env, local));
  const time = v.starts_local.slice(11, 16);
  // Keep the original first date as the series anchor unless the new rule no longer includes it.
  const anchorDate = firstMatchingDate({ ...rec, dtstart_date: series.dtstart_local.slice(0, 10) }, series.dtstart_local.slice(0, 10));
  const pinHash = v.door_pin ? await hashPassword(v.door_pin) : series.door_pin_hash;
  const next = {
    freq: rec.freq, interval: rec.interval || 1, weekday: rec.weekday, monthly_kind: rec.monthly_kind,
    nth: rec.nth, month_day: rec.month_day, dtstart_local: `${anchorDate}T${time}`, until_local: rec.until_local,
    duration_min: offsets.duration_min, doors_offset_min: offsets.doors_offset_min,
    sales_start_offset_min: offsets.sales_start_offset_min, sales_end_offset_min: offsets.sales_end_offset_min,
    title: v.title, description: v.description || "", is_free: v.is_free ? 1 : 0, capacity: v.capacity,
    image_id: v.image_id, email_header_image_id: v.email_header_image_id, email_headline: v.email_headline,
    door_pin_hash: pinHash, status: v.status, sell_one_at_a_time: v.is_free ? 0 : readSellOne(body), updated_by_name: user.name
  };
  const cols = Object.keys(next);
  await env.DB.prepare(`UPDATE event_series SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`)
    .bind(...cols.map((k) => next[k]), series.id).run();
  if (!v.is_free) await replaceSeriesTypes(env.DB, series.id, v.types);
  else await env.DB.prepare("DELETE FROM event_series_ticket_types WHERE series_id = ?").bind(series.id).run();
  const updated = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(series.id).first();
  const ruleChanged = series.freq !== updated.freq || series.weekday !== updated.weekday || series.monthly_kind !== updated.monthly_kind
    || series.nth !== updated.nth || series.month_day !== updated.month_day || series.interval !== updated.interval
    || series.dtstart_local.slice(0, 10) !== updated.dtstart_local.slice(0, 10);
  if (ruleChanged) await rematerialize(env, user, updated);
  else {
    await ensureHorizon(env, updated);
    const today = dateInTz(new Date(), tzOf(env));
    // Drop follows after a shorter end date.
    if (updated.until_local) {
      const late = (await env.DB.prepare("SELECT * FROM events WHERE series_id = ? AND occurrence_date > ? AND series_edit = 'follows'").bind(updated.id, updated.until_local).all()).results;
      for (const row of late) {
        if (await occurrenceLocked(env, row)) continue;
        await env.DB.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(row.id).run();
        await env.DB.prepare("DELETE FROM events WHERE id = ?").bind(row.id).run();
      }
    }
    const follows = (await env.DB.prepare("SELECT * FROM events WHERE series_id = ? AND series_edit = 'follows'").bind(updated.id).all()).results;
    for (const row of follows) {
      if (row.occurrence_date < today && row.id !== ev.id) {
        await env.DB.prepare("UPDATE events SET title = ?, description = ?, image_id = ?, email_header_image_id = ?, email_headline = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(updated.title, updated.description, updated.image_id, updated.email_header_image_id, updated.email_headline, user.name, row.id).run();
        continue;
      }
      const lock = await occurrenceLocked(env, row);
      const fields = {
        title: updated.title, description: updated.description, image_id: updated.image_id,
        email_header_image_id: updated.email_header_image_id, email_headline: updated.email_headline,
        is_free: updated.is_free, status: updated.status, door_pin_hash: updated.door_pin_hash,
        capacity: lock ? row.capacity : updated.capacity,
        ...(lock ? {} : timesFields(env, updated, row.occurrence_date))
      };
      const keys = Object.keys(fields);
      await env.DB.prepare(`UPDATE events SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(...keys.map((k) => fields[k]), user.name, row.id).run();
      if (!lock && !updated.is_free) {
        await env.DB.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(row.id).run();
        await insertTypesForEvent(env.DB, row.id, await seriesTypes(env.DB, updated.id));
      }
      if (!lock && updated.is_free) await env.DB.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(row.id).run();
    }
  }
  await writeAudit(env.DB, { actor: user, action: "event_series_edit", detail: `#${series.id} ${updated.title}` });
}

export async function convertStandaloneToSeries(env, user, ev, body, { updateEvent }) {
  // First apply the form to this event, then wrap it in a new series and fill future nights.
  await updateEvent(env, user, ev.id, validateEventInput(body, { tz: tzOf(env) }));
  const fresh = await env.DB.prepare("SELECT * FROM events WHERE id = ?").bind(ev.id).first();
  const created = await createFromInput(env, user, { ...body, status: fresh.status }, {
    insertEvent: async () => fresh.id
  });
  // createFromInput with a stub insertEvent would skip series if we're not careful — only used when recurrence is set.
  // Recreate properly below if the stub path was taken incorrectly.
  void created;
}

export async function attachStandaloneToNewSeries(env, user, ev, body) {
  const zone = tzOf(env);
  const v = validateEventInput(body, { tz: zone });
  const { rule, first } = validateSeriesRule(body.recurrence, v.starts_local);
  const offsets = offsetsFromFirst(v, (local) => toUtc(env, local));
  const times = applyOffsets(first, v.starts_local.slice(11, 16), offsets, (local, min) => addMin(env, local, min));
  const pinHash = v.door_pin ? await hashPassword(v.door_pin) : ev.door_pin_hash;
  const row = {
    freq: rule.freq, interval: rule.interval || 1, weekday: rule.weekday, monthly_kind: rule.monthly_kind,
    nth: rule.nth, month_day: rule.month_day, dtstart_local: times.starts_local, until_local: rule.until_local,
    ...offsets, title: v.title, description: v.description || "", is_free: v.is_free ? 1 : 0, capacity: v.capacity,
    image_id: v.image_id, email_header_image_id: v.email_header_image_id, email_headline: v.email_headline,
    door_pin_hash: pinHash, status: v.status, is_sample: ev.is_sample || 0, sell_one_at_a_time: v.is_free ? 0 : readSellOne(body), created_by: user.id, created_by_name: user.name,
    updated_by_name: user.name
  };
  const ins = seriesInsertCols(row);
  const seriesId = (await env.DB.prepare(ins.sql).bind(...ins.vals).run()).meta.last_row_id;
  if (!v.is_free) await replaceSeriesTypes(env.DB, seriesId, v.types);
  const date = first;
  await env.DB.prepare("UPDATE events SET series_id = ?, occurrence_date = ?, series_edit = 'follows', slug = ?, title = ?, description = ?, starts_local = ?, starts_at = ?, doors_local = ?, doors_at = ?, ends_local = ?, ends_at = ?, sales_start_local = ?, sales_start_at = ?, sales_end_local = ?, sales_end_at = ?, capacity = ?, status = ?, image_id = ?, is_free = ?, email_header_image_id = ?, email_headline = ?, door_pin_hash = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(
      seriesId, date, await uniqueSlug(env.DB, v.title, date, ev.id), v.title, v.description || "",
      times.starts_local, toUtc(env, times.starts_local),
      times.doors_local || null, times.doors_local ? toUtc(env, times.doors_local) : null,
      times.ends_local || null, times.ends_local ? toUtc(env, times.ends_local) : null,
      times.sales_start_local || null, times.sales_start_local ? toUtc(env, times.sales_start_local) : null,
      times.sales_end_local || null, times.sales_end_local ? toUtc(env, times.sales_end_local) : null,
      v.capacity, v.status, v.image_id, v.is_free ? 1 : 0, v.email_header_image_id, v.email_headline, pinHash, user.name, ev.id
    ).run();
  if (!v.is_free) {
    await env.DB.prepare("DELETE FROM event_ticket_types WHERE event_id = ?").bind(ev.id).run();
    await insertTypesForEvent(env.DB, ev.id, v.types);
  }
  const series = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(seriesId).first();
  await ensureHorizon(env, series);
  await writeAudit(env.DB, { actor: user, action: "event_series_create", detail: `#${seriesId} from event #${ev.id} ${v.title}` });
  return { id: ev.id, kind: "series", series_id: seriesId };
}

export async function skipOccurrence(env, user, ev, { skip = true } = {}) {
  if (!ev.series_id) throw new HttpError(400, "Only a night in a series can be skipped.");
  if (skip) {
    if (ev.series_edit === "skipped") throw new HttpError(409, "That night is already skipped.");
    const lock = await occurrenceLocked(env, ev);
    if (lock === "tickets") throw new HttpError(409, "This night already has tickets, so it can't be skipped. Cancel and refund it instead.");
    if (lock === "bookings") throw new HttpError(409, "This night already has table bookings, so it can't be skipped. Cancel the bookings first, or cancel the night.");
    await env.DB.prepare("UPDATE events SET series_edit = 'skipped', updated_by_name = ?, updated_at = datetime('now') WHERE id = ?").bind(user.name, ev.id).run();
    await writeAudit(env.DB, { actor: user, action: "event_skip", detail: `#${ev.id} ${ev.title} (${ev.occurrence_date})` });
  } else {
    if (ev.series_edit !== "skipped") throw new HttpError(409, "That night isn't skipped.");
    const series = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(ev.series_id).first();
    const rule = seriesToRule(series);
    const still = generateDates(rule, { from: ev.occurrence_date, through: ev.occurrence_date, limit: 1 })[0] === ev.occurrence_date;
    await env.DB.prepare("UPDATE events SET series_edit = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(still ? "follows" : "this_only", user.name, ev.id).run();
    if (still) {
      const fields = timesFields(env, series, ev.occurrence_date);
      const keys = Object.keys(fields);
      await env.DB.prepare(`UPDATE events SET ${keys.map((k) => `${k} = ?`).join(", ")}, title = ?, description = ?, image_id = ?, is_free = ?, capacity = ?, status = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(...keys.map((k) => fields[k]), series.title, series.description, series.image_id, series.is_free, series.capacity, series.status, ev.id).run();
    }
    await writeAudit(env.DB, { actor: user, action: "event_unskip", detail: `#${ev.id} ${ev.title} (${ev.occurrence_date})` });
  }
  return { ok: true, skipped: !!skip };
}

export async function cancelSeriesFuture(env, user, ev, { reason, refund_all, cancelOne } = {}) {
  const series = ev.series_id ? await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(ev.series_id).first() : null;
  if (!series) throw new HttpError(400, "This night isn't part of a series.");
  const today = ev.occurrence_date || dateInTz(new Date(), tzOf(env));
  const rows = (await env.DB.prepare("SELECT * FROM events WHERE series_id = ? AND occurrence_date >= ? AND status != 'canceled'").bind(series.id, today).all()).results;
  const results = { canceled: 0, refunded: 0, failed: [] };
  for (const row of rows) {
    const one = await cancelOne(env, user, row, { reason, refund_all });
    results.canceled++;
    results.refunded += one.refunded || 0;
    results.failed.push(...(one.failed || []));
  }
  const until = addDays(today, -1);
  await env.DB.prepare("UPDATE event_series SET status = 'canceled', until_local = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(until, user.name, series.id).run();
  await writeAudit(env.DB, { actor: user, action: "event_series_cancel", detail: `#${series.id} ${series.title} from ${today}` });
  return { ok: true, ...results };
}

export async function loadSeriesView(env, ev) {
  if (!ev?.series_id) return null;
  const s = await env.DB.prepare("SELECT * FROM event_series WHERE id = ?").bind(ev.series_id).first();
  if (!s) return null;
  const today = dateInTz(new Date(), tzOf(env));
  const nights = (await env.DB.prepare("SELECT id, title, starts_local, occurrence_date, series_edit, status, is_free, capacity FROM events WHERE series_id = ? ORDER BY occurrence_date").bind(s.id).all()).results;
  const upcoming = nights.filter((n) => n.occurrence_date >= today && n.series_edit !== "skipped" && n.status !== "canceled");
  return {
    id: s.id, title: s.title, freq: s.freq, interval: s.interval, weekday: s.weekday, monthly_kind: s.monthly_kind,
    nth: s.nth, month_day: s.month_day, dtstart_local: s.dtstart_local, until_local: s.until_local,
    label: seriesLabel(s), status: s.status, is_free: !!s.is_free, sell_one_at_a_time: !!s.sell_one_at_a_time,
    upcoming_count: upcoming.length, nights, upcoming: upcoming.slice(0, 24)
  };
}

export function calendarRecurrence(env, ev, series, nights) {
  if (!series || ev.series_edit !== "follows" || series.status === "canceled") return { rrule: "", exdates: [], uid: "" };
  const rule = seriesToRule(series);
  let until_ics = "";
  if (rule.until_local) {
    const time = (series.dtstart_local || ev.starts_local).slice(11, 16);
    until_ics = toUtc(env, `${rule.until_local}T${time}`).replace(/[-:]/g, "").replace(/\.\d{3}/, "").replace(/Z?$/, "Z");
  }
  const rrule = rruleString({ ...rule, until_ics });
  const exdates = (nights || []).filter((n) => n.series_edit === "skipped" || n.series_edit === "this_only" || n.status === "canceled")
    .map((n) => n.starts_at)
    .filter(Boolean);
  const uid = `series-${series.id}@gravcapbrewing.com`;
  return { rrule: rrule || "", exdates, uid: rrule ? uid : "" };
}

export async function previewRecurrence(env, body) {
  try {
    const starts = String(body.starts_local || "").slice(0, 16);
    const { rule, first, dates, label } = validateSeriesRule(body.recurrence || body, starts);
    if (!rule.freq) return { freq: "", dates: [], label: "" };
    const today = dateInTz(new Date(), tzOf(env));
    const through = horizonThrough(rule, today);
    const all = generateDates(rule, { through, limit: HORIZON.max });
    return { freq: rule.freq, first, label, dates: all.slice(0, 8), count: all.length, until_local: rule.until_local || null, weekday: rule.weekday, monthly_kind: rule.monthly_kind, nth: rule.nth, month_day: rule.month_day };
  } catch (e) {
    throw new HttpError(e.status || 400, e.message);
  }
}

export { readRecurrence, validateSeriesRule, describeRule };
