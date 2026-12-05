// Shelf counts: storage locations with a barcode tag, the items expected on each, count sessions and variance.
// Bar locations count inv_items (bottles in tenths, cases, kegs). Food locations count the prep batches stored there.
// Quantities only. Dollar values are added only by the owner-area report (ownerVariance), never on a station.
import { HttpError } from "../lib/http.js";
import { cleanStr } from "./core.js";
import { newLocation, activeFoodBatches, normalizeScan } from "./prep.js";
import { BAR_SAMPLES } from "../data/prepSeed.js";

const UNITS = ["bottle", "case", "keg", "can", "each"];
const nowIso = () => new Date().toISOString();
const r2 = (n) => Math.round(n * 100) / 100;
const qty = (v, partial, name = "Count") => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new HttpError(400, `${name} must be 0 or more.`);
  if (partial ? Math.abs(Math.round(n * 10) - n * 10) > 1e-6 : !Number.isInteger(n)) throw new HttpError(400, partial ? "Count open bottles in tenths (for example 4.3)." : `${name} must be a whole number.`);
  return r2(n);
};

export async function listLocations(db) {
  const locs = (await db.prepare("SELECT * FROM inv_locations ORDER BY active DESC, kind, position, name").all()).results;
  const assigned = (await db.prepare("SELECT li.location_id, li.item_id, li.par, i.name, i.unit, i.partial, i.category FROM inv_location_items li JOIN inv_items i ON i.id = li.item_id ORDER BY li.position, i.name").all()).results;
  const last = (await db.prepare("SELECT location_id, MAX(submitted_at) AS at FROM inv_counts GROUP BY location_id").all()).results;
  const lastMap = new Map(last.map((l) => [l.location_id, l.at]));
  const items = (await db.prepare("SELECT id, name, category, unit, partial, home_location_id, active FROM inv_items ORDER BY active DESC, category, name").all()).results;
  return {
    locations: locs.map((l) => ({ ...l, active: !!l.active, items: assigned.filter((a) => a.location_id === l.id).map((a) => ({ item_id: a.item_id, name: a.name, unit: a.unit, partial: !!a.partial, par: a.par, category: a.category })), last_count_at: lastMap.get(l.id) || null })),
    items: items.map((i) => ({ ...i, partial: !!i.partial, active: !!i.active })), units: UNITS
  };
}

export async function saveLocation(db, id, body) {
  const name = cleanStr(body.name, 60);
  if (!name) throw new HttpError(400, "Name the location, for example Liquor shelf A.");
  const kind = body.kind === "food" ? "food" : "bar";
  const dupe = await db.prepare("SELECT id FROM inv_locations WHERE name = ? AND id != ?").bind(name, +id || 0).first();
  if (dupe) throw new HttpError(409, "There's already a location with that name.");
  if (id) {
    const r = await db.prepare("UPDATE inv_locations SET name = ?, kind = ?, note = ?, active = ? WHERE id = ?").bind(name, kind, cleanStr(body.note, 200), body.active === false ? 0 : 1, +id).run();
    if (!r.meta.changes) throw new HttpError(404, "That location isn't here.");
  } else id = await newLocation(db, { name, kind, note: cleanStr(body.note, 200) });
  if (kind === "bar" && Array.isArray(body.items)) {
    const rows = [];
    for (const [i, it] of body.items.entries()) {
      const item = await db.prepare("SELECT id FROM inv_items WHERE id = ?").bind(+it.item_id).first();
      if (!item) throw new HttpError(400, "One of those items isn't on the item list.");
      rows.push(db.prepare("INSERT INTO inv_location_items (location_id, item_id, par, position) VALUES (?, ?, ?, ?)").bind(+id, item.id, qty(it.par ?? 0, true, "Par"), i));
    }
    await db.batch([db.prepare("DELETE FROM inv_location_items WHERE location_id = ?").bind(+id), ...rows]);
  }
  return (await listLocations(db)).locations.find((l) => l.id === +id);
}

