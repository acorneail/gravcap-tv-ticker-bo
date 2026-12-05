// Batch tracking: the New Batch form, a pinned step-by-step checklist, ticks with who/when, and the batch list.
// Brewers and managers only (the brewing book). Everything is audited in recipe_audit.
import { HttpError, json, readJson } from "./lib/http.js";
import { requireBook, requireAdmin, cleanText, parse, recipeRow, audit } from "./recipes.js";
import { withStepVideos } from "./watch-videos.js";

const TZ = "America/New_York";

/** Calendar date (YYYY-MM-DD) in Eastern time, not UTC. */
export function newYorkDate(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function brewDate(v) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return newYorkDate();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const t = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!m || t.getUTCFullYear() !== +m[1] || t.getUTCMonth() !== +m[2] - 1 || t.getUTCDate() !== +m[3] || +m[1] < 2000 || +m[1] > 2100) {
    throw new HttpError(400, "Brew date must be a real date.");
  }
  return s;
}

function formStarted(v) {
  const t = typeof v === "string" ? new Date(v) : null;
  const now = Date.now();
  return t && !Number.isNaN(t.getTime()) && t.getTime() <= now + 5 * 60000 ? t.toISOString() : new Date(now).toISOString();
}

const codeFor = (year, seq) => `GC-${year}-${String(seq).padStart(3, "0")}`;

async function nextSeq(db, year) {
  const r = await db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM batches WHERE year = ?").bind(year).first();
  return r.n;
}

export async function previewBatchId(db, user, dateStr) {
  await requireBook(db, user, "brewing");
  const year = +brewDate(dateStr).slice(0, 4);
  return { batch_code: codeFor(year, await nextSeq(db, year)) };
}

