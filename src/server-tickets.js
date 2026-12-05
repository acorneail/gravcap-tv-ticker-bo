// "My open tickets" for servers' phones. STRICTLY READ-ONLY: every route here is a GET, except one admin-only POST that
// links an app login to a Square team member. Ticking items, Ready and Picked up stay on the mounted iPads.
import { HttpError, json, readJson } from "./lib/http.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { groupsOf } from "./recipes.js";
import { refreshOrders, kitchenSettings } from "./kitchen.js";

const STALE_OPEN_HOURS = 14;
const STALE_READY_HOURS = 8;

const iso = (ms) => new Date(ms).toISOString();

/** What the phone shows for each ticket: Cooking, Partly ready x/y, or Ready. */
export function phoneStage(status, done, total) {
  if (status === "ready") return { stage: "ready", label: "Ready" };
  // Every item is checked but the cook hasn't pressed Ready yet: not ready to carry out, so say so.
  if (total > 0 && done === total) return { stage: "partial", label: "Almost ready" };
  if (done > 0) return { stage: "partial", label: `Partly ready ${done}/${total}` };
  return { stage: "cooking", label: "Cooking" };
}

async function isServer(db, user) { return (await groupsOf(db, user.id)).includes("server"); }

export async function ticketsAccess(env, user) {
  const admin = user.role === "admin";
  return { allowed: admin || (await isServer(env.DB, user)), admin };
}

async function serverUsers(db) {
  return (await db.prepare(
    `SELECT u.id, u.name, u.square_team_member_id AS team_member_id, tm.name AS team_member_name,
            (SELECT COUNT(*) FROM kitchen_tickets k WHERE k.server_team_member_id = u.square_team_member_id AND k.status IN ('open','ready')) AS open_count
       FROM users u JOIN user_groups g ON g.user_id = u.id AND g.group_name = 'server'
       LEFT JOIN team_members tm ON tm.id = u.square_team_member_id
      WHERE u.disabled = 0 ORDER BY u.name`
  ).all()).results;
}

export async function myTickets(env, user, { forUserId } = {}) {
  const db = env.DB;
  const { allowed, admin } = await ticketsAccess(env, user);
  if (!allowed) throw new HttpError(403, "This screen is for servers. Ask a manager to add you to the Server group.");
  // Who are we looking at? A server sees only their own. A manager can look at any server.
  let target = user;
  if (forUserId !== undefined && forUserId !== null && forUserId !== "") {
    if (!admin && Number(forUserId) !== user.id) throw new HttpError(403, "You can only see your own tickets.");
    target = await db.prepare("SELECT id, name, square_team_member_id FROM users WHERE id = ? AND disabled = 0").bind(Number(forUserId)).first();
    if (!target) throw new HttpError(404, "That person isn't here.");
  } else if (admin && !(await isServer(db, user))) {
    target = null; // a manager who isn't a server: show the picker only
  }
  const src = await refreshOrders(env);
  const s = await kitchenSettings(db);
  const out = { now: new Date().toISOString(), mode: src.mode, example: src.example, poll_error: src.poll_error || null, warn_min: s.warn_min, late_min: s.late_min, admin, read_only: true, viewing: null, linked: false, tickets: [] };
  if (admin) out.servers = await serverUsers(db);
  if (!target) return out;
  const tm = target.square_team_member_id || null;
  const row = tm ? await db.prepare("SELECT name FROM team_members WHERE id = ?").bind(tm).first() : null;
  out.viewing = { id: target.id, name: target.name, team_member_id: tm, team_member_name: row ? row.name : null, self: target.id === user.id };
  out.linked = !!tm;
  if (!tm) return out;

  const now = Date.now();
  const openSince = iso(now - STALE_OPEN_HOURS * 3600000), readySince = iso(now - STALE_READY_HOURS * 3600000);
  const tickets = (await db.prepare(
    `SELECT * FROM kitchen_tickets WHERE server_team_member_id = ?
        AND ((status = 'open' AND placed_at >= ?) OR (status = 'ready' AND ready_at >= ?)) ORDER BY placed_at ASC, order_id ASC`
  ).bind(tm, openSince, readySince).all()).results;
  if (!tickets.length) return out;
  const ids = tickets.map((t) => t.order_id);
  const items = (await db.prepare(
    `SELECT * FROM kitchen_ticket_items WHERE order_id IN (${ids.map(() => "?").join(",")}) ORDER BY order_id, position`
  ).bind(...ids).all()).results;
  const by = new Map();
  for (const i of items) { if (!by.has(i.order_id)) by.set(i.order_id, []); by.get(i.order_id).push(i); }
  out.tickets = tickets.map((t) => {
    const its = by.get(t.order_id) || [];
    const done = its.filter((i) => i.done_at).length;
    return {
      id: t.order_id, order_no: t.order_no, customer_no: t.customer_no, customer_name: t.customer_name, table: t.table_label,
      placed_at: t.placed_at, ready_at: t.ready_at, example: !!t.is_example,
      done, total: its.length, ...phoneStage(t.status, done, its.length),
      items: its.map((i) => ({ uid: i.uid, name: i.name, variation: i.variation, quantity: i.quantity, note: i.note, modifiers: JSON.parse(i.modifiers || "[]"), done: !!i.done_at }))
    };
  });
  return out;
}

