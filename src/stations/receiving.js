// Receiving: the owner or a manager enters an expected delivery; on arrival the manager checks off each line,
// marks short / damaged / substituted with the good qty received and a note or photo, then completes it.
import { HttpError } from "../lib/http.js";
import { cleanStr, savePhoto } from "./core.js";
import { receiveIntoInventory } from "./inventory.js";

const STATUSES = ["ok", "short", "damaged", "substituted"];
const nowIso = () => new Date().toISOString();
const q = (v, name) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 100000) throw new HttpError(400, `${name} must be 0 or more.`); return Math.round(n * 100) / 100; };

export async function createShipment(db, actor, body) {
  const vendor = cleanStr(body.vendor, 80);
  if (!vendor) throw new HttpError(400, "Who is the delivery from?");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.expected_date || ""))) throw new HttpError(400, "Pick the expected delivery date.");
  const items = (Array.isArray(body.items) ? body.items : []).filter((i) => i && cleanStr(i.name, 120));
  if (!items.length) throw new HttpError(400, "Add at least one line item.");
  if (items.length > 150) throw new HttpError(400, "Keep it to 150 lines.");
  const r = await db.prepare("INSERT INTO shipments (vendor, expected_date, reference, note, created_by_name) VALUES (?, ?, ?, ?, ?)")
    .bind(vendor, body.expected_date, cleanStr(body.reference, 60), cleanStr(body.note, 300), actor.name).run();
  const id = r.meta.last_row_id;
  await db.batch(items.map((i, n) => db.prepare("INSERT INTO shipment_items (shipment_id, position, name, qty_expected, unit, inv_item_id, units_per) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, n, cleanStr(i.name, 120), q(i.qty, "Quantity"), cleanStr(i.unit, 20) || "ea", Number.isInteger(+i.inv_item_id) && +i.inv_item_id > 0 ? +i.inv_item_id : null, i.units_per ? q(i.units_per, "Units per") || 1 : 1)));
  return shipmentDetail(db, id);
}

export async function listShipments(db) {
  const rows = (await db.prepare(
    `SELECT s.*, (SELECT COUNT(*) FROM shipment_items i WHERE i.shipment_id = s.id) AS lines,
            (SELECT COUNT(*) FROM shipment_items i WHERE i.shipment_id = s.id AND i.status != 'pending') AS checked,
            (SELECT COUNT(*) FROM shipment_items i WHERE i.shipment_id = s.id AND i.status IN ('short','damaged','substituted')) AS issues
       FROM shipments s ORDER BY CASE s.status WHEN 'receiving' THEN 0 WHEN 'expected' THEN 1 ELSE 2 END, CASE WHEN s.status IN ('expected','receiving') THEN s.expected_date END, s.completed_at DESC, s.id DESC LIMIT 150`
  ).all()).results;
  return { open: rows.filter((r) => r.status === "expected" || r.status === "receiving"), history: rows.filter((r) => r.status === "received" || r.status === "canceled") };
}

export async function shipmentDetail(db, id) {
  const s = await db.prepare("SELECT * FROM shipments WHERE id = ?").bind(+id).first();
  if (!s) throw new HttpError(404, "That delivery isn't here.");
  const items = (await db.prepare("SELECT * FROM shipment_items WHERE shipment_id = ? ORDER BY position, id").bind(s.id).all()).results;
  return { shipment: s, items };
}

async function openShipment(db, id) {
  const s = await db.prepare("SELECT * FROM shipments WHERE id = ?").bind(+id).first();
  if (!s) throw new HttpError(404, "That delivery isn't here.");
  if (s.status === "received" || s.status === "canceled") throw new HttpError(409, "That delivery is already closed.");
  return s;
}

export async function checkLine(db, actor, shipmentId, itemId, body) {
  const s = await openShipment(db, shipmentId);
  const it = await db.prepare("SELECT * FROM shipment_items WHERE id = ? AND shipment_id = ?").bind(+itemId, s.id).first();
  if (!it) throw new HttpError(404, "That line isn't on this delivery.");
  if (body.undo) {
    await db.prepare("UPDATE shipment_items SET status = 'pending', qty_received = NULL, substitute_name = NULL, note = NULL, checked_by_name = NULL, checked_at = NULL WHERE id = ?").bind(it.id).run();
    return shipmentDetail(db, s.id);
  }
  const status = STATUSES.includes(body.status) ? body.status : null;
  if (!status) throw new HttpError(400, "Mark it OK, short, damaged or substituted.");
  const received = status === "ok" && (body.qty_received === undefined || body.qty_received === null || body.qty_received === "") ? it.qty_expected : q(body.qty_received, "Received qty");
  if (status === "short" && received >= it.qty_expected) throw new HttpError(400, "Short means less arrived than expected. Enter how many came.");
  const sub = status === "substituted" ? cleanStr(body.substitute_name, 120) : null;
  if (status === "substituted" && !sub) throw new HttpError(400, "What came instead?");
  const note = cleanStr(body.note, 300);
  if ((status === "damaged" || status === "substituted") && !note && !body.photo) throw new HttpError(400, "Add a note or a photo so the vendor credit is easy.");
  const photoId = body.photo ? await savePhoto(db, body.photo, "receiving", actor.name) : it.photo_id;
  await db.batch([
    db.prepare("UPDATE shipment_items SET status = ?, qty_received = ?, substitute_name = ?, note = ?, photo_id = ?, checked_by_name = ?, checked_at = ? WHERE id = ?").bind(status, received, sub, note, photoId, actor.name, nowIso(), it.id),
    db.prepare("UPDATE shipments SET status = 'receiving', started_at = COALESCE(started_at, ?) WHERE id = ?").bind(nowIso(), s.id)
  ]);
  return shipmentDetail(db, s.id);
}

export async function completeShipment(db, actor, id, body = {}) {
  const s = await openShipment(db, id);
  const pending = (await db.prepare("SELECT COUNT(*) AS n FROM shipment_items WHERE shipment_id = ? AND status = 'pending'").bind(s.id).first()).n;
  if (pending) throw new HttpError(409, `${pending} line${pending === 1 ? " isn't" : "s aren't"} checked yet. Check every line, or mark missing ones short with 0.`);
  await db.prepare("UPDATE shipments SET status = 'received', completed_at = ?, received_by_id = ?, received_by_name = ?, completion_note = ? WHERE id = ?")
    .bind(nowIso(), actor.id > 0 ? actor.id : null, actor.name, cleanStr(body.note, 300), s.id).run();
  const moved = await receiveIntoInventory(db, s.id, actor.name);
  return { ...(await shipmentDetail(db, s.id)), inventory_lines: moved };
}

export async function cancelShipment(db, actor, id) {
  const s = await openShipment(db, id);
  await db.prepare("UPDATE shipments SET status = 'canceled', completed_at = ?, received_by_name = ? WHERE id = ?").bind(nowIso(), actor.name, s.id).run();
  return shipmentDetail(db, s.id);
}
