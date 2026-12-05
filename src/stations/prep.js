// Prep recipes (owner area), the Prep Station's batches, labels with a batch barcode, and food inventory by batch.
import { HttpError } from "../lib/http.js";
import { dateInTz, DEFAULT_TZ } from "../lib/time.js";
import { PREP_SAMPLES, FOOD_LOCATIONS, VIDEO_PLAN, defaultVideo } from "../data/prepSeed.js";
import { cleanStr, initials as cleanInitials } from "./core.js";
import { normalizeStepVideo, videoIdsIn, playable, sweepStale } from "./videos.js";

const SEED_KEY = "prep_seed_v1";
const STEP_TYPES = ["check", "cooling", "portion", "label"];
const KINDS = ["standard", "cooling", "portion"];
const TEMPLATES = ["standard", "compact", "allergen"];
export const ADHOC_REASONS = { fell_off: "Label fell off", missing: "Label missing", damaged: "Label damaged or unreadable", other: "Other" };
export const WASTE_REASONS = { expired: "Past use-by", spoiled: "Spoiled / off", dropped: "Dropped or contaminated", temp: "Temperature abuse", quality: "Quality", overprep: "Over-prepped", other: "Other" };
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const nowIso = () => new Date().toISOString();
const num = (v, name, { min = 0, max = 100000, allowNull = false } = {}) => {
  if ((v === null || v === undefined || v === "") && allowNull) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${name} must be a number from ${min} to ${max}.`);
  return Math.round(n * 100) / 100;
};
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "prep";
export const codeOf = (batchNo) => String(batchNo).replace(/[^A-Z0-9]/gi, "").toUpperCase();
export const normalizeScan = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);

// ---------------- seeding ----------------
async function setting(db, key) { const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first(); return r ? r.value : null; }

export async function newLocation(db, { name, kind = "bar", note = null }) {
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM inv_locations").first()).p;
  const tmp = "TMP" + crypto.getRandomValues(new Uint32Array(1))[0];
  const r = await db.prepare("INSERT INTO inv_locations (name, code, kind, note, position) VALUES (?, ?, ?, ?, ?)").bind(name, tmp, kind, note, pos).run();
  const id = r.meta.last_row_id;
  await db.prepare("UPDATE inv_locations SET code = ? WHERE id = ?").bind("L" + String(id).padStart(4, "0"), id).run();
  return id;
}

/** Food locations and the editable sample prep recipes, once. Safe to call on every request. */
export async function ensurePrepSeeded(db) {
  if (await setting(db, SEED_KEY)) return;
  const locIds = {};
  for (const name of FOOD_LOCATIONS) {
    const ex = await db.prepare("SELECT id FROM inv_locations WHERE name = ?").bind(name).first();
    locIds[name] = ex ? ex.id : await newLocation(db, { name, kind: "food" });
  }
  let pos = 0;
  for (const p of PREP_SAMPLES) {
    await db.prepare(
      `INSERT OR IGNORE INTO prep_items (slug, name, category, kind, yield_qty, yield_unit, par, portion_target_oz, portion_tolerance_oz, shelf_life_hours, storage, location_id, allergens, steps, label_copies, is_sample, position, updated_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'Sample')`
    ).bind(p.slug, p.name, p.category, p.kind, p.yield_qty, p.yield_unit, p.par, p.portion_target_oz ?? null, p.portion_tolerance_oz ?? null, p.shelf_life_hours, p.storage, locIds[p.location] || null,
      JSON.stringify(p.allergens), JSON.stringify(p.steps), p.label_copies || 1, pos++).run();
  }
  await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(SEED_KEY, nowIso()).run();
}

// ---------------- prep recipes (owner) ----------------
function publicItem(r, locs = new Map()) {
  return {
    id: r.id, slug: r.slug, name: r.name, category: r.category, kind: r.kind, yield_qty: r.yield_qty, yield_unit: r.yield_unit, par: r.par,
    portion_target_oz: r.portion_target_oz, portion_tolerance_oz: r.portion_tolerance_oz, shelf_life_hours: r.shelf_life_hours, storage: r.storage,
    location_id: r.location_id, location_name: locs.get(r.location_id) || null, allergens: parse(r.allergens, []), steps: parse(r.steps, []),
    label_template: r.label_template, label_copies: r.label_copies, photo_id: r.photo_id, notes: r.notes, is_sample: !!r.is_sample, active: !!r.active,
    updated_by_name: r.updated_by_name, updated_at: r.updated_at,
    // The default YouTube video each step started with (for "Use the default video" in the owner's editor).
    default_videos: (VIDEO_PLAN[r.slug] || []).map(defaultVideo)
  };
}
async function locMap(db) { return new Map((await db.prepare("SELECT id, name FROM inv_locations").all()).results.map((l) => [l.id, l.name])); }

export async function listPrepItems(db, { all = false, station = false } = {}) {
  await ensurePrepSeeded(db);
  const locs = await locMap(db);
  const rows = (await db.prepare(`SELECT * FROM prep_items ${all ? "" : "WHERE active = 1"} ORDER BY active DESC, category, position, name`).all()).results;
  const foodLocs = (await db.prepare("SELECT id, name, code FROM inv_locations WHERE kind = 'food' AND active = 1 ORDER BY position").all()).results;
  return { items: rows.map((r) => publicItem(r, locs)).map((it) => (station ? { ...it, steps: it.steps.map((st) => ({ ...st, video: playable(st.video) })) } : it)), locations: foodLocs, step_types: STEP_TYPES, adhoc_reasons: ADHOC_REASONS, waste_reasons: WASTE_REASONS };
}

export async function prepItem(db, id) {
  const r = await db.prepare("SELECT * FROM prep_items WHERE id = ?").bind(+id).first();
  if (!r) throw new HttpError(404, "That prep item isn't here.");
  return publicItem(r, await locMap(db));
}

export function normalizePrepItem(b) {
  const name = cleanStr(b.name, 80);
  if (!name) throw new HttpError(400, "Give the prep item a name.");
  const kind = KINDS.includes(b.kind) ? b.kind : "standard";
  const steps = (Array.isArray(b.steps) ? b.steps : []).map((s) => ({
    text: cleanStr(s && s.text, 500), type: STEP_TYPES.includes(s && s.type) ? s.type : "check",
    timer_min: s && s.timer_min !== null && s.timer_min !== undefined && s.timer_min !== "" ? num(s.timer_min, "Step timer (minutes)", { min: 1, max: 600 }) : null,
    photo_id: s && Number.isInteger(+s.photo_id) && +s.photo_id > 0 ? +s.photo_id : null,
    video: s && s.video && typeof s.video === "object" ? s.video : null   // checked in savePrepItem (needs the database / YouTube)
  })).filter((s) => s.text);
  if (!steps.length) throw new HttpError(400, "Add at least one step.");
  if (steps.length > 40) throw new HttpError(400, "That's a lot of steps. Keep it to 40.");
  if (steps.filter((s) => s.type === "label").length > 1) throw new HttpError(400, "Use one Print labels step per recipe.");
  if (kind === "cooling" && !steps.some((s) => s.type === "cooling")) throw new HttpError(400, "A cooling item needs a Cooling log step.");
  if (kind === "portion" && !steps.some((s) => s.type === "portion")) throw new HttpError(400, "A portioned item needs a Scale check step.");
  const shelf = num(b.shelf_life_hours, "Shelf life (hours)", { min: 1, max: 24 * 30 });
  const allergens = (Array.isArray(b.allergens) ? b.allergens : String(b.allergens || "").split(",")).map((a) => cleanStr(a, 40)).filter(Boolean).slice(0, 14);
  return {
    name, category: cleanStr(b.category, 40) || "Prep", kind, yield_qty: num(b.yield_qty, "Yield", { allowNull: true }), yield_unit: cleanStr(b.yield_unit, 30),
    par: num(b.par ?? 0, "Par"), portion_target_oz: kind === "portion" ? num(b.portion_target_oz, "Target weight (oz)", { min: 0.1, max: 200 }) : null,
    portion_tolerance_oz: kind === "portion" ? num(b.portion_tolerance_oz ?? 0.2, "Tolerance (oz)", { min: 0, max: 50 }) : null,
    shelf_life_hours: Math.round(shelf), storage: cleanStr(b.storage, 120), location_id: Number.isInteger(+b.location_id) && +b.location_id > 0 ? +b.location_id : null,
    allergens, steps, label_template: TEMPLATES.includes(b.label_template) ? b.label_template : "standard",
    label_copies: Math.round(num(b.label_copies ?? 1, "Label copies", { min: 1, max: 20 })), notes: cleanStr(b.notes, 600),
    photo_id: Number.isInteger(+b.photo_id) && +b.photo_id > 0 ? +b.photo_id : null
  };
}

export async function savePrepItem(db, admin, id, body, { env = null, fetcher = fetch } = {}) {
  await ensurePrepSeeded(db);
  const v = normalizePrepItem(body);
  // Step videos: only this owner route can set them. YouTube links new to this recipe are re-checked with YouTube.
  const before = id ? await db.prepare("SELECT steps FROM prep_items WHERE id = ?").bind(+id).first() : null;
  const known = videoIdsIn(before ? parse(before.steps, []) : []).yt;
  for (const s of v.steps) s.video = await normalizeStepVideo(db, s.video, known, fetcher);
  const cols = ["name", "category", "kind", "yield_qty", "yield_unit", "par", "portion_target_oz", "portion_tolerance_oz", "shelf_life_hours", "storage", "location_id", "allergens", "steps", "label_template", "label_copies", "notes", "photo_id"];
  const vals = cols.map((c) => (c === "allergens" || c === "steps" ? JSON.stringify(v[c]) : v[c]));
  if (id) {
    const ex = await db.prepare("SELECT id FROM prep_items WHERE id = ?").bind(+id).first();
    if (!ex) throw new HttpError(404, "That prep item isn't here.");
    // An edited sample is the owner's now: the "sample" tag comes off.
    await db.prepare(`UPDATE prep_items SET ${cols.map((c) => `${c} = ?`).join(", ")}, is_sample = 0, active = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(...vals, body.active === false ? 0 : 1, admin.name, +id).run();
    if (env) await sweepStale(env).catch(() => {});
    return prepItem(db, +id);
  }
  let slug = slugify(v.name);
  if (await db.prepare("SELECT 1 FROM prep_items WHERE slug = ?").bind(slug).first()) slug = `${slug}-${Date.now().toString(36)}`;
  const r = await db.prepare(`INSERT INTO prep_items (slug, ${cols.join(", ")}, updated_by_name) VALUES (?, ${cols.map(() => "?").join(", ")}, ?)`).bind(slug, ...vals, admin.name).run();
  return prepItem(db, r.meta.last_row_id);
}