export async function saveInvItem(db, id, body) {
  const name = cleanStr(body.name, 80);
  if (!name) throw new HttpError(400, "Name the item.");
  const unit = UNITS.includes(body.unit) ? body.unit : "bottle";
  const partial = body.partial === true || body.partial === 1 ? 1 : 0;
  const home = Number.isInteger(+body.home_location_id) && +body.home_location_id > 0 ? +body.home_location_id : null;
  const product = Number.isInteger(+body.product_id) && +body.product_id > 0 ? +body.product_id : null;
  const dupe = await db.prepare("SELECT id FROM inv_items WHERE name = ? AND id != ?").bind(name, +id || 0).first();
  if (dupe) throw new HttpError(409, "There's already an item with that name.");
  if (id) {
    const r = await db.prepare("UPDATE inv_items SET name = ?, category = ?, unit = ?, partial = ?, home_location_id = ?, product_id = ?, active = ? WHERE id = ?")
      .bind(name, cleanStr(body.category, 30) || "Other", unit, partial, home, product, body.active === false ? 0 : 1, +id).run();
    if (!r.meta.changes) throw new HttpError(404, "That item isn't here.");
  } else {
    const r = await db.prepare("INSERT INTO inv_items (name, category, unit, partial, home_location_id, product_id) VALUES (?, ?, ?, ?, ?, ?)").bind(name, cleanStr(body.category, 30) || "Other", unit, partial, home, product).run();
    id = r.meta.last_row_id;
    // A new item with a home shelf goes on that shelf's count sheet.
    if (home) await db.prepare("INSERT OR IGNORE INTO inv_location_items (location_id, item_id, par, position) VALUES (?, ?, ?, 999)").bind(home, id, Number(body.par) || 0).run();
  }
  return db.prepare("SELECT * FROM inv_items WHERE id = ?").bind(+id).first();
}

/** Owner button: sample bar shelves and items so the count flow can be tried. Marked "(sample)" in the note. */
export async function loadBarSamples(db) {
  const ids = {};
  for (const name of BAR_SAMPLES.locations) {
    const ex = await db.prepare("SELECT id FROM inv_locations WHERE name = ?").bind(name).first();
    ids[name] = ex ? ex.id : await newLocation(db, { name, kind: "bar", note: "Sample shelf: edit or remove" });
  }
  for (const it of BAR_SAMPLES.items) {
    let row = await db.prepare("SELECT id FROM inv_items WHERE name = ?").bind(it.name).first();
    if (!row) row = { id: (await db.prepare("INSERT INTO inv_items (name, category, unit, partial, home_location_id) VALUES (?, ?, ?, ?, ?)").bind(it.name, it.category, it.unit, it.partial, ids[it.loc]).run()).meta.last_row_id };
    await db.prepare("INSERT OR IGNORE INTO inv_location_items (location_id, item_id, par) VALUES (?, ?, ?)").bind(ids[it.loc], row.id, it.par).run();
  }
  return listLocations(db);
}

async function locationByCode(db, codeOrId) {
  const c = String(codeOrId);
  const loc = /^\d+$/.test(c) ? await db.prepare("SELECT * FROM inv_locations WHERE id = ?").bind(+c).first()
    : await db.prepare("SELECT * FROM inv_locations WHERE code = ?").bind(normalizeScan(c)).first();
  if (!loc || !loc.active) throw new HttpError(404, "No shelf with that tag. Check the tag or type its code (like L0003).");
  return loc;
}

/** Expected on hand for one bar item at one location: last count + received since then (- usage, when it's known). */
async function expectedFor(db, itemId, locationId) {
  const last = await db.prepare(
    `SELECT l.counted, c.submitted_at FROM inv_count_lines l JOIN inv_counts c ON c.id = l.count_id
      WHERE l.item_id = ? AND c.location_id = ? ORDER BY c.submitted_at DESC, c.id DESC LIMIT 1`
  ).bind(itemId, locationId).first();
  const since = last ? last.submitted_at : "0000";
  const mv = (await db.prepare("SELECT kind, SUM(qty) AS q FROM inv_moves WHERE item_id = ? AND location_id = ? AND at > ? GROUP BY kind").bind(itemId, locationId, since).all()).results;
  const rec = r2(mv.find((m) => m.kind === "received")?.q || 0), use = r2(mv.find((m) => m.kind === "usage")?.q || 0);
  if (!last && !rec) return { expected: null, basis: "none", last_count: null, last_count_at: null, received: 0, usage: 0 };
  const basis = [last ? "last count" : null, rec ? "received" : null, use ? "usage" : null].filter(Boolean).join(" + ").replace("+ usage", "- usage");
  return { expected: r2((last ? last.counted : 0) + rec - use), basis, last_count: last ? last.counted : null, last_count_at: last ? last.submitted_at : null, received: rec, usage: use };
}

