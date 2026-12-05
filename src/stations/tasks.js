// Task assignments (prep for cooks, side work for servers, inventory counts for managers).
// Each assignment occurs on one day or repeats (daily, or weekly on picked days). An occurrence is done when:
//   side  - the assignee (or a manager) checked it off           (task_completions row: name + time)
//   prep  - checked off, or the assignee finished a batch of that recipe that day
//   count - every shelf in it has a count submitted on/after the due day (whoever counted it is shown)
// A one-off that isn't done stays on the list as overdue until it is.
import { HttpError } from "../lib/http.js";
import { ensurePrepSeeded } from "./prep.js";
import { dateInTz, addDays, weekday, zonedToUtcIso, DEFAULT_TZ } from "../lib/time.js";

const nowIso = () => new Date().toISOString();
const PARTS = { any: "Any time", open: "Opening", mid: "Mid-shift", close: "Closing" };
const DAY = /^\d{4}-\d\d-\d\d$/;

export const SIDE_WORK_SAMPLES = [
  ["Roll silverware, 40 sets (sample)", "Fork, knife, napkin; band and stack in the bus tub.", "server"],
  ["Polish glasses (sample)", "Pints and rocks glasses from the dish rack; check for spots.", "server"],
  ["Restock server station (sample)", "Straws, napkins, check presenters, pens, to-go boxes.", "server"],
  ["Fill and wipe condiments (sample)", "Ketchup, mustard, hot sauce; wipe bottles and caps.", "server"],
  ["Clean and check menus (sample)", "Wipe every menu; pull torn or sticky ones.", "server"],
  ["Marry ketchups (sample)", "Combine half-full bottles; date the tops.", "server"],
  ["Cut lemons and limes (sample)", "Wheels and wedges for the bar; cover and date.", "any"],
  ["Sweep and mop line (sample)", "After the last ticket; degrease under the fryer.", "cook"]
];

export async function ensureSideWorkSeeded(db) {
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM side_work_items").first()).n;
  if (n) return;
  await db.batch(SIDE_WORK_SAMPLES.map(([name, detail, role], i) =>
    db.prepare("INSERT OR IGNORE INTO side_work_items (name, detail, for_role, is_sample, position) VALUES (?, ?, ?, 1, ?)").bind(name, detail, role, i)));
}

export async function listSideWork(db, { all = false } = {}) {
  await ensureSideWorkSeeded(db);
  return { items: (await db.prepare(`SELECT id, name, detail, for_role, is_sample, active FROM side_work_items ${all ? "" : "WHERE active = 1"} ORDER BY active DESC, position, name`).all()).results };
}

export async function saveSideWork(db, id, b) {
  const name = String(b.name || "").trim().slice(0, 80);
  if (!name) throw new HttpError(400, "Name the side work.");
  const detail = String(b.detail || "").trim().slice(0, 240) || null;
  const role = ["server", "cook", "any"].includes(b.for_role) ? b.for_role : "server";
  const sample = /\(sample\)/i.test(name) ? 1 : 0;
  try {
    if (id) {
      const r = await db.prepare("UPDATE side_work_items SET name = ?, detail = ?, for_role = ?, is_sample = ?, active = ? WHERE id = ?").bind(name, detail, role, sample, b.active === false ? 0 : 1, id).run();
      if (!r.meta.changes) throw new HttpError(404, "Not found.");
      return { id };
    }
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM side_work_items").first()).p;
    return { id: (await db.prepare("INSERT INTO side_work_items (name, detail, for_role, is_sample, position) VALUES (?, ?, ?, ?, ?)").bind(name, detail, role, sample, pos).run()).meta.last_row_id };
  } catch (e) {
    if (/UNIQUE/.test(String(e && e.message))) throw new HttpError(409, "There's already side work with that name.");
    throw e;
  }
}

export async function removeSideWork(db, id) {
  const used = (await db.prepare("SELECT COUNT(*) AS n FROM task_assignments WHERE side_work_id = ?").bind(id).first()).n;
  if (used) await db.prepare("UPDATE side_work_items SET active = 0 WHERE id = ?").bind(id).run();   // keep history readable
  else await db.prepare("DELETE FROM side_work_items WHERE id = ?").bind(id).run();
  return { ok: true, kept: !!used };
}

// ---------------- who can be assigned what ----------------
async function people(db) {
  const rows = (await db.prepare(
    `SELECT u.id, u.name, u.role, (SELECT group_concat(g.group_name) FROM user_groups g WHERE g.user_id = u.id) AS groups,
            EXISTS (SELECT 1 FROM station_access a WHERE a.user_id = u.id AND a.station = 'manager') AS mgr
       FROM users u WHERE u.disabled = 0 ORDER BY u.name`
  ).all()).results;
  return rows.map((r) => {
    const g = String(r.groups || "").split(",").filter(Boolean);
    return { id: r.id, name: r.name, groups: g, cook: g.includes("cook"), server: g.includes("server") || g.includes("bartender"), manager: r.role === "admin" || !!r.mgr, owner: r.role === "admin" };
  });
}