// ---------------- who's prepping ----------------
export async function prepPeople(db) {
  const rows = (await db.prepare(
    `SELECT u.id, u.name FROM users u WHERE u.disabled = 0 AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM user_groups g WHERE g.user_id = u.id AND g.group_name = 'cook')) ORDER BY u.name`
  ).all()).results;
  return rows.map((r) => ({ id: r.id, name: r.name, initials: defaultInitials(r.name) }));
}
export const defaultInitials = (name) => String(name || "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4).padEnd(2, "X");

/** A person at the Prep Station: picked from the cook list, with their initials for the label. */
async function person(db, body) {
  const id = +(body && body.person_id);
  const p = id ? (await prepPeople(db)).find((x) => x.id === id) : null;
  if (!p) throw new HttpError(400, "Tap your name first.");
  const ini = body.initials ? cleanInitials(body.initials) : p.initials;
  return { id: p.id, name: p.name, initials: ini };
}

// ---------------- cooling (FDA Food Code 3-501.14) ----------------
/** readings: [{ at, temp_f }] in time order. Stage 1: 135°F → 70°F within 2 h of the first reading. Stage 2: 70°F → 41°F within 4 h of reaching 70°F. */
export function coolingStatus(readings, nowMs = Date.now()) {
  const rs = [...(readings || [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!rs.length) return { state: "not_started", message: "Record the first temperature when it comes off the heat." };
  const t0 = Date.parse(rs[0].at);
  const s1Deadline = t0 + 2 * 3600e3;
  const hit70 = rs.find((r) => r.temp_f <= 70);
  if (!hit70) {
    if (nowMs > s1Deadline) return { state: "failed", stage: 1, deadline: new Date(s1Deadline).toISOString(), message: "Didn't reach 70°F within 2 hours. Reheat to 165°F and start cooling again, or throw it out (FDA 3-501.14)." };
    return { state: "stage1", deadline: new Date(s1Deadline).toISOString(), message: "Get it to 70°F or colder by the deadline." };
  }
  const t70 = Date.parse(hit70.at);
  if (t70 > s1Deadline) return { state: "failed", stage: 1, deadline: new Date(s1Deadline).toISOString(), message: "Reached 70°F after the 2-hour limit. Reheat to 165°F and cool again, or throw it out." };
  const s2Deadline = t70 + 4 * 3600e3;
  const hit41 = rs.find((r) => Date.parse(r.at) >= t70 && r.temp_f <= 41);
  if (!hit41) {
    if (nowMs > s2Deadline) return { state: "failed", stage: 2, deadline: new Date(s2Deadline).toISOString(), message: "Didn't reach 41°F within 4 hours of 70°F. Throw it out (FDA 3-501.14)." };
    return { state: "stage2", deadline: new Date(s2Deadline).toISOString(), reached70_at: hit70.at, message: "At 70°F in time. Now get it to 41°F or colder by the deadline." };
  }
  if (Date.parse(hit41.at) > s2Deadline) return { state: "failed", stage: 2, deadline: new Date(s2Deadline).toISOString(), message: "Reached 41°F after the 4-hour limit. Throw it out." };
  return { state: "passed", reached70_at: hit70.at, reached41_at: hit41.at, message: "Cooled in time. Safe to label and store." };
}

// ---------------- batches ----------------
async function nextBatchNo(db, prefix, tz, at = new Date()) {
  const d = dateInTz(at, tz).replace(/-/g, "").slice(2);   // YYMMDD
  const like = `${prefix}-${d}-%`;
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM prep_batches WHERE batch_no LIKE ?").bind(like).first()).n + 1;
  return `${prefix}-${d}-${String(n).padStart(2, "0")}`;
}

function expiry(useBy, nowMs = Date.now()) {
  if (!useBy) return { state: "none" };
  const left = Date.parse(useBy) - nowMs;
  if (left <= 0) return { state: "expired", ms_left: left };
  return { state: left <= 24 * 3600e3 ? "soon" : "ok", ms_left: left };
}

function batchJson(b, extra = {}) {
  const snap = parse(b.recipe_snapshot, {});
  const checks = parse(b.step_checks, {});
  const cool = parse(b.cooling, []);
  return {
    id: b.id, batch_no: b.batch_no, code: b.code, item_id: b.item_id, item_name: b.item_name, source: b.source, status: b.status,
    started_at: b.started_at, started_by: b.started_by, started_by_name: b.started_by_name, completed_at: b.completed_at, completed_by: b.completed_by, completed_by_name: b.completed_by_name,
    yield_qty: b.yield_qty, yield_unit: b.yield_unit || snap.yield_unit || null, portion_count: b.portion_count, qty_remaining: b.qty_remaining,
    location_id: b.location_id, location_name: b.location_name, use_by: b.use_by, expiry: expiry(b.use_by), note: b.note, closed_at: b.closed_at, closed_by: b.closed_by, close_reason: b.close_reason,
    recipe: { name: snap.name, kind: snap.kind, steps: snap.steps || [], allergens: snap.allergens || [], shelf_life_hours: snap.shelf_life_hours, storage: snap.storage,
      yield_qty: snap.yield_qty, yield_unit: snap.yield_unit, portion_target_oz: snap.portion_target_oz, portion_tolerance_oz: snap.portion_tolerance_oz, label_template: snap.label_template, label_copies: snap.label_copies },
    step_checks: checks, cooling: cool, cooling_status: snap.kind === "cooling" || (snap.steps || []).some((s) => s.type === "cooling") ? coolingStatus(cool) : null,
    portion_checks: parse(b.portion_checks, []), ...extra
  };
}

async function batchRow(db, idOrCode) {
  const isId = typeof idOrCode === "number" || /^\d+$/.test(String(idOrCode));
  const b = isId ? await db.prepare("SELECT * FROM prep_batches WHERE id = ?").bind(+idOrCode).first()
    : await db.prepare("SELECT * FROM prep_batches WHERE code = ?").bind(normalizeScan(idOrCode)).first();
  if (!b) throw new HttpError(404, "No batch with that code. Check the label, or type the batch number.");
  return b;
}

/** Everything about one batch: what scanning its label shows. */
export async function batchDetail(db, idOrCode) {
  const b = await batchRow(db, idOrCode);
  const labels = (await db.prepare("SELECT kind, reason, reason_note, copies, printed_by, printed_by_name, station, printed_at FROM prep_labels WHERE batch_id = ? ORDER BY id").bind(b.id).all()).results;
  const events = (await db.prepare("SELECT kind, qty_before, qty_after, location_before, location_after, reason, by_name, by_initials, station, at FROM prep_batch_events WHERE batch_id = ? ORDER BY id").bind(b.id).all()).results;
  const out = batchJson(b, { labels, events });
  // Videos follow the recipe as it is now (the owner may have replaced one since this batch started), step by step
  // where the step text still matches.
  const cur = await db.prepare("SELECT steps FROM prep_items WHERE id = ?").bind(b.item_id).first();
  const live = cur ? parse(cur.steps, []) : [];
  out.recipe.steps = (out.recipe.steps || []).map((s, i) => ({ ...s, video: playable(live[i] && live[i].text === s.text ? live[i].video : s.video) }));
  return out;
}

export async function startBatch(db, env, dev, body) {
  await ensurePrepSeeded(db);
  const item = await db.prepare("SELECT * FROM prep_items WHERE id = ? AND active = 1").bind(+body.item_id).first();
  if (!item) throw new HttpError(404, "That prep item isn't on the list.");
  const who = await person(db, body);
  const snap = publicItem(item, await locMap(db));
  const at = new Date();
  const batchNo = await nextBatchNo(db, "P", env.BUSINESS_TZ || DEFAULT_TZ, at);
  const r = await db.prepare(
    `INSERT INTO prep_batches (batch_no, code, item_id, item_name, recipe_snapshot, source, status, started_at, started_by, started_by_id, started_by_name, yield_unit, location_id, location_name, device_id)
     VALUES (?, ?, ?, ?, ?, 'recipe', 'running', ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(batchNo, codeOf(batchNo), item.id, item.name, JSON.stringify(snap), at.toISOString(), who.initials, who.id, who.name, item.yield_unit, snap.location_id, snap.location_name, dev ? dev.id : null).run();
  return batchDetail(db, r.meta.last_row_id);
}

async function running(db, id) {
  const b = await batchRow(db, id);
  if (b.status !== "running") throw new HttpError(409, "That batch is already finished.");
  return b;
}
const useByFor = (b) => new Date(Date.parse(b.started_at) + (parse(b.recipe_snapshot, {}).shelf_life_hours || 72) * 3600e3).toISOString();

export async function recordCooling(db, id, body) {
  const b = await running(db, id);
  const who = await person(db, body);
  const t = num(body.temp_f, "Temperature (°F)", { min: -20, max: 230 });
  const list = parse(b.cooling, []);
  list.push({ at: nowIso(), temp_f: t, by: who.initials, by_name: who.name });
  await db.prepare("UPDATE prep_batches SET cooling = ? WHERE id = ?").bind(JSON.stringify(list), b.id).run();
  return batchDetail(db, b.id);
}

export async function recordPortions(db, id, body) {
  const b = await running(db, id);
  const ws = (Array.isArray(body.weights) ? body.weights : [body.weight]).map((w) => num(w, "Scale reading (oz)", { min: 0.1, max: 500 }));
  const list = parse(b.portion_checks, []).concat(ws);
  if (list.length > 200) throw new HttpError(400, "That's enough scale checks for one batch.");
  await db.prepare("UPDATE prep_batches SET portion_checks = ? WHERE id = ?").bind(JSON.stringify(list), b.id).run();
  return batchDetail(db, b.id);
}

export async function recordYield(db, id, body) {
  const b = await running(db, id);
  const y = num(body.yield_qty, "Yield", { min: 0, max: 100000 });
  const pc = body.portion_count === undefined || body.portion_count === null || body.portion_count === "" ? null : Math.round(num(body.portion_count, "Count", { min: 0, max: 100000 }));
  const loc = Number.isInteger(+body.location_id) && +body.location_id > 0 ? await db.prepare("SELECT id, name FROM inv_locations WHERE id = ?").bind(+body.location_id).first() : null;
  await db.prepare("UPDATE prep_batches SET yield_qty = ?, portion_count = ?, location_id = COALESCE(?, location_id), location_name = COALESCE(?, location_name) WHERE id = ?")
    .bind(y, pc, loc ? loc.id : null, loc ? loc.name : null, b.id).run();
  return batchDetail(db, b.id);
}

/** Check (or uncheck) step `idx`. Steps go in order. The label step needs a printed label, or a confirmation it printed. */
export async function checkPrepStep(db, id, idx, body) {
  const b = await running(db, id);
  const snap = parse(b.recipe_snapshot, {});
  const steps = snap.steps || [];
  const i = +idx;
  if (!Number.isInteger(i) || i < 0 || i >= steps.length) throw new HttpError(404, "That step isn't in this recipe.");
  const checks = parse(b.step_checks, {});
  if (body.undo) { for (let k = i; k < steps.length; k++) delete checks[k]; }
  else {
    for (let k = 0; k < i; k++) if (!checks[k]) throw new HttpError(409, `Finish step ${k + 1} first.`);
    const who = await person(db, body);
    const s = steps[i];
    if (s.type === "cooling") {
      const st = coolingStatus(parse(b.cooling, []));
      if (st.state !== "passed") throw new HttpError(409, st.state === "failed" ? st.message : "Log temperatures until it reaches 41°F in time.");
    }
    if (s.type === "portion" && !parse(b.portion_checks, []).length) throw new HttpError(409, "Record at least one scale reading.");
    if (s.type === "label") {
      if (b.yield_qty === null || b.yield_qty === undefined) throw new HttpError(409, "Enter the yield, then print the labels.");
      const printed = (await db.prepare("SELECT COUNT(*) AS n FROM prep_labels WHERE batch_id = ? AND kind = 'step'").bind(b.id).first()).n;
      if (!printed && body.confirm_printed !== true) throw new HttpError(409, "Print the labels first. If they printed from another screen, tap I put the labels on.", "label_required");
    }
    checks[i] = { at: nowIso(), by: who.initials, by_name: who.name, ...(s.type === "label" && body.confirm_printed === true ? { confirmed: true } : {}) };
  }
  await db.prepare("UPDATE prep_batches SET step_checks = ? WHERE id = ?").bind(JSON.stringify(checks), b.id).run();
  return batchDetail(db, b.id);
}

/** Label data for printing. kind step: the checklist step; reprint: same batch again. Every print is logged. */
export async function printBatchLabels(db, id, body, station = "prep") {
  const b = await batchRow(db, id);
  const who = await person(db, body);
  const copies = Math.round(num(body.copies ?? 1, "Copies", { min: 1, max: 30 }));
  const kind = body.kind === "reprint" ? "reprint" : "step";
  if (kind === "step" && b.status !== "running") throw new HttpError(409, "That batch is finished. Use Reprint.");
  if (b.status === "running" && (b.yield_qty === null || b.yield_qty === undefined)) throw new HttpError(409, "Enter the yield first so it goes on the label.");
  const useBy = b.use_by || useByFor(b);
  await db.batch([
    db.prepare("UPDATE prep_batches SET use_by = ? WHERE id = ?").bind(useBy, b.id),
    db.prepare("INSERT INTO prep_labels (batch_id, kind, copies, printed_by, printed_by_name, station) VALUES (?, ?, ?, ?, ?, ?)").bind(b.id, kind, copies, who.initials, who.name, station)
  ]);
  return { label: await labelData(db, b.id, who), copies };
}

export async function labelData(db, id, who) {
  const b = await batchRow(db, id);
  const snap = parse(b.recipe_snapshot, {});
  const qty = b.status === "running" || b.qty_remaining === null ? b.yield_qty : b.qty_remaining;
  return {
    batch_no: b.batch_no, code: b.code, item: b.item_name, prep_at: b.started_at, use_by: b.use_by || useByFor(b), prepped_by: b.started_by, prepped_by_name: b.started_by_name,
    printed_by: who ? who.initials : null, allergens: snap.allergens || [], storage: snap.storage || null, location: b.location_name || null,
    qty: qty === null || qty === undefined ? null : `${+qty} ${b.yield_unit || snap.yield_unit || ""}`.trim(), template: snap.label_template || "standard", source: b.source
  };
}

export async function completeBatch(db, id, body) {
  const b = await running(db, id);
  const who = await person(db, body);
  const snap = parse(b.recipe_snapshot, {});
  const checks = parse(b.step_checks, {});
  const missing = (snap.steps || []).findIndex((_, i) => !checks[i]);
  if (missing !== -1) throw new HttpError(409, `Step ${missing + 1} isn't checked off yet.`);
  if (b.yield_qty === null || b.yield_qty === undefined) throw new HttpError(409, "Enter the yield.");
  const printed = (await db.prepare("SELECT COUNT(*) AS n FROM prep_labels WHERE batch_id = ?").bind(b.id).first()).n;
  const confirmed = Object.values(checks).some((c) => c && c.confirmed);
  if (!printed && !confirmed) throw new HttpError(409, "Print the labels before you finish.", "label_required");
  const qty = snap.kind === "portion" && b.portion_count !== null ? b.portion_count : b.yield_qty;
  const at = nowIso();
  await db.batch([
    db.prepare("UPDATE prep_batches SET status = 'active', completed_at = ?, completed_by = ?, completed_by_name = ?, qty_remaining = ?, use_by = COALESCE(use_by, ?), yield_unit = COALESCE(yield_unit, ?) WHERE id = ?")
      .bind(at, who.initials, who.name, qty, useByFor(b), snap.kind === "portion" ? (snap.yield_unit || "portions") : snap.yield_unit, b.id),
    db.prepare("INSERT INTO prep_batch_events (batch_id, kind, qty_after, location_after, by_name, by_initials, station, at) VALUES (?, 'made', ?, ?, ?, ?, 'prep', ?)").bind(b.id, qty, b.location_name, who.name, who.initials, at)
  ]);
  return batchDetail(db, b.id);
}

export async function abandonBatch(db, id, body) {
  const b = await running(db, id);
  const who = await person(db, body);
  const reason = cleanStr(body.reason, 200) || "Stopped before it was finished";
  await db.batch([
    db.prepare("UPDATE prep_batches SET status = 'discarded', closed_at = ?, closed_by = ?, close_reason = ? WHERE id = ?").bind(nowIso(), who.initials, reason, b.id),
    db.prepare("INSERT INTO prep_batch_events (batch_id, kind, reason, by_name, by_initials, station) VALUES (?, 'discard', ?, ?, ?, 'prep')").bind(b.id, reason, who.name, who.initials)
  ]);
  return batchDetail(db, b.id);
}

// ---------------- inventory actions on a batch (from a scan, either station) ----------------
async function activeBatch(db, id) {
  const b = await batchRow(db, id);
  if (b.status !== "active") throw new HttpError(409, b.status === "running" ? "That batch is still being prepped." : "That batch is already used up or thrown out.");
  return b;
}
/** actor: { name, initials, station }. */
export async function batchAction(db, id, action, body, actor) {
  const b = await activeBatch(db, id);
  const at = nowIso();
  const ev = (kind, f = {}) => db.prepare("INSERT INTO prep_batch_events (batch_id, kind, qty_before, qty_after, location_before, location_after, reason, by_name, by_initials, station, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(b.id, kind, f.qb ?? null, f.qa ?? null, f.lb ?? null, f.la ?? null, f.reason ?? null, actor.name, actor.initials || null, actor.station, at);
  if (action === "count") {
    const q = num(body.qty, "Quantity", { min: 0, max: 100000 });
    await db.batch([db.prepare("UPDATE prep_batches SET qty_remaining = ? WHERE id = ?").bind(q, b.id), ev("count", { qb: b.qty_remaining, qa: q, reason: cleanStr(body.note, 200) })]);
  } else if (action === "move") {
    const loc = await db.prepare("SELECT id, name FROM inv_locations WHERE id = ? AND active = 1").bind(+body.location_id).first();
    if (!loc) throw new HttpError(400, "Pick where it's going.");
    await db.batch([db.prepare("UPDATE prep_batches SET location_id = ?, location_name = ? WHERE id = ?").bind(loc.id, loc.name, b.id), ev("move", { lb: b.location_name, la: loc.name })]);
  } else if (action === "used") {
    await db.batch([db.prepare("UPDATE prep_batches SET status = 'used', qty_remaining = 0, closed_at = ?, closed_by = ?, close_reason = 'Used up' WHERE id = ?").bind(at, actor.initials || actor.name, b.id), ev("used", { qb: b.qty_remaining, qa: 0 })]);
  } else if (action === "discard") {
    const key = String(body.reason || "");
    if (!WASTE_REASONS[key]) throw new HttpError(400, "Pick why it's being thrown out.");
    const reason = WASTE_REASONS[key] + (body.note ? `: ${cleanStr(body.note, 200)}` : "");
    const q = body.qty === undefined || body.qty === null || body.qty === "" ? b.qty_remaining : num(body.qty, "Quantity thrown out", { min: 0, max: 100000 });
    const left = Math.max(0, (b.qty_remaining || 0) - (q || 0));
    const done = left <= 0;
    await db.batch([
      db.prepare(`UPDATE prep_batches SET qty_remaining = ?, ${done ? "status = 'discarded', closed_at = ?, closed_by = ?, close_reason = ?" : "closed_at = closed_at, closed_by = closed_by, close_reason = close_reason"} WHERE id = ?`)
        .bind(...(done ? [left, at, actor.initials || actor.name, reason, b.id] : [left, b.id])),
      ev("discard", { qb: b.qty_remaining, qa: left, reason })
    ]);
  } else throw new HttpError(400, "Unknown action.");
  return batchDetail(db, b.id);
}

// ---------------- ad hoc labels (a label fell off, is missing or damaged) ----------------
export async function recentBatches(db, itemId, days = 21) {
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const rows = (await db.prepare("SELECT * FROM prep_batches WHERE item_id = ? AND started_at >= ? AND status IN ('active','running') ORDER BY started_at DESC LIMIT 30").bind(+itemId, since).all()).results;
  return { batches: rows.map((b) => batchJson(b)) };
}

export async function adhocLabel(db, env, dev, body, station = "prep") {
  const who = await person(db, body);
  const reason = String(body.reason || "");
  if (!ADHOC_REASONS[reason]) throw new HttpError(400, "Pick why you're printing it: fell off, missing, damaged or other.");
  const copies = Math.round(num(body.copies ?? 1, "Copies", { min: 1, max: 30 }));
  let batchId;
  if (body.batch_id) {
    const b = await batchRow(db, +body.batch_id);
    if (!["active", "running"].includes(b.status)) throw new HttpError(409, "That batch is used up or thrown out. Don't relabel it.");
    if (body.item_id && +body.item_id !== b.item_id) throw new HttpError(400, "That batch is a different item.");
    batchId = b.id;
    if (!b.use_by) await db.prepare("UPDATE prep_batches SET use_by = ? WHERE id = ?").bind(useByFor(b), b.id).run();
  } else {
    // Unknown batch: the person enters the prep date (and time if known). A new "R-" batch is made so the label still has a unique barcode.
    const item = await db.prepare("SELECT * FROM prep_items WHERE id = ?").bind(+body.item_id).first();
    if (!item) throw new HttpError(400, "Pick the prep item.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.prep_date || ""))) throw new HttpError(400, "Enter the prep date from the old label or the prep log.");
    const hhmm = /^\d{2}:\d{2}$/.test(String(body.prep_time || "")) ? body.prep_time : "00:00";   // unknown time: start of that day (the safer, earlier use-by)
    const { zonedToUtcIso } = await import("../lib/time.js");
    const prepAt = zonedToUtcIso(body.prep_date, hhmm, env.BUSINESS_TZ || DEFAULT_TZ);
    if (Date.parse(prepAt) > Date.now() + 60e3) throw new HttpError(400, "The prep date can't be in the future.");
    const snap = publicItem(item, await locMap(db));
    const loc = Number.isInteger(+body.location_id) && +body.location_id > 0 ? await db.prepare("SELECT id, name FROM inv_locations WHERE id = ?").bind(+body.location_id).first() : null;
    const batchNo = await nextBatchNo(db, "R", env.BUSINESS_TZ || DEFAULT_TZ);
    const qty = body.qty === undefined || body.qty === null || body.qty === "" ? null : num(body.qty, "Quantity", { min: 0, max: 100000 });
    const useBy = new Date(Date.parse(prepAt) + item.shelf_life_hours * 3600e3).toISOString();
    const r = await db.prepare(
      `INSERT INTO prep_batches (batch_no, code, item_id, item_name, recipe_snapshot, source, status, started_at, started_by, started_by_name, yield_qty, yield_unit, qty_remaining, location_id, location_name, completed_at, completed_by, completed_by_name, use_by, note, device_id)
       VALUES (?, ?, ?, ?, ?, 'adhoc', 'active', ?, '?', 'Unknown (relabeled)', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(batchNo, codeOf(batchNo), item.id, item.name, JSON.stringify(snap), prepAt, qty, item.yield_unit, qty, loc ? loc.id : snap.location_id, loc ? loc.name : snap.location_name,
      nowIso(), who.initials, who.name, useBy, `Relabeled by ${who.name}: original batch unknown, prep date ${body.prep_date}${hhmm === "00:00" && !body.prep_time ? " (time unknown)" : ` ${hhmm}`}`, dev ? dev.id : null).run();
    batchId = r.meta.last_row_id;
    await db.prepare("INSERT INTO prep_batch_events (batch_id, kind, qty_after, location_after, reason, by_name, by_initials, station) VALUES (?, 'relabel', ?, ?, ?, ?, ?, ?)")
      .bind(batchId, qty, loc ? loc.name : snap.location_name, ADHOC_REASONS[reason], who.name, who.initials, station).run();
  }
  await db.prepare("INSERT INTO prep_labels (batch_id, kind, reason, reason_note, copies, printed_by, printed_by_name, station) VALUES (?, 'adhoc', ?, ?, ?, ?, ?, ?)")
    .bind(batchId, reason, cleanStr(body.reason_note, 200), copies, who.initials, who.name, station).run();
  return { label: await labelData(db, batchId, who), copies, batch: await batchDetail(db, batchId) };
}

// ---------------- today's prep list and food inventory ----------------
export async function activeFoodBatches(db, { locationId = null } = {}) {
  const rows = (await db.prepare(`SELECT * FROM prep_batches WHERE status = 'active' ${locationId ? "AND location_id = ?" : ""} ORDER BY use_by`).bind(...(locationId ? [locationId] : [])).all()).results;
  return rows.map((b) => batchJson(b));
}

export async function prepToday(db) {
  await ensurePrepSeeded(db);
  const { items } = await listPrepItems(db);
  const active = await activeFoodBatches(db);
  const runningRows = (await db.prepare("SELECT * FROM prep_batches WHERE status = 'running' ORDER BY started_at").all()).results.map((b) => batchJson(b));
  const list = items.map((it) => {
    const mine = active.filter((b) => b.item_id === it.id);
    const good = mine.filter((b) => b.expiry.state !== "expired");
    const onHand = Math.round(good.reduce((s, b) => s + (b.qty_remaining || 0), 0) * 100) / 100;
    return { ...it, steps: undefined, step_count: it.steps.length, on_hand: onHand, need: Math.max(0, Math.round((it.par - onHand) * 100) / 100),
      expired_batches: mine.filter((b) => b.expiry.state === "expired").length, soon_batches: mine.filter((b) => b.expiry.state === "soon").length, running: runningRows.filter((b) => b.item_id === it.id).length };
  });
  list.sort((a, b) => (b.need > 0) - (a.need > 0) || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return { items: list, running: runningRows, inventory: active };
}
