// Manager edits to the schedule: add, edit and remove shifts, with an audit trail.
// Square rules (same idea as approved schedule requests):
//   example shift            -> changed in this app only (labelled example)
//   Square connected + writes -> written to Square, then saved here
//   anything else            -> saved here and marked "Update in Square" until the manager does it
import { HttpError } from "./lib/http.js";
import { dateInTz, zonedToUtcIso, addDays, DEFAULT_TZ } from "./lib/time.js";
import { squareConfig, squareCanWriteSchedule, squareCreateShift, squareChangeShift } from "./integrations/square.js";
import { randomToken } from "./lib/crypto.js";

function tz(env) { return env.BUSINESS_TZ || DEFAULT_TZ; }
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Validate manager input. Pure: no database. Times are wall-clock in the business timezone. */
export function validateShiftInput(body, { teamIds, timezone = DEFAULT_TZ }) {
  const teamMemberId = String(body.team_member_id || "");
  if (!teamMemberId || !teamIds.includes(teamMemberId)) throw new HttpError(400, "Pick an employee from the list.");
  const date = String(body.date || "");
  if (!DATE.test(date) || Number.isNaN(Date.parse(date + "T12:00:00Z")) || new Date(date + "T12:00:00Z").toISOString().slice(0, 10) !== date) {
    throw new HttpError(400, "Pick a valid day.");
  }
  const year = +date.slice(0, 4);
  if (year < 2020 || year > 2100) throw new HttpError(400, "Pick a valid day.");
  if (!HHMM.test(body.start || "") || !HHMM.test(body.end || "")) throw new HttpError(400, "Enter a start and end time.");
  if (body.start === body.end) throw new HttpError(400, "The end time can't be the same as the start time.");
  const start = zonedToUtcIso(date, body.start, timezone);
  let end = zonedToUtcIso(date, body.end, timezone);
  if (end <= start) end = zonedToUtcIso(addDays(date, 1), body.end, timezone); // overnight
  if (new Date(end) - new Date(start) > 16 * 3600000) throw new HttpError(400, "A shift can't be longer than 16 hours.");
  const clean = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);
  return {
    team_member_id: teamMemberId, start_at: start, end_at: end,
    job_title: clean(body.job_title, 60), note: clean(body.note, 300)
  };
}