export async function assignOptions(db, { owner }) {
  await ensurePrepSeeded(db);
  await ensureSideWorkSeeded(db);
  const all = await people(db);
  const prepItems = (await db.prepare("SELECT id, name, category FROM prep_items WHERE active = 1 ORDER BY category, name").all()).results;
  const locations = (await db.prepare("SELECT id, name, code, kind FROM inv_locations WHERE active = 1 ORDER BY kind, position, name").all()).results;
  return {
    cooks: all.filter((p) => p.cook).map(({ id, name }) => ({ id, name })),
    servers: all.filter((p) => p.server || (!p.cook && !p.manager)).map(({ id, name, groups }) => ({ id, name, groups })),
    managers: owner ? all.filter((p) => p.manager).map(({ id, name, owner: o }) => ({ id, name, owner: o })) : [],
    prep_items: prepItems,
    side_work: (await listSideWork(db)).items,
    locations: owner ? locations : [],
    areas: owner ? countAreas(locations) : [],
    parts: PARTS,
    can_assign_counts: !!owner
  };
}

// Areas offered for a count: every bar shelf, all food storage, and each single shelf.
function countAreas(locs) {
  const bar = locs.filter((l) => l.kind === "bar"), food = locs.filter((l) => l.kind === "food");
  const out = [];
  if (bar.length) out.push({ key: "bar", label: "All bar shelves (liquor, beer, kegs)", ids: bar.map((l) => l.id) });
  const beer = bar.filter((l) => /beer|keg/i.test(l.name)), liquor = bar.filter((l) => !/beer|keg/i.test(l.name));
  if (liquor.length && beer.length) { out.push({ key: "liquor", label: "Liquor (back bar and liquor shelves)", ids: liquor.map((l) => l.id) }); out.push({ key: "beer", label: "Beer and kegs", ids: beer.map((l) => l.id) }); }
  if (food.length) out.push({ key: "food", label: "All food storage (walk-in, line coolers, freezer, dry)", ids: food.map((l) => l.id) });
  for (const l of locs) out.push({ key: "loc" + l.id, label: l.name, ids: [l.id] });
  return out;
}