/** The count sheet a shelf tag opens. */
export async function countSheet(db, codeOrId) {
  const loc = await locationByCode(db, codeOrId);
  const base = { location: { id: loc.id, name: loc.name, code: loc.code, kind: loc.kind } };
  if (loc.kind === "food") {
    const batches = await activeFoodBatches(db, { locationId: loc.id });
    return { ...base, lines: batches.map((b) => ({ batch_id: b.id, batch_no: b.batch_no, name: b.item_name, unit: b.yield_unit || "", partial: true, expected: b.qty_remaining, basis: "batch on hand",
      prep_at: b.started_at, prepped_by: b.started_by_name || b.started_by, use_by: b.use_by, expiry: b.expiry, flag: b.expiry.state === "expired" ? "Expired: discard" : b.expiry.state === "soon" ? "Use first" : null })) };
  }
  const items = (await db.prepare("SELECT li.item_id, li.par, i.name, i.unit, i.partial, i.category FROM inv_location_items li JOIN inv_items i ON i.id = li.item_id WHERE li.location_id = ? AND i.active = 1 ORDER BY li.position, i.name").bind(loc.id).all()).results;
  const lines = [];
  for (const it of items) lines.push({ item_id: it.item_id, name: it.name, unit: it.unit, partial: !!it.partial, par: it.par, category: it.category, ...(await expectedFor(db, it.item_id, loc.id)) });
  const all = (await db.prepare("SELECT id, name, unit, partial, category FROM inv_items WHERE active = 1 ORDER BY name").all()).results.map((i) => ({ ...i, partial: !!i.partial }));
  return { ...base, lines, all_items: all };
}