function fmtT(iso, timezone) { return new Date(iso).toLocaleTimeString("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }); }
function fmtD(iso, timezone) { return new Date(iso).toLocaleDateString("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric" }); }
export function fmtRange(s, e, timezone = DEFAULT_TZ) { return `${fmtT(s, timezone)}–${fmtT(e, timezone)}`; }

/** Plain-English summary of what changed, for the audit trail. Pure. */
export function describeChange(before, after, names = {}, timezone = DEFAULT_TZ) {
  const parts = [];
  if (before.team_member_id !== after.team_member_id) parts.push(`employee ${names[before.team_member_id] || before.team_member_id} → ${names[after.team_member_id] || after.team_member_id}`);
  if (dateInTz(new Date(before.start_at), timezone) !== dateInTz(new Date(after.start_at), timezone)) {
    parts.push(`day ${fmtD(before.start_at, timezone)} → ${fmtD(after.start_at, timezone)}`);
  }
  if (before.start_at !== after.start_at || before.end_at !== after.end_at) {
    parts.push(`hours ${fmtRange(before.start_at, before.end_at, timezone)} → ${fmtRange(after.start_at, after.end_at, timezone)}`);
  }
  if ((before.job_title || null) !== (after.job_title || null)) parts.push(`role ${before.job_title || "none"} → ${after.job_title || "none"}`);
  if ((before.note || null) !== (after.note || null)) parts.push("note changed");
  return parts.length ? `Changed ${parts.join("; ")}` : "";
}

async function teamInfo(env) {
  const rows = (await env.DB.prepare("SELECT id, name, is_example FROM team_members WHERE status = 'ACTIVE'").all()).results;
  return { ids: rows.map((r) => r.id), names: Object.fromEntries(rows.map((r) => [r.id, r.name])), example: Object.fromEntries(rows.map((r) => [r.id, !!r.is_example])) };
}

const snap = (s) => ({ team_member_id: s.team_member_id, start_at: s.start_at, end_at: s.end_at, job_title: s.job_title || null, note: s.note || null });

function auditStmt(env, admin, shiftId, action, summary, before, after, squareResult, isExample) {
  return env.DB.prepare(
    "INSERT INTO shift_audit (shift_id, action, user_id, user_name, summary, before_json, after_json, square_result, is_example) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(shiftId, action, admin.id ?? null, admin.name || admin.email || "Manager", summary, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, squareResult || null, isExample ? 1 : 0);
}

/** Cancel an employee's pending change requests when the manager has changed the shift under them. */
function cancelStaleRequests(env, shiftId, note) {
  return env.DB.prepare(
    "UPDATE schedule_requests SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now'), admin_note = ? WHERE shift_id = ? AND status = 'pending'"
  ).bind(note, shiftId);
}

async function overlapWarning(env, shift, names, timezone, ignoreId) {
  const o = await env.DB.prepare(
    "SELECT start_at, end_at FROM shifts WHERE team_member_id = ? AND id != ? AND status != 'REMOVED' AND start_at < ? AND end_at > ? LIMIT 1"
  ).bind(shift.team_member_id, ignoreId || "", shift.end_at, shift.start_at).first();
  return o ? `${names[shift.team_member_id] || "This employee"} already has a shift ${fmtRange(o.start_at, o.end_at, timezone)} that overlaps.` : null;
}

/** Decide where the change goes. */
export function squarePath(env, { isExample }) {
  if (isExample || !squareConfig(env).configured) return isExample ? "example" : "manual";
  return squareCanWriteSchedule(env) ? "write" : "manual";
}

export async function addShift(env, admin, body, fetchImpl = fetch) {
  const timezone = tz(env);
  const team = await teamInfo(env);
  const v = validateShiftInput(body, { teamIds: team.ids, timezone });
  const isExample = team.example[v.team_member_id];
  const path = squarePath(env, { isExample });
  let id = `app-${randomToken(9)}`;
  let pending = null;
  let result = null;
  let locationId = null;
  if (path === "example") result = "Example schedule changed in this app only.";
  else if (path === "write") {
    try {
      const made = await squareCreateShift(env, v, `gravcap-add-${id}`, fetchImpl);
      id = made.id; locationId = made.location_id; result = "Added and published in Square";
    } catch (e) { pending = "add"; result = `Square update failed: ${e.message}`; }
  } else { pending = "add"; result = "Saved here. Add this shift in Square Team too."; }
  const warning = await overlapWarning(env, v, team.names, timezone, id);
  const summary = `Added ${team.names[v.team_member_id]} ${fmtD(v.start_at, timezone)} ${fmtRange(v.start_at, v.end_at, timezone)}${v.job_title ? ` (${v.job_title})` : ""}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO shifts (id, team_member_id, location_id, job_title, start_at, end_at, status, is_example, note, pending_square, edited_by, edited_by_name, edited_at, square_result)
       VALUES (?, ?, ?, ?, ?, ?, 'PUBLISHED', ?, ?, ?, ?, ?, datetime('now'), ?)`
    ).bind(id, v.team_member_id, locationId, v.job_title, v.start_at, v.end_at, isExample ? 1 : 0, v.note, pending, admin.id ?? null, admin.name || "Manager", result),
    auditStmt(env, admin, id, "add", summary, null, snap({ ...v }), result, isExample)
  ]);
  return { id, pending_square: pending, square_result: result, warning };
}

async function getShift(env, id) {
  const s = await env.DB.prepare("SELECT * FROM shifts WHERE id = ? AND status != 'REMOVED'").bind(String(id)).first();
  if (!s) throw new HttpError(404, "That shift wasn't found. It may have been removed.");
  return s;
}

export async function editShift(env, admin, id, body, fetchImpl = fetch) {
  const timezone = tz(env);
  const before = await getShift(env, id);
  const team = await teamInfo(env);
  const v = validateShiftInput(body, { teamIds: team.ids, timezone });
  const summary = describeChange(snap(before), snap(v), team.names, timezone);
  if (!summary) throw new HttpError(400, "Nothing was changed.");
  const isExample = !!before.is_example;
  if (isExample && !team.example[v.team_member_id]) throw new HttpError(400, "Example shifts can only be given to example staff.");
  const path = squarePath(env, { isExample });
  let pending = before.pending_square || null;
  let result = null;
  let newId = before.id;
  if (path === "example") result = "Example schedule changed in this app only.";
  else if (path === "write") {
    try {
      if (before.pending_square === "add") {
        const made = await squareCreateShift(env, { ...v, location_id: before.location_id }, `gravcap-add-${before.id}`, fetchImpl);
        newId = made.id;
      } else {
        await squareChangeShift(env, before.id, v, { key: `gravcap-edit-${before.id}-${Date.now()}` }, fetchImpl);
      }
      pending = null; result = "Updated and published in Square";
    } catch (e) { pending = before.pending_square || "edit"; result = `Square update failed: ${e.message}`; }
  } else { pending = before.pending_square === "add" ? "add" : "edit"; result = "Saved here. Make the same change in Square Team."; }
  const warning = await overlapWarning(env, v, team.names, timezone, before.id);
  const stmts = [
    env.DB.prepare(
      `UPDATE shifts SET team_member_id = ?, start_at = ?, end_at = ?, job_title = ?, note = ?, pending_square = ?, edited_by = ?, edited_by_name = ?, edited_at = datetime('now'), square_result = ?
        WHERE id = ?`
    ).bind(v.team_member_id, v.start_at, v.end_at, v.job_title, v.note, pending, admin.id ?? null, admin.name || "Manager", result, before.id),
    auditStmt(env, admin, before.id, "edit", summary, snap(before), snap(v), result, isExample)
  ];
  if (v.team_member_id !== before.team_member_id || v.start_at !== before.start_at || v.end_at !== before.end_at) {
    stmts.push(cancelStaleRequests(env, before.id, "Your manager changed this shift, so this request was closed."));
  }
  if (newId !== before.id) {
    stmts.push(env.DB.prepare("UPDATE shifts SET id = ? WHERE id = ?").bind(newId, before.id));
    stmts.push(env.DB.prepare("UPDATE shift_audit SET shift_id = ? WHERE shift_id = ?").bind(newId, before.id));
  }
  await env.DB.batch(stmts);
  return { id: newId, pending_square: pending, square_result: result, warning };
}