export async function createBatch(db, user, body) {
  await requireBook(db, user, "brewing");
  const r = await recipeRow(db, +body.recipe_id);
  if (r.book !== "brewing") throw new HttpError(400, "Choose a brewing recipe.");
  const date = brewDate(body.brew_date);
  const year = +date.slice(0, 4);
  const brewers = cleanText(body.brewers, "Brewers", 120) || user.name;
  const vessel = cleanText(body.vessel, "Tank", 40);
  const notes = cleanText(body.notes, "Notes", 1000);
  const started = formStarted(body.form_started_at);
  for (let attempt = 0; attempt < 6; attempt++) {
    const seq = await nextSeq(db, year);
    const code = codeFor(year, seq);
    try {
      const res = await db.prepare(
        `INSERT INTO batches (batch_code, year, seq, recipe_id, version, brew_date, form_started_at, brewers, vessel, notes, created_by, created_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(code, year, seq, r.id, r.current_version, date, started, brewers, vessel, notes, user.id, user.name).run();
      const id = res.meta.last_row_id;
      await audit(db, user, "batch_create", { recipeId: r.id, batchId: id, detail: `${code}: ${r.title} v${r.current_version}${vessel ? `, ${vessel}` : ""}` });
      return { id, batch_code: code };
    } catch (e) {
      if (!/UNIQUE|constraint/i.test(String(e && e.message))) throw e;   // someone else took that number: try the next
    }
  }
  throw new HttpError(409, "Couldn't reserve a batch ID. Please try again.");
}

async function batchRow(db, id) {
  const b = await db.prepare("SELECT * FROM batches WHERE id = ?").bind(id).first();
  if (!b) throw new HttpError(404, "Batch not found.");
  return b;
}

async function versionSteps(db, recipeId, version) {
  const v = await db.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipeId, version).first();
  return parse(v ? v.data : "{}");
}

export async function listBatches(db, user, { status = "all", recipeId = null } = {}) {
  await requireBook(db, user, "brewing");
  const where = [], args = [];
  if (status === "active" || status === "complete") { where.push("b.status = ?"); args.push(status); }
  if (recipeId) { where.push("b.recipe_id = ?"); args.push(recipeId); }
  const rows = (await db.prepare(
    `SELECT b.id, b.batch_code, b.recipe_id, b.version, b.brew_date, b.brewers, b.vessel, b.status, b.created_at, b.completed_at, r.title AS recipe_title, r.kind
       FROM batches b JOIN recipes r ON r.id = b.recipe_id ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY (b.status = 'active') DESC, b.id DESC LIMIT 200`
  ).bind(...args).all()).results;
  const doneRows = rows.length ? (await db.prepare(`SELECT batch_id, step_id, done_at FROM batch_steps WHERE batch_id IN (${rows.map(() => "?").join(",")})`).bind(...rows.map((r) => r.id)).all()).results : [];
  const doneBy = new Map();
  for (const d of doneRows) { if (!doneBy.has(d.batch_id)) doneBy.set(d.batch_id, []); doneBy.get(d.batch_id).push(d); }
  const cache = new Map();
  const batches = [];
  for (const b of rows) {
    const key = `${b.recipe_id}:${b.version}`;
    if (!cache.has(key)) cache.set(key, (await versionSteps(db, b.recipe_id, b.version)).steps || []);
    const steps = cache.get(key);
    const mine = doneBy.get(b.id) || [];
    const set = new Set(mine.map((d) => d.step_id));
    const idx = steps.findIndex((s) => !set.has(s.id));
    batches.push({
      id: b.id, batch_code: b.batch_code, recipe_id: b.recipe_id, recipe_title: b.recipe_title, kind: b.kind, version: b.version,
      brew_date: b.brew_date, brewers: b.brewers, vessel: b.vessel, status: b.status, completed_at: b.completed_at,
      done: set.size, total: steps.length,
      current_step: idx >= 0 ? { n: idx + 1, title: steps[idx].title, stage: steps[idx].stage } : null,
      last_activity: mine.reduce((m, d) => (d.done_at > m ? d.done_at : m), b.created_at)
    });
  }
  return { batches };
}

export async function getBatch(db, user, id) {
  const b = await batchRow(db, id);
  await requireBook(db, user, "brewing");
  return batchView(db, user, b);
}

async function batchView(db, user, b) {
  const out = await batchViewBase(db, user, b);
  return { ...out, steps: await withStepVideos(db, b.recipe_id, out.steps) };   // the owner's "Watch video" links, if any
}
async function batchViewBase(db, user, b) {
  const r = await recipeRow(db, b.recipe_id);
  const data = await versionSteps(db, b.recipe_id, b.version);
  const steps = data.steps || [];
  const rows = (await db.prepare("SELECT * FROM batch_steps WHERE batch_id = ? ORDER BY done_at, rowid").bind(b.id).all()).results;
  const admin = user.role === "admin";
  const checks = {};
  for (const x of rows) checks[x.step_id] = { by: x.done_by_name, by_id: x.done_by, at: x.done_at, reading: x.reading, note: x.note, can_undo: b.status === "active" && (admin || x.done_by === user.id) };
  const idx = steps.findIndex((s) => !checks[s.id]);
  const out = {
    id: b.id, batch_code: b.batch_code, recipe_id: b.recipe_id, recipe_title: r.title, kind: r.kind, version: b.version, current_version: r.current_version,
    brew_date: b.brew_date, form_started_at: b.form_started_at, brewers: b.brewers, vessel: b.vessel, notes: b.notes, status: b.status,
    created_by_name: b.created_by_name, created_at: b.created_at, completed_at: b.completed_at, completed_by_name: b.completed_by_name,
    steps, targets: data.targets || {}, checks, done: rows.length, total: steps.length,
    current_step: idx >= 0 ? { n: idx + 1, title: steps[idx].title, stage: steps[idx].stage } : null,
    is_admin: admin, user_id: user.id
  };
  if (admin) {
    out.log = (await db.prepare("SELECT at, actor_name, action, detail FROM recipe_audit WHERE batch_id = ? ORDER BY id DESC LIMIT 200").bind(b.id).all()).results;
  }
  return out;
}

export async function checkStep(db, user, id, stepId, body) {
  const b = await batchRow(db, id);
  await requireBook(db, user, "brewing");
  if (b.status !== "active") throw new HttpError(409, "This batch is complete. A manager can reopen it.");
  const data = await versionSteps(db, b.recipe_id, b.version);
  const idx = (data.steps || []).findIndex((s) => s.id === stepId);
  if (idx < 0) throw new HttpError(400, "That step isn't in this batch's recipe version.");
  const step = data.steps[idx];
  const label = `${b.batch_code}: ${idx + 1}. ${step.title}`;
  const existing = await db.prepare("SELECT * FROM batch_steps WHERE batch_id = ? AND step_id = ?").bind(id, stepId).first();

  if (body.done === false) {
    if (existing) {
      if (existing.done_by !== user.id && user.role !== "admin") throw new HttpError(403, "Only the person who ticked this step, or a manager, can undo it.");
      await db.prepare("DELETE FROM batch_steps WHERE batch_id = ? AND step_id = ?").bind(id, stepId).run();
      await audit(db, user, "batch_uncheck", { recipeId: b.recipe_id, batchId: id, detail: `${label} (was ticked by ${existing.done_by_name})` });
    }
    return batchView(db, user, b);
  }

  const reading = body.reading === undefined ? (existing ? existing.reading : "") : cleanText(body.reading, "Reading", 40);
  const note = body.note === undefined ? (existing ? existing.note : "") : cleanText(body.note, "Note", 300);
  if (!existing) {
    if (body.done !== true) throw new HttpError(400, "Tick the step first.");
    const res = await db.prepare("INSERT OR IGNORE INTO batch_steps (batch_id, step_id, done_by, done_by_name, reading, note) VALUES (?, ?, ?, ?, ?, ?)").bind(id, stepId, user.id, user.name, reading, note).run();
    if (!res.meta.changes) throw new HttpError(409, "Someone just ticked that step.");
    await audit(db, user, "batch_check", { recipeId: b.recipe_id, batchId: id, detail: `${label}${reading ? ` · reading ${reading}` : ""}${note ? ` · ${note}` : ""}` });
  } else if (reading !== existing.reading || note !== existing.note) {
    await db.prepare("UPDATE batch_steps SET reading = ?, note = ? WHERE batch_id = ? AND step_id = ?").bind(reading, note, id, stepId).run();
    await audit(db, user, "batch_note", { recipeId: b.recipe_id, batchId: id, detail: `${label}${reading ? ` · reading ${reading}` : ""}${note ? ` · ${note}` : ""}` });
  }
  return batchView(db, user, b);
}

export async function completeBatch(db, user, id) {
  const b = await batchRow(db, id);
  await requireBook(db, user, "brewing");
  if (b.status === "complete") throw new HttpError(409, "This batch is already complete.");
  const data = await versionSteps(db, b.recipe_id, b.version);
  const total = (data.steps || []).length;
  const done = (await db.prepare("SELECT COUNT(*) AS n FROM batch_steps WHERE batch_id = ?").bind(id).first()).n;
  if (done < total && user.role !== "admin") throw new HttpError(409, `Tick every step first (${total - done} left). A manager can complete a batch early.`);
  await db.prepare("UPDATE batches SET status = 'complete', completed_at = datetime('now'), completed_by_name = ? WHERE id = ?").bind(user.name, id).run();
  await audit(db, user, "batch_complete", { recipeId: b.recipe_id, batchId: id, detail: `${b.batch_code}: ${done}/${total} steps${done < total ? " (completed early by a manager)" : ""}` });
  return batchView(db, user, await batchRow(db, id));
}

export async function reopenBatch(db, user, id) {
  requireAdmin(user);
  const b = await batchRow(db, id);
  if (b.status !== "complete") throw new HttpError(409, "This batch isn't complete.");
  await db.prepare("UPDATE batches SET status = 'active', completed_at = NULL, completed_by_name = NULL WHERE id = ?").bind(id).run();
  await audit(db, user, "batch_reopen", { recipeId: b.recipe_id, batchId: id, detail: b.batch_code });
  return batchView(db, user, await batchRow(db, id));
}

export function registerBatchRoutes(route) {
  route("GET", "/api/batch-ids/next", "any", async ({ env, user, url }) => json(await previewBatchId(env.DB, user, url.searchParams.get("brew_date") || "")));
  route("GET", "/api/batches", "any", async ({ env, user, url }) => json(await listBatches(env.DB, user, { status: url.searchParams.get("status") || "all", recipeId: +url.searchParams.get("recipe_id") || null })));
  route("POST", "/api/batches", "any", async ({ env, user, request }) => json(await createBatch(env.DB, user, await readJson(request)), 201));
  route("GET", "/api/batches/:id", "any", async ({ env, user, params }) => json(await getBatch(env.DB, user, +params.id)));
  route("POST", "/api/batches/:id/steps/:stepId", "any", async ({ env, user, params, request }) => json(await checkStep(env.DB, user, +params.id, params.stepId, await readJson(request))));
  route("POST", "/api/batches/:id/complete", "any", async ({ env, user, params }) => json(await completeBatch(env.DB, user, +params.id)));
  route("POST", "/api/batches/:id/reopen", "any", async ({ env, user, params }) => json(await reopenBatch(env.DB, user, +params.id)));
}
