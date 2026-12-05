// Shifts, My Schedule and schedule change requests.
import { HttpError } from "./lib/http.js";
import { dateInTz, zonedToUtcIso, addDays, DEFAULT_TZ } from "./lib/time.js";
import { squareConfig, squareCanWriteSchedule, applyScheduleRequest } from "./integrations/square.js";

export const REQUEST_TYPES = ["day_off", "different_hours", "swap"];

function tz(env) { return env.BUSINESS_TZ || DEFAULT_TZ; }

export async function mySchedule(env, user, now = new Date()) {
  if (!user.square_team_member_id) return { linked: false, shifts: [], requests: [], coworkers: [] };
  const nowIso = now.toISOString();
  const until = new Date(now.getTime() + 28 * 86400000).toISOString();
  const shifts = (await env.DB.prepare(
    "SELECT id, start_at, end_at, job_title, note, is_example, edited_at FROM shifts WHERE team_member_id = ? AND status != 'REMOVED' AND end_at >= ? AND start_at <= ? ORDER BY start_at"
  ).bind(user.square_team_member_id, nowIso, until).all()).results;
  const requests = (await env.DB.prepare(
    `SELECT r.*, tm.name AS swap_name FROM schedule_requests r LEFT JOIN team_members tm ON tm.id = r.swap_team_member_id
      WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 50`
  ).bind(user.id).all()).results;
  const coworkers = (await env.DB.prepare(
    "SELECT id, name, job_title FROM team_members WHERE status = 'ACTIVE' AND id != ? ORDER BY name"
  ).bind(user.square_team_member_id).all()).results;
  const member = await env.DB.prepare("SELECT name, job_title, is_example FROM team_members WHERE id = ?").bind(user.square_team_member_id).first();
  return { linked: true, member, shifts, requests, coworkers, timezone: tz(env) };
}

/** Validate and normalise a new request. `shift` is the stored shift row. Pure: easy to test. */
export function validateRequest(body, shift, { teamMemberId, coworkerIds, timezone = DEFAULT_TZ, now = new Date() }) {
  if (!shift || shift.team_member_id !== teamMemberId) throw new HttpError(404, "That shift isn't on your schedule.");
  if (new Date(shift.start_at) <= now) throw new HttpError(400, "That shift has already started.");
  const type = body.request_type;
  if (!REQUEST_TYPES.includes(type)) throw new HttpError(400, "Choose day off, different hours, or swap.");
  const note = body.note == null ? null : String(body.note).trim().slice(0, 500) || null;
  const out = { request_type: type, note, proposed_start_at: null, proposed_end_at: null, swap_team_member_id: null };
  if (type === "different_hours") {
    const re = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!re.test(body.proposed_start || "") || !re.test(body.proposed_end || "")) throw new HttpError(400, "Enter the start and end times you'd like.");
    const day = dateInTz(new Date(shift.start_at), timezone);
    const start = zonedToUtcIso(day, body.proposed_start, timezone);
    let end = zonedToUtcIso(day, body.proposed_end, timezone);
    if (end <= start) end = zonedToUtcIso(addDays(day, 1), body.proposed_end, timezone); // overnight
    if (new Date(end) - new Date(start) > 16 * 3600000) throw new HttpError(400, "A shift can't be longer than 16 hours.");
    if (start === shift.start_at && end === shift.end_at) throw new HttpError(400, "Those are the same hours you're already scheduled.");
    out.proposed_start_at = start;
    out.proposed_end_at = end;
  }
  if (type === "swap") {
    if (!body.swap_team_member_id || body.swap_team_member_id === teamMemberId || !coworkerIds.includes(body.swap_team_member_id)) {
      throw new HttpError(400, "Pick the coworker you'd like to swap with.");
    }
    out.swap_team_member_id = body.swap_team_member_id;
  }
  return out;
}