export async function removeShift(env, admin, id, fetchImpl = fetch) {
  const timezone = tz(env);
  const before = await getShift(env, id);
  const team = await teamInfo(env);
  const isExample = !!before.is_example;
  const path = squarePath(env, { isExample });
  const summary = `Removed ${team.names[before.team_member_id] || "shift"} ${fmtD(before.start_at, timezone)} ${fmtRange(before.start_at, before.end_at, timezone)}`;
  let hard = false;
  let result = null;
  if (path === "example") { hard = true; result = "Example shift removed from this app."; }
  else if (before.pending_square === "add") { hard = true; result = "Removed. It was never added to Square."; }
  else if (path === "write") {
    try { await squareChangeShift(env, before.id, null, { remove: true, key: `gravcap-del-${before.id}` }, fetchImpl); hard = true; result = "Removed and published in Square"; }
    catch (e) { result = `Square update failed: ${e.message}`; }
  } else result = "Removed here. Remove it in Square Team too.";
  const stmts = [
    hard
      ? env.DB.prepare("DELETE FROM shifts WHERE id = ?").bind(before.id)
      : env.DB.prepare("UPDATE shifts SET status = 'REMOVED', pending_square = 'remove', edited_by = ?, edited_by_name = ?, edited_at = datetime('now'), square_result = ? WHERE id = ?")
          .bind(admin.id ?? null, admin.name || "Manager", result, before.id),
    auditStmt(env, admin, before.id, "remove", summary, snap(before), null, result, isExample),
    cancelStaleRequests(env, before.id, "Your manager removed this shift, so this request was closed.")
  ];
  await env.DB.batch(stmts);
  return { id: before.id, removed: true, pending_square: hard ? null : "remove", square_result: result };
}

/** Manager says "I made this change in Square". Clears the marker. */
export async function markSquareDone(env, admin, id) {
  const s = await env.DB.prepare("SELECT * FROM shifts WHERE id = ?").bind(String(id)).first();
  if (!s || !s.pending_square) throw new HttpError(404, "That shift doesn't need a Square update.");
  const team = await teamInfo(env);
  const msg = `Marked as updated in Square by ${admin.name || "a manager"}`;
  const stmts = [
    s.pending_square === "remove"
      ? env.DB.prepare("DELETE FROM shifts WHERE id = ?").bind(s.id)
      : env.DB.prepare("UPDATE shifts SET pending_square = NULL, square_result = ? WHERE id = ?").bind(msg, s.id),
    auditStmt(env, admin, s.id, "square_done", `Marked done in Square: ${s.pending_square} ${team.names[s.team_member_id] || ""}`.trim(), null, null, msg, !!s.is_example)
  ];
  await env.DB.batch(stmts);
  return { ok: true };
}

export async function shiftHistory(env, id) {
  return (await env.DB.prepare("SELECT action, user_name, summary, square_result, at FROM shift_audit WHERE shift_id = ? ORDER BY id DESC LIMIT 20").bind(String(id)).all()).results;
}

/** Changes made in the app that still need doing in Square (includes removed shifts). */
export async function listPendingSquare(env) {
  return (await env.DB.prepare(
    `SELECT s.id, s.team_member_id, tm.name AS employee_name, s.start_at, s.end_at, s.job_title, s.pending_square, s.edited_by_name, s.edited_at
       FROM shifts s LEFT JOIN team_members tm ON tm.id = s.team_member_id
      WHERE s.pending_square IS NOT NULL ORDER BY s.start_at LIMIT 100`
  ).all()).results;
}