// ---------------- assigning ----------------
export async function createAssignment(db, user, b, { owner, tz = DEFAULT_TZ }) {
  const kind = b.kind;
  if (!["prep", "side", "count"].includes(kind)) throw new HttpError(400, "Pick prep, side work, or an inventory count.");
  if (kind === "count" && !owner) throw new HttpError(403, "Only the owner assigns inventory counts.");
  const all = await people(db);
  const who = all.find((p) => p.id === +b.assignee_id);
  if (!who) throw new HttpError(400, "Pick who it's for.");
  if (kind === "count" && !who.manager) throw new HttpError(400, "Counts go to a manager (or yourself).");
  if (kind === "prep" && !who.cook && !who.owner) throw new HttpError(400, "Prep goes to a cook.");
  let title, prepId = null, sideId = null, locIds = null;
  if (kind === "prep") {
    const it = await db.prepare("SELECT id, name FROM prep_items WHERE id = ? AND active = 1").bind(+b.prep_item_id).first();
    if (!it) throw new HttpError(400, "Pick a prep recipe.");
    title = it.name; prepId = it.id;
  } else if (kind === "side") {
    if (b.side_work_id) {
      const it = await db.prepare("SELECT id, name FROM side_work_items WHERE id = ? AND active = 1").bind(+b.side_work_id).first();
      if (!it) throw new HttpError(400, "Pick the side work.");
      title = it.name; sideId = it.id;
    } else {
      title = String(b.title || "").trim().slice(0, 80);
      if (!title) throw new HttpError(400, "Pick the side work or type one.");
    }
  } else {
    const ids = [...new Set((Array.isArray(b.location_ids) ? b.location_ids : []).map(Number).filter(Boolean))];
    if (!ids.length) throw new HttpError(400, "Pick the shelves or area to count.");
    const found = (await db.prepare(`SELECT id, name FROM inv_locations WHERE active = 1 AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
    if (found.length !== ids.length) throw new HttpError(400, "One of those shelves is gone.");
    locIds = ids;
    title = String(b.title || "").trim().slice(0, 80) || `Count: ${found.length === 1 ? found[0].name : `${found.length} shelves`}`;
  }
  const start = DAY.test(String(b.start_date || "")) ? b.start_date : null;
  if (!start) throw new HttpError(400, kind === "count" ? "Pick a due date." : "Pick the day.");
  const today = dateInTz(new Date(), tz);
  if (start < addDays(today, -1)) throw new HttpError(400, "That day has already passed.");
  const repeat = kind === "count" ? (["none", "weekly"].includes(b.repeat) ? b.repeat : "none") : (["none", "daily", "weekly"].includes(b.repeat) ? b.repeat : "none");
  let days = null;
  if (repeat === "weekly") {
    const d = [...new Set((Array.isArray(b.repeat_days) ? b.repeat_days : []).map(Number).filter((x) => x >= 0 && x <= 6))].sort();
    days = (d.length ? d : [weekday(start)]).join(",");
  }
  const end = repeat !== "none" && DAY.test(String(b.end_date || "")) ? b.end_date : null;
  if (end && end < start) throw new HttpError(400, "The last day is before the first day.");
  const part = PARTS[b.shift_part] ? b.shift_part : "any";
  const detail = String(b.detail || "").trim().slice(0, 240) || null;
  const id = (await db.prepare(
    `INSERT INTO task_assignments (kind, title, detail, prep_item_id, side_work_id, location_ids, assignee_id, assignee_name, shift_part, start_date, repeat, repeat_days, end_date, assigned_by_id, assigned_by_name, assigned_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(kind, title, detail, prepId, sideId, locIds ? JSON.stringify(locIds) : null, who.id, who.name, part, start, repeat, days, end, user.id || null, user.name, nowIso()).run()).meta.last_row_id;
  return { id };
}

export async function removeAssignment(db, user, id, { owner }) {
  const a = await db.prepare("SELECT id, kind FROM task_assignments WHERE id = ? AND active = 1").bind(id).first();
  if (!a) throw new HttpError(404, "That task is already gone.");
  if (a.kind === "count" && !owner) throw new HttpError(403, "Only the owner changes count assignments.");
  await db.prepare("UPDATE task_assignments SET active = 0, removed_by_name = ?, removed_at = ? WHERE id = ?").bind(user.name, nowIso(), id).run();
  return { ok: true };
}

// ---------------- occurrences and status ----------------
export function occursOn(a, d) {
  if (d < a.start_date || (a.end_date && d > a.end_date)) return false;
  if (a.repeat === "none") return d === a.start_date;
  if (a.repeat === "daily") return true;
  return String(a.repeat_days || "").split(",").map(Number).includes(weekday(d));
}

function describeRepeat(a) {
  if (a.repeat === "daily") return `Every day${a.end_date ? ` until ${a.end_date}` : ""}`;
  if (a.repeat === "weekly") return `Every ${String(a.repeat_days || "").split(",").map((x) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][+x]).join(", ")}${a.end_date ? ` until ${a.end_date}` : ""}`;
  return "One time";
}

/** Today's (or one day's) task list with status. userId limits it to one assignee. */
export async function taskList(db, { date, userId = null, tz = DEFAULT_TZ } = {}) {
  const today = dateInTz(new Date(), tz);
  const day = DAY.test(String(date || "")) ? date : today;
  const rows = (await db.prepare(`SELECT * FROM task_assignments WHERE active = 1 ${userId ? "AND assignee_id = ?" : ""} ORDER BY assignee_name, shift_part, title`).bind(...(userId ? [userId] : [])).all()).results;
  const occ = [];
  for (const a of rows) {
    if (occursOn(a, day)) occ.push({ a, for_date: day });
    else if (a.repeat === "none" && a.start_date < day && day === today) occ.push({ a, for_date: a.start_date, carried: true });   // undone one-offs carry to today
  }
  const out = [];
  for (const { a, for_date, carried } of occ) {
    const t = { id: a.id, kind: a.kind, title: a.title, detail: a.detail, assignee_id: a.assignee_id, assignee_name: a.assignee_name, shift_part: a.shift_part, shift_label: PARTS[a.shift_part],
      for_date, due_date: a.repeat === "none" ? a.start_date : for_date, repeat: a.repeat, repeat_label: describeRepeat(a), assigned_by: a.assigned_by_name, assigned_at: a.assigned_at,
      prep_item_id: a.prep_item_id, done: false, done_by: null, done_at: null, how: null };
    const c = await db.prepare("SELECT done_by_name, done_at, station, note FROM task_completions WHERE assignment_id = ? AND for_date = ?").bind(a.id, for_date).first();
    if (c) Object.assign(t, { done: true, done_by: c.done_by_name, done_at: c.done_at, how: c.station === "phone" ? "checked off on their phone" : c.station === "prep" ? "checked off at the Prep iPad" : `checked off${c.station ? ` (${c.station})` : ""}`, note: c.note });
    const from = zonedToUtcIso(for_date, "00:00", tz), to = zonedToUtcIso(addDays(for_date, carried ? 3650 : 1), "00:00", tz);
    if (a.kind === "prep" && !t.done && a.prep_item_id) {
      const bt = await db.prepare(
        `SELECT batch_no, completed_at, completed_by_name FROM prep_batches WHERE item_id = ? AND completed_at >= ? AND completed_at < ? AND (started_by_id = ? OR completed_by_name = ?) ORDER BY completed_at LIMIT 1`
      ).bind(a.prep_item_id, from, to, a.assignee_id, a.assignee_name).first();
      if (bt) Object.assign(t, { done: true, done_by: bt.completed_by_name, done_at: bt.completed_at, how: `finished batch ${bt.batch_no}` });
    }
    if (a.kind === "count") {
      const ids = JSON.parse(a.location_ids || "[]");
      const shelves = [];
      for (const id of ids) {
        const l = await db.prepare("SELECT id, name, code, kind FROM inv_locations WHERE id = ?").bind(id).first();
        if (!l) continue;
        const cnt = await db.prepare("SELECT id, counted_by_name, submitted_at FROM inv_counts WHERE location_id = ? AND submitted_at >= ? AND submitted_at < ? ORDER BY submitted_at LIMIT 1").bind(id, from, to).first();
        shelves.push({ id: l.id, name: l.name, code: l.code, kind: l.kind, counted: !!cnt, count_id: cnt ? cnt.id : null, counted_by: cnt ? cnt.counted_by_name : null, counted_at: cnt ? cnt.submitted_at : null });
      }
      t.shelves = shelves;
      t.progress = { done: shelves.filter((s) => s.counted).length, total: shelves.length };
      if (shelves.length && t.progress.done === shelves.length) {
        const last = shelves.reduce((x, s) => (s.counted_at > x.counted_at ? s : x));
        Object.assign(t, { done: true, done_by: [...new Set(shelves.map((s) => s.counted_by))].join(", "), done_at: last.counted_at, how: `all ${shelves.length} shel${shelves.length === 1 ? "f" : "ves"} counted` });
      }
    }
    t.status = t.done ? "done" : t.due_date < today ? "overdue" : "open";
    out.push(t);
  }
  const order = { overdue: 0, open: 1, done: 2 };
  out.sort((x, y) => order[x.status] - order[y.status] || x.assignee_name.localeCompare(y.assignee_name) || Object.keys(PARTS).indexOf(x.shift_part) - Object.keys(PARTS).indexOf(y.shift_part));
  return resummarize({ date: day, today, tasks: out });
}

/** Upcoming and recent assignments (what's set up), for the owner/manager list. */
export async function assignmentList(db, { owner }) {
  const rows = (await db.prepare(`SELECT id, kind, title, detail, assignee_name, shift_part, start_date, repeat, repeat_days, end_date, assigned_by_name, assigned_at FROM task_assignments WHERE active = 1 ${owner ? "" : "AND kind != 'count'"} ORDER BY start_date DESC, id DESC LIMIT 200`).all()).results;
  return { assignments: rows.map((a) => ({ ...a, shift_label: PARTS[a.shift_part], repeat_label: describeRepeat(a) })) };
}

/** Check off (or undo) one occurrence. Assignees check their own; managers/owners may check anyone's. */
export async function markDone(db, id, b, actor, { manager = false, tz = DEFAULT_TZ } = {}) {
  const a = await db.prepare("SELECT * FROM task_assignments WHERE id = ? AND active = 1").bind(id).first();
  if (!a) throw new HttpError(404, "That task was removed.");
  if (!manager && a.assignee_id !== actor.id) throw new HttpError(403, "That task is on someone else's list.");
  if (a.kind === "count") throw new HttpError(409, "Counts finish themselves when every shelf is counted.");
  const today = dateInTz(new Date(), tz);
  const forDate = DAY.test(String(b.for_date || "")) ? b.for_date : today;
  if (!occursOn(a, forDate)) throw new HttpError(400, "That task isn't on that day.");
  if (forDate > today) throw new HttpError(400, "That's a future day.");
  if (b.undo) {
    await db.prepare("DELETE FROM task_completions WHERE assignment_id = ? AND for_date = ?").bind(id, forDate).run();
    return { ok: true, done: false };
  }
  const note = String(b.note || "").trim().slice(0, 240) || null;
  await db.prepare("INSERT OR IGNORE INTO task_completions (assignment_id, for_date, done_by_id, done_by_name, done_at, station, note) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, forDate, actor.id || null, actor.name, nowIso(), actor.station || null, note).run();
  return { ok: true, done: true };
}

export function resummarize(r) {
  r.summary = { total: r.tasks.length, done: r.tasks.filter((t) => t.done).length, overdue: r.tasks.filter((t) => t.status === "overdue").length };
  return r;
}