// ---------------- admin: which app login is which Square team member ----------------
export async function serverLinks(db) {
  const users = (await db.prepare(
    `SELECT u.id, u.name, u.email, u.role, u.square_team_member_id AS team_member_id, tm.name AS team_member_name,
            (SELECT group_concat(group_name) FROM user_groups g WHERE g.user_id = u.id) AS groups
       FROM users u LEFT JOIN team_members tm ON tm.id = u.square_team_member_id WHERE u.disabled = 0 ORDER BY u.name`
  ).all()).results.map((u) => ({ ...u, groups: u.groups ? u.groups.split(",").sort() : [] }));
  const team = (await db.prepare("SELECT id, name, job_title, is_example FROM team_members WHERE status = 'ACTIVE' ORDER BY name").all()).results
    .map((t) => ({ ...t, is_example: !!t.is_example }));
  return { users, team_members: team };
}

export async function linkUser(env, admin, userId, body, { ip } = {}) {
  const db = env.DB;
  const u = await db.prepare("SELECT id, name, email FROM users WHERE id = ? AND disabled = 0").bind(Number(userId)).first();
  if (!u) throw new HttpError(404, "That login isn't here.");
  const tmId = body.team_member_id ? String(body.team_member_id) : null;
  let tm = null;
  if (tmId) {
    tm = await db.prepare("SELECT id, name FROM team_members WHERE id = ?").bind(tmId).first();
    if (!tm) throw new HttpError(400, "That Square team member isn't in the list. Sync Square first.");
    const other = await db.prepare("SELECT name FROM users WHERE square_team_member_id = ? AND id != ? AND disabled = 0").bind(tmId, u.id).first();
    if (other) throw new HttpError(409, `${tm.name} is already linked to ${other.name}'s login. Unlink that one first.`);
  }
  await db.prepare("UPDATE users SET square_team_member_id = ? WHERE id = ?").bind(tmId, u.id).run();
  await writeAudit(db, { actor: admin, action: tmId ? "square_link" : "square_unlink", target: u, detail: tmId ? `Linked to Square team member ${tm.name}` : "Removed the Square team member link", ip });
  return { ok: true, team_member_id: tmId, team_member_name: tm ? tm.name : null };
}

export function registerServerTicketRoutes(route) {
  route("GET", "/api/my-tickets/access", "any", async ({ env, user }) => json(await ticketsAccess(env, user)));
  route("GET", "/api/my-tickets", "any", async ({ env, user, url }) => json(await myTickets(env, user, { forUserId: url.searchParams.get("user") })));
  route("GET", "/api/server-links", "admin", async ({ env }) => json(await serverLinks(env.DB)));
  route("POST", "/api/server-links/:id", "admin", async ({ env, user, params, request }) => json(await linkUser(env, user, params.id, await readJson(request), { ip: clientIp(request) })));
}