/** Save a count session. lines: bar [{ item_id, counted, added }], food [{ batch_id, counted }]. Returns the variance. */
export async function submitCount(db, codeOrId, body, actor) {
  const loc = await locationByCode(db, codeOrId);
  const sheet = await countSheet(db, loc.id);
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length) throw new HttpError(400, "Count at least one item.");
  const out = [];
  if (loc.kind === "food") {
    for (const l of lines) {
      const s = sheet.lines.find((x) => x.batch_id === +l.batch_id);
      if (!s) throw new HttpError(400, "One of those batches isn't stored here. Scan it to move it first.");
      const counted = qty(l.counted, true);
      out.push({ batch_id: s.batch_id, item_name: `${s.name} · ${s.batch_no}`, unit: s.unit, expected: s.expected, basis: s.basis, counted, variance: s.expected === null ? null : r2(counted - s.expected), added: 0, expired: s.expiry.state === "expired" ? 1 : 0 });
    }
  } else {
    for (const l of lines) {
      const s = sheet.lines.find((x) => x.item_id === +l.item_id);
      const item = s || sheet.all_items.find((x) => x.id === +l.item_id);
      if (!item) throw new HttpError(400, "One of those items isn't on the item list.");
      const counted = qty(l.counted, item.partial);
      const exp = s ? { expected: s.expected, basis: s.basis } : await expectedFor(db, item.id || item.item_id, loc.id);
      out.push({ item_id: s ? s.item_id : item.id, item_name: item.name, unit: item.unit, expected: exp.expected, basis: exp.basis, counted, variance: exp.expected === null ? null : r2(counted - exp.expected), added: s ? 0 : 1, expired: 0 });
    }
  }
  const at = nowIso();
  const r = await db.prepare("INSERT INTO inv_counts (location_id, location_name, counted_by_id, counted_by_name, station, note, submitted_at, short_lines, over_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(loc.id, loc.name, actor.id || null, actor.name, actor.station || null, cleanStr(body.note, 300), at, out.filter((o) => o.variance < 0).length, out.filter((o) => o.variance > 0).length).run();
  const cid = r.meta.last_row_id;
  const stmts = out.map((o, i) => db.prepare("INSERT INTO inv_count_lines (count_id, line_no, item_id, batch_id, item_name, unit, expected, expected_basis, counted, variance, added, expired) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(cid, i, o.item_id || null, o.batch_id || null, o.item_name, o.unit, o.expected, o.basis, o.counted, o.variance, o.added, o.expired));
  // Food: the counted quantity becomes the batch's on-hand, logged on the batch history.
  if (loc.kind === "food") for (const o of out) {
    stmts.push(db.prepare("UPDATE prep_batches SET qty_remaining = ? WHERE id = ?").bind(o.counted, o.batch_id));
    stmts.push(db.prepare("INSERT INTO prep_batch_events (batch_id, kind, qty_before, qty_after, reason, by_name, station, at) VALUES (?, 'shelf_count', ?, ?, ?, ?, ?, ?)").bind(o.batch_id, o.expected, o.counted, `Shelf count at ${loc.name}`, actor.name, actor.station || null, at));
  }
  // Items assigned to this shelf that weren't counted are reported, not assumed zero.
  const skipped = loc.kind === "bar" ? sheet.lines.filter((s) => !out.some((o) => o.item_id === s.item_id)).map((s) => s.name) : sheet.lines.filter((s) => !out.some((o) => o.batch_id === s.batch_id)).map((s) => `${s.name} · ${s.batch_no}`);
  await db.batch(stmts);
  return countDetail(db, cid, { skipped });
}

export async function countDetail(db, id, extra = {}) {
  const c = await db.prepare("SELECT * FROM inv_counts WHERE id = ?").bind(+id).first();
  if (!c) throw new HttpError(404, "That count isn't here.");
  const lines = (await db.prepare("SELECT * FROM inv_count_lines WHERE count_id = ? ORDER BY line_no").bind(c.id).all()).results;
  return { count: c, lines, summary: { short: lines.filter((l) => l.variance < 0).length, over: lines.filter((l) => l.variance > 0).length, even: lines.filter((l) => l.variance === 0).length, new: lines.filter((l) => l.variance === null).length, expired: lines.filter((l) => l.expired).length }, ...extra };
}

export async function countHistory(db, { locationId = null, limit = 60 } = {}) {
  const rows = (await db.prepare(`SELECT * FROM inv_counts ${locationId ? "WHERE location_id = ?" : ""} ORDER BY submitted_at DESC, id DESC LIMIT ?`).bind(...(locationId ? [locationId, limit] : [limit])).all()).results;
  return { counts: rows };
}

/** Variance report: quantities only. Lines that came up short or over in the last `days` days. */
export async function varianceReport(db, { days = 30 } = {}) {
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const rows = (await db.prepare(
    `SELECT l.item_id, l.batch_id, l.item_name, l.unit, l.expected, l.counted, l.variance, l.expired, c.id AS count_id, c.location_name, c.counted_by_name, c.submitted_at
       FROM inv_count_lines l JOIN inv_counts c ON c.id = l.count_id WHERE c.submitted_at >= ? AND l.variance IS NOT NULL AND l.variance != 0 ORDER BY c.submitted_at DESC`
  ).bind(since).all()).results;
  const byItem = new Map();
  for (const r of rows) {
    const k = r.item_id ? `i${r.item_id}` : `b${r.batch_id}`;
    const e = byItem.get(k) || { item_id: r.item_id, name: r.item_name, unit: r.unit, short: 0, over: 0, net: 0, counts: 0 };
    if (r.variance < 0) e.short = r2(e.short + r.variance); else e.over = r2(e.over + r.variance);
    e.net = r2(e.net + r.variance); e.counts++;
    byItem.set(k, e);
  }
  return { days, lines: rows, by_item: [...byItem.values()].sort((a, b) => a.net - b.net) };
}

/** Owner area only: the same variance with bottle cost where an item is linked to a product that has one. */
export async function ownerVariance(db, opts) {
  const rep = await varianceReport(db, opts);
  const costs = new Map((await db.prepare("SELECT i.id, p.bottle_cost_cents FROM inv_items i JOIN products p ON p.id = i.product_id").all()).results.map((r) => [r.id, r.bottle_cost_cents]));
  for (const e of rep.by_item) { const c = e.item_id ? costs.get(e.item_id) : null; e.unit_cost_cents = c ?? null; e.net_cost_cents = c != null ? Math.round(e.net * c) : null; }
  return rep;
}

/** Receiving tie-in: a received line linked to an item adds qty x units_per to the item's home shelf. */
export async function receiveIntoInventory(db, shipmentId, actorName) {
  const lines = (await db.prepare("SELECT si.inv_item_id, si.qty_received, si.units_per, si.status, i.home_location_id FROM shipment_items si JOIN inv_items i ON i.id = si.inv_item_id WHERE si.shipment_id = ? AND si.inv_item_id IS NOT NULL").bind(shipmentId).all()).results;
  const at = nowIso();
  const stmts = lines.filter((l) => l.home_location_id && l.qty_received > 0 && l.status !== "pending")
    .map((l) => db.prepare("INSERT INTO inv_moves (item_id, location_id, kind, qty, shipment_id, by_name, at) VALUES (?, ?, 'received', ?, ?, ?, ?)").bind(l.inv_item_id, l.home_location_id, r2(l.qty_received * (l.units_per || 1)), shipmentId, actorName, at));
  if (stmts.length) await db.batch(stmts);
  return stmts.length;
}
