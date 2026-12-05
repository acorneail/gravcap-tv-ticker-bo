// Vendors for receiving, and the owner's "load sample data" button for the station screens.
// Everything sample is labeled "(sample)" so it's obvious on the iPads and easy for the owner to rename or turn off.
import { HttpError } from "../lib/http.js";
import { cleanStr } from "./core.js";
import { loadBarSamples } from "./inventory.js";
import { createShipment } from "./receiving.js";

const KINDS = ["bar", "food", "supplies"];
export const SAMPLE_VENDORS = [
  { name: "Great Lakes Wine & Spirits (sample)", kind: "bar", contact: "Sample rep", phone: "(555) 010-0101", note: "Liquor and wine. Sample vendor: rename or turn off." },
  { name: "Imperial Beverage (sample)", kind: "bar", contact: "Sample rep", phone: "(555) 010-0102", note: "Packaged beer and kegs. Sample vendor." },
  { name: "Sysco (sample)", kind: "food", contact: "Sample rep", phone: "(555) 010-0103", note: "Food and paper goods. Sample vendor." },
  { name: "Local farm stand (sample)", kind: "food", contact: "", phone: "", note: "Produce. Sample vendor." }
];

export async function listVendors(db, { all = false } = {}) {
  const rows = (await db.prepare(`SELECT * FROM station_vendors ${all ? "" : "WHERE active = 1"} ORDER BY active DESC, is_sample, name`).all()).results;
  return { vendors: rows.map((v) => ({ ...v, active: !!v.active, is_sample: !!v.is_sample })), kinds: KINDS };
}

export async function saveVendor(db, id, body) {
  const name = cleanStr(body.name, 80);
  if (!name) throw new HttpError(400, "Name the vendor.");
  const kind = KINDS.includes(body.kind) ? body.kind : "bar";
  const dupe = await db.prepare("SELECT id FROM station_vendors WHERE name = ? AND id != ?").bind(name, +id || 0).first();
  if (dupe) throw new HttpError(409, "There's already a vendor with that name.");
  const vals = [name, kind, cleanStr(body.contact, 80), cleanStr(body.phone, 40), cleanStr(body.note, 200), /\(sample\)/i.test(name) ? 1 : 0, body.active === false ? 0 : 1];
  if (id) {
    const r = await db.prepare("UPDATE station_vendors SET name = ?, kind = ?, contact = ?, phone = ?, note = ?, is_sample = ?, active = ? WHERE id = ?").bind(...vals, +id).run();
    if (!r.meta.changes) throw new HttpError(404, "That vendor isn't here.");
  } else id = (await db.prepare("INSERT INTO station_vendors (name, kind, contact, phone, note, is_sample, active) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(...vals).run()).meta.last_row_id;
  return db.prepare("SELECT * FROM station_vendors WHERE id = ?").bind(+id).first();
}

export async function removeVendor(db, id) {
  const r = await db.prepare("DELETE FROM station_vendors WHERE id = ?").bind(+id).run();
  if (!r.meta.changes) throw new HttpError(404, "That vendor isn't here.");
  return { ok: true };
}

/** Sample shelves + items + vendors + two expected deliveries, so the Manager iPad can be tried end to end. Safe to press twice. */
export async function loadStationSamples(db, actor) {
  const locs = await loadBarSamples(db);
  for (const v of SAMPLE_VENDORS) await db.prepare("INSERT OR IGNORE INTO station_vendors (name, kind, contact, phone, note, is_sample) VALUES (?, ?, ?, ?, ?, 1)").bind(v.name, v.kind, v.contact, v.phone, v.note).run();
  const have = (await db.prepare("SELECT COUNT(*) AS n FROM shipments WHERE vendor LIKE '%(sample)' AND status IN ('expected','receiving')").first()).n;
  let made = 0;
  if (!have) {
    const item = (re) => locs.items.find((i) => re.test(i.name));
    const today = new Date().toISOString().slice(0, 10);
    const line = (re, qty, unit, units_per) => { const it = item(re); return it ? { name: it.name, qty, unit, inv_item_id: it.id, units_per } : null; };
    await createShipment(db, actor, { vendor: SAMPLE_VENDORS[0].name, expected_date: today, reference: "SAMPLE-1001", note: "Sample delivery: try checking each line.",
      items: [line(/Bourbon/, 6, "bottle", 1), line(/Vodka/, 6, "bottle", 1), line(/Gin/, 4, "bottle", 1), line(/Sweet vermouth/, 2, "bottle", 1)].filter(Boolean) });
    await createShipment(db, actor, { vendor: SAMPLE_VENDORS[2].name, expected_date: today, reference: "SAMPLE-2001", note: "Sample delivery.",
      items: [{ name: "Ground chuck 80/20, 10 lb (sample)", qty: 4, unit: "case" }, { name: "Brioche buns, 12 ct (sample)", qty: 6, unit: "bag" }, { name: "Roma tomatoes, 25 lb (sample)", qty: 1, unit: "case" }, { name: "Heavy cream, 1/2 gal (sample)", qty: 4, unit: "each" }, { name: "Chicken wings, 40 lb (sample)", qty: 2, unit: "case" }] });
    made = 2;
  }
  return { ...(await listVendors(db, { all: true })), shipments_added: made, locations: locs.locations.length };
}