export async function createRequest(env, user, body) {
  if (!user.square_team_member_id) throw new HttpError(400, "Your login isn't linked to a Square team member yet. Ask your manager.");
  const shift = await env.DB.prepare("SELECT * FROM shifts WHERE id = ? AND status != 'REMOVED'").bind(String(body.shift_id || "")).first();
  const coworkerIds = (await env.DB.prepare("SELECT id FROM team_members WHERE status = 'ACTIVE'").all()).results.map((r) => r.id);
  const v = validateRequest(body, shift, { teamMemberId: user.square_team_member_id, coworkerIds, timezone: tz(env) });
  const dup = await env.DB.prepare("SELECT id FROM schedule_requests WHERE shift_id = ? AND user_id = ? AND status = 'pending'").bind(shift.id, user.id).first();
  if (dup) throw new HttpError(409, "You already have a pending request for this shift. Cancel it first to send a new one.");
  const r = await env.DB.prepare(
    `INSERT INTO schedule_requests (user_id, team_member_id, shift_id, shift_start_at, shift_end_at, request_type, proposed_start_at, proposed_end_at, swap_team_member_id, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(user.id, user.square_team_member_id, shift.id, shift.start_at, shift.end_at, v.request_type, v.proposed_start_at, v.proposed_end_at, v.swap_team_member_id, v.note).run();
  return { id: r.meta.last_row_id };
}

export async function cancelRequest(env, user, id) {
  const r = await env.DB.prepare(
    "UPDATE schedule_requests SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND user_id = ? AND status = 'pending'"
  ).bind(id, user.id).run();
  if (!r.meta.changes) throw new HttpError(400, "Only your pending requests can be cancelled.");
}

export async function listRequests(env, status = "pending") {
  const where = status === "all" ? "" : status === "pending" ? "WHERE r.status = 'pending'" : "WHERE r.status != 'pending'";
  return (await env.DB.prepare(
    `SELECT r.*, u.name AS employee_name, tm.name AS swap_name
       FROM schedule_requests r JOIN users u ON u.id = r.user_id LEFT JOIN team_members tm ON tm.id = r.swap_team_member_id
       ${where} ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.shift_start_at LIMIT 200`
  ).all()).results;
}

export async function pendingCount(env) {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM schedule_requests WHERE status = 'pending'").first()).n;
}

/** Local mirror of the change so the app's schedule matches right away. */
async function applyLocally(env, req) {
  if (req.request_type === "day_off") await env.DB.prepare("DELETE FROM shifts WHERE id = ?").bind(req.shift_id).run();
  else if (req.request_type === "different_hours") await env.DB.prepare("UPDATE shifts SET start_at = ?, end_at = ? WHERE id = ?").bind(req.proposed_start_at, req.proposed_end_at, req.shift_id).run();
  else if (req.request_type === "swap") await env.DB.prepare("UPDATE shifts SET team_member_id = ? WHERE id = ?").bind(req.swap_team_member_id, req.shift_id).run();
}

export async function decideRequest(env, admin, id, { decision, note }, fetchImpl = fetch) {
  const req = await env.DB.prepare("SELECT * FROM schedule_requests WHERE id = ?").bind(id).first();
  if (!req) throw new HttpError(404, "Request not found.");
  if (req.status !== "pending") throw new HttpError(400, "This request was already handled.");
  if (!["approve", "deny"].includes(decision)) throw new HttpError(400, "Choose approve or deny.");
  const adminNote = note == null ? null : String(note).trim().slice(0, 500) || null;
  let status = "denied";
  let squareResult = null;
  if (decision === "approve") {
    const shift = await env.DB.prepare("SELECT is_example FROM shifts WHERE id = ?").bind(req.shift_id).first();
    const cfg = squareConfig(env);
    if (!cfg.configured || shift?.is_example) {
      status = "approved";
      squareResult = "Example schedule updated in this app only (Square not connected).";
      await applyLocally(env, req);
    } else if (squareCanWriteSchedule(env)) {
      try {
        squareResult = await applyScheduleRequest(env, req, fetchImpl);
        status = "approved";
        await applyLocally(env, req);
      } catch (e) {
        status = "approved_update_square";
        squareResult = `Square update failed: ${e.message}`;
      }
    } else {
      status = "approved_update_square";
      squareResult = "Schedule writes to Square are turned off. Change this shift in Square Team.";
    }
  }
  await env.DB.prepare(
    "UPDATE schedule_requests SET status = ?, admin_note = ?, decided_by = ?, decided_at = datetime('now'), updated_at = datetime('now'), square_result = ? WHERE id = ?"
  ).bind(status, adminNote, admin.id, squareResult, id).run();
  return { status, square_result: squareResult };
}
