// Staff groups, recipe books, approvals and versions. Batches (brew-day tracking) live in batches.js.
// Authorization lives here (server-side): bartenders see drinks, brewers see brewing, admins see all.
import { HttpError, json, readJson, requireString } from "./lib/http.js";
import { diffRecipe, summarizeDiff, mlToOzText, ozToMl, TARGET_KEYS } from "../public/js/shared/recipeDiff.js";
import { IBA_DRINKS } from "./data/ibaDrinks.js";
import { BREWING_RECIPES, STAGES, EQUIPMENT_NOTES } from "./data/brewingSeed.js";
import { registerBatchRoutes } from "./batches.js";
import { registerKioskRoutes, pinsSet } from "./brew-kiosk.js";
import { withStepVideos } from "./watch-videos.js";

export const GROUPS = ["bartender", "cook", "server", "brewer"];
export const GROUP_LABELS = { bartender: "Bartender", cook: "Cook", server: "Server", brewer: "Brewer" };
const SEED_KEY = "recipes_seed_v1";
const DRINK_UNITS = { oz: "oz", ml: "ml", dashes: "dashes", dash: "dashes", "bar spoons": "bar spoons", "bar spoon": "bar spoons", tsp: "tsp", tbsp: "tbsp", drops: "drops", drop: "drops", splash: "splash", "top up": "top up", "to taste": "to taste", other: "other" };
const ING_GROUPS = ["Grain", "Hops", "Yeast", "Juice", "Water", "Other"];

// ---------------- access ----------------
export async function groupsOf(db, userId) {
  const rows = (await db.prepare("SELECT group_name FROM user_groups WHERE user_id = ? ORDER BY group_name").bind(userId).all()).results;
  return rows.map((r) => r.group_name);
}

/** Which books this user may open. Admin: both. */
export async function booksFor(db, user) {
  if (!user) return [];
  if (user.role === "admin") return ["drink", "brewing"];
  const g = await groupsOf(db, user.id);
  const out = [];
  if (g.includes("bartender")) out.push("drink");
  if (g.includes("brewer")) out.push("brewing");
  return out;
}

export async function requireBook(db, user, book) {
  if (book !== "drink" && book !== "brewing") throw new HttpError(400, "Choose the drink book or the brewing book.");
  if (!(await booksFor(db, user)).includes(book)) throw new HttpError(403, "That recipe book isn't part of your role.");
}

export function requireAdmin(user) { if (user.role !== "admin") throw new HttpError(403, "Managers only."); }

// ---------------- audit ----------------
export async function audit(db, user, action, { recipeId = null, submissionId = null, batchId = null, detail = "" } = {}) {
  await db.prepare("INSERT INTO recipe_audit (actor_id, actor_name, action, recipe_id, submission_id, batch_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(user ? user.id : null, user ? user.name : "System", action, recipeId, submissionId, batchId, String(detail).slice(0, 500)).run();
}

// ---------------- seeding ----------------
function slugify(s) { return String(s).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "recipe"; }

function drinkSeedData(d) {
  return {
    title: d.title, category: d.category, glass: d.glass, technique: d.technique,
    ingredients: d.ingredients, method: d.method, garnish: d.garnish, notes: d.notes,
    source: { name: "IBA official cocktail list", url: d.source_url }
  };
}

/** Load the IBA drinks and starter brewing recipes once. Safe to call on every request. */
export async function ensureSeeded(db) {
  const done = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(SEED_KEY).first();
  if (done) return;
  const items = [
    ...IBA_DRINKS.map((d) => ({ slug: "iba-" + d.slug, book: "drink", kind: "cocktail", title: d.title, category: d.category, data: drinkSeedData(d), summary: "Seeded from the IBA official cocktails list." })),
    ...BREWING_RECIPES.map((r) => ({
      slug: r.slug, book: "brewing", kind: r.kind, title: r.title, category: r.kind === "beer" ? "Beer" : "Wine & cider",
      data: { title: r.title, kind: r.kind, style: r.style, summary: r.summary, batch: { volume_gal: 217, volume_bbl: 7 }, targets: r.targets, ingredients: r.ingredients, steps: r.steps, assumptions: r.assumptions },
      summary: "Starter recipe loaded with the app."
    }))
  ];
  const stmts = [];
  for (const it of items) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO recipes (slug, book, kind, title, category, current_version, is_seed) VALUES (?, ?, ?, ?, ?, 1, 1)").bind(it.slug, it.book, it.kind, it.title, it.category));
    stmts.push(db.prepare(
      `INSERT INTO recipe_versions (recipe_id, version, data, change_summary, author_name, approved_by_name)
       SELECT r.id, 1, ?, ?, 'Seed data', 'Seed data' FROM recipes r
        WHERE r.slug = ? AND NOT EXISTS (SELECT 1 FROM recipe_versions v WHERE v.recipe_id = r.id)`
    ).bind(JSON.stringify(it.data), it.summary, it.slug));
  }
  for (let i = 0; i < stmts.length; i += 40) await db.batch(stmts.slice(i, i + 40));
  const flag = await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(SEED_KEY, new Date().toISOString()).run();
  if (flag.meta.changes) await audit(db, null, "seed", { detail: `${IBA_DRINKS.length} drinks, ${BREWING_RECIPES.length} brewing recipes` });
}

// ---------------- validation ----------------
export function cleanText(v, name, max, { required = false } = {}) {
  const s = typeof v === "string" ? v.replace(/\r/g, "").trim() : v == null ? "" : String(v).trim();
  if (required && !s) throw new HttpError(400, `${name} is required.`);
  if (s.length > max) throw new HttpError(400, `${name} is too long (max ${max} characters).`);
  return s;
}
function lines(v, name, maxItems, maxLen) {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split("\n") : [];
  const out = arr.map((x) => cleanText(x, name, maxLen)).filter(Boolean);
  if (out.length > maxItems) throw new HttpError(400, `${name}: no more than ${maxItems} lines.`);
  return out;
}

export function normalizeDrink(d) {
  if (!d || typeof d !== "object") throw new HttpError(400, "Send the recipe details.");
  const title = cleanText(d.title, "Drink name", 80, { required: true });
  const rawIngs = Array.isArray(d.ingredients) ? d.ingredients : [];
  if (!rawIngs.length) throw new HttpError(400, "Add at least one ingredient.");
  if (rawIngs.length > 20) throw new HttpError(400, "No more than 20 ingredients.");
  const ingredients = rawIngs.map((i, n) => {
    const name = cleanText(i.name, `Ingredient ${n + 1} name`, 80, { required: true });
    const unit = DRINK_UNITS[String(i.unit || "").toLowerCase()] || (i.ml || i.oz ? "ml" : "");
    // already-normalized shape (from the database)
    if (!i.unit && (i.measure !== undefined || i.ml !== undefined || i.oz !== undefined)) {
      const ml = i.ml == null || i.ml === "" ? null : Number(i.ml);
      if (ml != null && (!(ml > 0) || ml > 2000)) throw new HttpError(400, `Ingredient ${n + 1}: check the amount.`);
      return { name, ml, oz: ml ? (typeof i.oz === "string" && i.oz ? cleanText(i.oz, "oz", 20) : mlToOzText(ml)) : null, measure: ml ? null : cleanText(i.measure, "Amount", 40) || null };
    }
    const amt = String(i.amount ?? "").trim();
    if (unit === "oz" || unit === "ml") {
      const n1 = Number(amt);
      if (!(n1 > 0) || n1 > 2000) throw new HttpError(400, `Ingredient ${n + 1} (${name}): enter an amount greater than 0.`);
      const ml = unit === "oz" ? ozToMl(n1) : Math.round(n1 * 2) / 2;
      return { name, ml, oz: mlToOzText(ml), measure: null };
    }
    if (!unit) throw new HttpError(400, `Ingredient ${n + 1} (${name}): choose a unit.`);
    let text;
    if (unit === "top up" || unit === "to taste" || unit === "splash") text = unit;
    else if (unit === "other") { if (!amt) throw new HttpError(400, `Ingredient ${n + 1} (${name}): enter an amount.`); text = amt; }
    else { const one = amt === "1" || amt === ""; const u = one ? { dashes: "dash", "bar spoons": "bar spoon", drops: "drop" }[unit] || unit : unit; text = `${amt || "1"} ${u}`; }
    return { name, ml: null, oz: null, measure: cleanText(text, "Amount", 40) };
  });
  const method = lines(d.method, "Method", 25, 600);
  if (!method.length) throw new HttpError(400, "Add the steps to make it.");
  return {
    title, category: cleanText(d.category, "Category", 60) || "House drinks", glass: cleanText(d.glass, "Glass", 60) || "Not specified",
    technique: cleanText(d.technique, "Technique", 30) || "Build", ingredients, method,
    garnish: cleanText(d.garnish, "Garnish", 500) || "None", notes: lines(d.notes, "Notes", 8, 600),
    ...(d.source && typeof d.source === "object" ? { source: { name: cleanText(d.source.name, "Source", 100), url: cleanText(d.source.url, "Source link", 300) } } : {})
  };
}

let stepSeq = 0;
export function normalizeBrewing(d) {
  if (!d || typeof d !== "object") throw new HttpError(400, "Send the recipe details.");
  const kind = d.kind === "wine" ? "wine" : "beer";
  const title = cleanText(d.title, "Recipe name", 80, { required: true });
  const targets = {};
  for (const k of TARGET_KEYS) { const v = cleanText(d.targets?.[k], k.toUpperCase(), 24); if (v) targets[k] = v; }
  const rawIngs = Array.isArray(d.ingredients) ? d.ingredients : [];
  if (!rawIngs.length) throw new HttpError(400, "Add at least one ingredient.");
  if (rawIngs.length > 60) throw new HttpError(400, "No more than 60 ingredients.");
  const ingredients = rawIngs.map((i, n) => ({
    group: ING_GROUPS.includes(i.group) ? i.group : "Other",
    name: cleanText(i.name, `Ingredient ${n + 1} name`, 100, { required: true }),
    amount: cleanText(i.amount, `Ingredient ${n + 1} amount`, 40), note: cleanText(i.note, `Ingredient ${n + 1} note`, 100)
  }));
  const rawSteps = Array.isArray(d.steps) ? d.steps : [];
  if (!rawSteps.length) throw new HttpError(400, "Add the brewing steps.");
  if (rawSteps.length > 150) throw new HttpError(400, "No more than 150 steps.");
  const seen = new Set();
  const steps = rawSteps.map((s, n) => {
    const stage = STAGES.includes(s.stage) ? s.stage : null;
    if (!stage) throw new HttpError(400, `Step ${n + 1}: choose a stage.`);
    let id = typeof s.id === "string" && /^[a-z0-9_-]{2,20}$/i.test(s.id) && !seen.has(s.id) ? s.id : null;
    if (!id) { do { id = `n${Date.now().toString(36)}${(stepSeq++).toString(36)}`; } while (seen.has(id)); }
    seen.add(id);
    return { id, stage, title: cleanText(s.title, `Step ${n + 1} title`, 100, { required: true }), detail: cleanText(s.detail, `Step ${n + 1} instructions`, 1500), temp: cleanText(s.temp, "Temperature", 40), time: cleanText(s.time, "Time", 40) };
  });
  for (const must of ["Pre-brew cleaning", "Post-brew CIP"]) {
    if (!steps.some((s) => s.stage === must)) throw new HttpError(400, `Every brewing recipe needs a "${must}" step. Copy the cleaning steps from an existing recipe.`);
  }
  return {
    title, kind, style: cleanText(d.style, "Style", 80), summary: cleanText(d.summary, "Summary", 300),
    batch: { volume_gal: 217, volume_bbl: 7 }, targets, ingredients, steps, assumptions: lines(d.assumptions, "Notes", 12, 400)
  };
}

export function normalize(book, data) { return book === "drink" ? normalizeDrink(data) : normalizeBrewing(data); }

// ---------------- reading ----------------
export function parse(s) { try { return JSON.parse(s); } catch { return {}; } }

function preview(book, data) {
  if (book === "drink") return { glass: data.glass, technique: data.technique, line: (data.ingredients || []).map((i) => i.name).slice(0, 4).join(" · ") };
  return { style: data.style, targets: data.targets || {}, steps: (data.steps || []).length };
}

export async function listRecipes(db, user, book) {
  await ensureSeeded(db);
  await requireBook(db, user, book);
  const rows = (await db.prepare(
    `SELECT r.id, r.slug, r.kind, r.title, r.category, r.current_version, r.updated_at, r.is_seed, v.data
       FROM recipes r JOIN recipe_versions v ON v.recipe_id = r.id AND v.version = r.current_version
      WHERE r.book = ? ORDER BY r.title COLLATE NOCASE`
  ).bind(book).all()).results;
  return rows.map((r) => ({ id: r.id, slug: r.slug, kind: r.kind, title: r.title, category: r.category, version: r.current_version, updated_at: r.updated_at, is_seed: !!r.is_seed, preview: preview(book, parse(r.data)) }));
}

export async function recipeRow(db, id) {
  const r = await db.prepare("SELECT * FROM recipes WHERE id = ?").bind(id).first();
  if (!r) throw new HttpError(404, "Recipe not found.");
  return r;
}

export async function getRecipe(db, user, id) {
  await ensureSeeded(db);
  const r = await recipeRow(db, id);
  await requireBook(db, user, r.book); // wrong role -> 403, before anything is read
  const v = await db.prepare("SELECT * FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(r.id, r.current_version).first();
  const out = {
    id: r.id, slug: r.slug, book: r.book, kind: r.kind, title: r.title, category: r.category, version: r.current_version, is_seed: !!r.is_seed,
    data: parse(v.data), updated_at: r.updated_at, approved_by: user.role === "admin" ? v.approved_by_name : undefined
  };
  if (r.book === "brewing") { out.equipment = EQUIPMENT_NOTES; out.data.steps = await withStepVideos(db, r.id, out.data.steps); }
  if (user.role === "admin") out.version_count = (await db.prepare("SELECT COUNT(*) n FROM recipe_versions WHERE recipe_id = ?").bind(r.id).first()).n;
  return out;
}

export async function versionHistory(db, user, id) {
  requireAdmin(user);
  await recipeRow(db, id);
  const rows = (await db.prepare("SELECT version, change_summary, author_name, approved_by_name, admin_edited, created_at FROM recipe_versions WHERE recipe_id = ? ORDER BY version DESC").bind(id).all()).results;
  return { versions: rows.map((x) => ({ ...x, admin_edited: !!x.admin_edited })) };
}

export async function versionDetail(db, user, id, version) {
  requireAdmin(user);
  const r = await recipeRow(db, id);
  const v = await db.prepare("SELECT * FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(id, version).first();
  if (!v) throw new HttpError(404, "Version not found.");
  const prev = await db.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(id, version - 1).first();
  const data = parse(v.data);
  return { version: v.version, current: v.version === r.current_version, change_summary: v.change_summary, author_name: v.author_name, approved_by_name: v.approved_by_name, created_at: v.created_at, data, diff: prev ? diffRecipe(r.book, parse(prev.data), data) : [] };
}

// ---------------- submissions ----------------
async function submissionRow(db, id) {
  const s = await db.prepare("SELECT * FROM recipe_submissions WHERE id = ?").bind(id).first();
  if (!s) throw new HttpError(404, "Submission not found.");
  return s;
}

function publicSubmission(s, titleOf) {
  return {
    id: s.id, kind: s.kind, book: s.book, recipe_id: s.recipe_id, base_version: s.base_version, note: s.note, status: s.status,
    title: titleOf || parse(s.proposed).title || "Recipe", submitted_by_name: s.submitted_by_name, submitted_at: s.submitted_at,
    decided_by_name: s.decided_by_name, decided_at: s.decided_at, decision_note: s.decision_note, result_version: s.result_version
  };
}

async function uniqueSlug(db, title) {
  const base = slugify(title);
  let slug = base, n = 1;
  while (await db.prepare("SELECT 1 x FROM recipes WHERE slug = ?").bind(slug).first()) slug = `${base}-${++n}`;
  return slug;
}

async function createRecipe(db, { book, data, authorId, authorName, approverId, approverName, summary, adminEdited = false }) {
  const slug = await uniqueSlug(db, data.title);
  const kind = book === "drink" ? "cocktail" : data.kind;
  const category = book === "drink" ? data.category : kind === "beer" ? "Beer" : "Wine & cider";
  const res = await db.prepare("INSERT INTO recipes (slug, book, kind, title, category, current_version, is_seed, created_by) VALUES (?, ?, ?, ?, ?, 1, 0, ?)")
    .bind(slug, book, kind, data.title, category, authorId).run();
  const id = res.meta.last_row_id;
  await db.prepare("INSERT INTO recipe_versions (recipe_id, version, data, change_summary, author_id, author_name, approved_by, approved_by_name, admin_edited) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, JSON.stringify(data), summary, authorId, authorName, approverId, approverName, adminEdited ? 1 : 0).run();
  return { recipe_id: id, version: 1 };
}

async function addVersion(db, recipe, { data, authorId, authorName, approverId, approverName, summary, adminEdited = false }) {
  const next = recipe.current_version + 1;
  const kind = recipe.book === "drink" ? "cocktail" : data.kind;
  const category = recipe.book === "drink" ? data.category : kind === "beer" ? "Beer" : "Wine & cider";
  try {
    await db.prepare("INSERT INTO recipe_versions (recipe_id, version, data, change_summary, author_id, author_name, approved_by, approved_by_name, admin_edited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(recipe.id, next, JSON.stringify(data), summary, authorId, authorName, approverId, approverName, adminEdited ? 1 : 0).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) throw new HttpError(409, "Someone else just approved a change to this recipe. Refresh and try again.");
    throw e;
  }
  await db.prepare("UPDATE recipes SET current_version = ?, title = ?, kind = ?, category = ?, updated_at = datetime('now') WHERE id = ?").bind(next, data.title, kind, category, recipe.id).run();
  return { recipe_id: recipe.id, version: next };
}

export async function submitRecipe(db, user, body) {
  await ensureSeeded(db);
  const kind = body.kind === "edit" ? "edit" : body.kind === "new" ? "new" : null;
  if (!kind) throw new HttpError(400, "Choose a new recipe or a suggested edit.");
  const note = cleanText(body.note, "Note", 600);
  let book = body.book, recipe = null;
  if (kind === "edit") {
    recipe = await recipeRow(db, +body.recipe_id);
    book = recipe.book;
  }
  await requireBook(db, user, book);
  const data = normalize(book, body.data);
  const isAdmin = user.role === "admin";

  if (kind === "edit") {
    const cur = await db.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipe.id, recipe.current_version).first();
    const changes = diffRecipe(book, parse(cur.data), data);
    if (!changes.length) throw new HttpError(400, "That is the same as the current recipe. Change something first.");
    if (isAdmin) { // managers publish directly; still recorded
      const summary = [note, summarizeDiff(changes)].filter(Boolean).join(" · ");
      const out = await addVersion(db, recipe, { data, authorId: user.id, authorName: user.name, approverId: user.id, approverName: user.name, summary });
      const sub = await db.prepare("INSERT INTO recipe_submissions (kind, book, recipe_id, base_version, proposed, note, status, submitted_by, submitted_by_name, decided_by, decided_by_name, decided_at, result_recipe_id, result_version) VALUES ('edit', ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, datetime('now'), ?, ?)")
        .bind(book, recipe.id, recipe.current_version, JSON.stringify(data), note, user.id, user.name, user.id, user.name, out.recipe_id, out.version).run();
      await audit(db, user, "admin_edit", { recipeId: recipe.id, submissionId: sub.meta.last_row_id, detail: `v${out.version}: ${summarizeDiff(changes)}` });
      return { id: sub.meta.last_row_id, status: "approved", recipe_id: out.recipe_id, version: out.version };
    }
    const dup = await db.prepare("SELECT COUNT(*) n FROM recipe_submissions WHERE status = 'pending' AND submitted_by = ?").bind(user.id).first();
    if (dup.n >= 25) throw new HttpError(429, "You have a lot waiting for approval. Ask a manager to review them first.");
    const sub = await db.prepare("INSERT INTO recipe_submissions (kind, book, recipe_id, base_version, proposed, note, submitted_by, submitted_by_name) VALUES ('edit', ?, ?, ?, ?, ?, ?, ?)")
      .bind(book, recipe.id, recipe.current_version, JSON.stringify(data), note, user.id, user.name).run();
    await audit(db, user, "submit_edit", { recipeId: recipe.id, submissionId: sub.meta.last_row_id, detail: `${recipe.title} (based on v${recipe.current_version}): ${summarizeDiff(changes)}` });
    return { id: sub.meta.last_row_id, status: "pending" };
  }

  if (isAdmin) {
    const out = await createRecipe(db, { book, data, authorId: user.id, authorName: user.name, approverId: user.id, approverName: user.name, summary: note || "Added by a manager" });
    const sub = await db.prepare("INSERT INTO recipe_submissions (kind, book, proposed, note, status, submitted_by, submitted_by_name, decided_by, decided_by_name, decided_at, result_recipe_id, result_version) VALUES ('new', ?, ?, ?, 'approved', ?, ?, ?, ?, datetime('now'), ?, 1)")
      .bind(book, JSON.stringify(data), note, user.id, user.name, user.id, user.name, out.recipe_id).run();
    await audit(db, user, "admin_create", { recipeId: out.recipe_id, submissionId: sub.meta.last_row_id, detail: data.title });
    return { id: sub.meta.last_row_id, status: "approved", recipe_id: out.recipe_id, version: 1 };
  }
  const pend = await db.prepare("SELECT COUNT(*) n FROM recipe_submissions WHERE status = 'pending' AND submitted_by = ?").bind(user.id).first();
  if (pend.n >= 25) throw new HttpError(429, "You have a lot waiting for approval. Ask a manager to review them first.");
  const sub = await db.prepare("INSERT INTO recipe_submissions (kind, book, proposed, note, submitted_by, submitted_by_name) VALUES ('new', ?, ?, ?, ?, ?)")
    .bind(book, JSON.stringify(data), note, user.id, user.name).run();
  await audit(db, user, "submit_new", { submissionId: sub.meta.last_row_id, detail: data.title });
  return { id: sub.meta.last_row_id, status: "pending" };
}

export async function mySubmissions(db, user) {
  const rows = (await db.prepare("SELECT * FROM recipe_submissions WHERE submitted_by = ? ORDER BY id DESC LIMIT 50").bind(user.id).all()).results;
  const books = await booksFor(db, user);
  return { submissions: rows.filter((s) => books.includes(s.book)).map((s) => publicSubmission(s)) };
}

export async function withdrawSubmission(db, user, id) {
  const s = await submissionRow(db, id);
  if (s.submitted_by !== user.id) throw new HttpError(403, "That isn't your submission.");
  if (s.status !== "pending") throw new HttpError(409, "That was already decided.");
  await db.prepare("UPDATE recipe_submissions SET status = 'withdrawn', decided_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(id).run();
  await audit(db, user, "withdraw", { recipeId: s.recipe_id, submissionId: id, detail: parse(s.proposed).title });
  return { ok: true };
}

export async function listSubmissions(db, user, status = "pending") {
  requireAdmin(user);
  const st = ["pending", "approved", "rejected", "withdrawn"].includes(status) ? status : "pending";
  const rows = (await db.prepare("SELECT * FROM recipe_submissions WHERE status = ? ORDER BY submitted_at DESC, id DESC LIMIT 100").bind(st).all()).results;
  return { submissions: rows.map((s) => publicSubmission(s)), pending: await pendingCount(db) };
}

export async function pendingCount(db) {
  return (await db.prepare("SELECT COUNT(*) n FROM recipe_submissions WHERE status = 'pending'").first()).n;
}

export async function submissionDetail(db, user, id) {
  requireAdmin(user);
  const s = await submissionRow(db, id);
  const proposed = parse(s.proposed);
  let current = null, currentVersion = null, base = null, recipe = null;
  if (s.kind === "edit") {
    recipe = await recipeRow(db, s.recipe_id);
    const cur = await db.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipe.id, recipe.current_version).first();
    current = parse(cur.data); currentVersion = recipe.current_version;
    if (s.base_version !== recipe.current_version) {
      const b = await db.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipe.id, s.base_version).first();
      base = b ? parse(b.data) : null;
    }
  }
  const finalData = s.approved_data ? parse(s.approved_data) : proposed;
  return {
    ...publicSubmission(s, proposed.title), proposed, final: finalData,
    current, current_version: currentVersion, recipe_title: recipe ? recipe.title : null,
    stale: s.kind === "edit" && s.status === "pending" && s.base_version !== currentVersion,
    diff: s.kind === "edit" ? diffRecipe(s.book, current, finalData) : [],
    diff_from_base: base ? diffRecipe(s.book, base, finalData) : null
  };
}

export async function decideSubmission(db, user, id, body) {
  requireAdmin(user);
  const s = await submissionRow(db, id);
  if (s.status !== "pending") throw new HttpError(409, "This was already decided.");
  const decision = body.decision;
  const note = cleanText(body.note, "Note", 600);
  if (decision === "reject") {
    if (!note) throw new HttpError(400, "Add a note so they know why.");
    const r = await db.prepare("UPDATE recipe_submissions SET status = 'rejected', decided_by = ?, decided_by_name = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ? AND status = 'pending'").bind(user.id, user.name, note, id).run();
    if (!r.meta.changes) throw new HttpError(409, "This was already decided.");
    await audit(db, user, "reject", { recipeId: s.recipe_id, submissionId: id, detail: `${parse(s.proposed).title}: ${note}` });
    return { ok: true, status: "rejected" };
  }
  if (decision !== "approve") throw new HttpError(400, "Choose approve or reject.");
  const edited = body.data !== undefined && body.data !== null;
  const data = edited ? normalize(s.book, body.data) : normalize(s.book, parse(s.proposed));
  const adminEdited = edited && JSON.stringify(data) !== JSON.stringify(normalize(s.book, parse(s.proposed)));
  // claim first, so a double click can only create one version
  const claim = await db.prepare("UPDATE recipe_submissions SET status = 'approved', decided_by = ?, decided_by_name = ?, decided_at = datetime('now'), decision_note = ?, approved_data = ? WHERE id = ? AND status = 'pending'")
    .bind(user.id, user.name, note || null, adminEdited ? JSON.stringify(data) : null, id).run();
  if (!claim.meta.changes) throw new HttpError(409, "This was already decided.");
  let out;
  try {
    if (s.kind === "new") {
      out = await createRecipe(db, { book: s.book, data, authorId: s.submitted_by, authorName: s.submitted_by_name, approverId: user.id, approverName: user.name, summary: s.note || "New recipe", adminEdited });
    } else {
      const recipe = await recipeRow(db, s.recipe_id);
      const cur = await db.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipe.id, recipe.current_version).first();
      const changes = diffRecipe(s.book, parse(cur.data), data);
      if (!changes.length) throw new HttpError(409, "This suggestion matches the current recipe already.");
      const summary = [s.note, summarizeDiff(changes)].filter(Boolean).join(" · ");
      out = await addVersion(db, recipe, { data, authorId: s.submitted_by, authorName: s.submitted_by_name, approverId: user.id, approverName: user.name, summary, adminEdited });
    }
  } catch (e) {
    await db.prepare("UPDATE recipe_submissions SET status = 'pending', decided_by = NULL, decided_by_name = NULL, decided_at = NULL, decision_note = NULL, approved_data = NULL WHERE id = ?").bind(id).run();
    throw e;
  }
  await db.prepare("UPDATE recipe_submissions SET result_recipe_id = ?, result_version = ? WHERE id = ?").bind(out.recipe_id, out.version, id).run();
  await audit(db, user, adminEdited ? "approve_edited" : "approve", { recipeId: out.recipe_id, submissionId: id, detail: `${data.title} → v${out.version}${note ? `: ${note}` : ""}` });
  return { ok: true, status: "approved", recipe_id: out.recipe_id, version: out.version };
}

export async function listAudit(db, user) {
  requireAdmin(user);
  const rows = (await db.prepare("SELECT a.*, r.title AS recipe_title, b.batch_code FROM recipe_audit a LEFT JOIN recipes r ON r.id = a.recipe_id LEFT JOIN batches b ON b.id = a.batch_id ORDER BY a.id DESC LIMIT 150").all()).results;
  return { audit: rows };
}

// ---------------- groups (admin) ----------------
export async function allGroups(db, user) {
  requireAdmin(user);
  const rows = (await db.prepare("SELECT user_id, group_name FROM user_groups").all()).results;
  const map = {};
  for (const r of rows) (map[r.user_id] ||= []).push(r.group_name);
  return { groups: map, pins: await pinsSet(db), available: GROUPS.map((g) => ({ key: g, label: GROUP_LABELS[g] })) };
}

export async function setGroups(db, user, userId, body) {
  requireAdmin(user);
  const target = await db.prepare("SELECT id, name FROM users WHERE id = ?").bind(userId).first();
  if (!target) throw new HttpError(404, "That person isn't a user here.");
  const want = Array.isArray(body.groups) ? [...new Set(body.groups)] : null;
  if (!want || want.some((g) => !GROUPS.includes(g))) throw new HttpError(400, "Choose from bartender, cook, server and brewer.");
  const before = await groupsOf(db, userId);
  await db.batch([
    db.prepare("DELETE FROM user_groups WHERE user_id = ?").bind(userId),
    ...want.map((g) => db.prepare("INSERT INTO user_groups (user_id, group_name, assigned_by) VALUES (?, ?, ?)").bind(userId, g, user.id))
  ]);
  await audit(db, user, "groups_changed", { detail: `${target.name}: ${before.join(", ") || "none"} → ${want.join(", ") || "none"}` });
  return { ok: true, groups: want };
}

// ---------------- routes ----------------
export function registerRecipeRoutes(route) {
  route("GET", "/api/recipes/books", "any", async ({ env, user }) => {
    await ensureSeeded(env.DB);
    const books = await booksFor(env.DB, user);
    return json({
      user: { id: user.id, name: user.name, role: user.role }, groups: await groupsOf(env.DB, user.id), books,
      pending: user.role === "admin" ? await pendingCount(env.DB) : undefined,
      stages: STAGES, equipment: books.includes("brewing") ? EQUIPMENT_NOTES : undefined
    });
  });
  route("GET", "/api/recipes", "any", async ({ env, user, url }) => json({ recipes: await listRecipes(env.DB, user, url.searchParams.get("book")) }));
  route("GET", "/api/recipes/:id", "any", async ({ env, user, params }) => json(await getRecipe(env.DB, user, +params.id)));
  route("GET", "/api/recipes/:id/versions", "any", async ({ env, user, params }) => json(await versionHistory(env.DB, user, +params.id)));
  route("GET", "/api/recipes/:id/versions/:v", "any", async ({ env, user, params }) => json(await versionDetail(env.DB, user, +params.id, +params.v)));

  route("POST", "/api/recipe-submissions", "any", async ({ env, user, request }) => json(await submitRecipe(env.DB, user, await readJson(request)), 201));
  route("GET", "/api/recipe-submissions/mine", "any", async ({ env, user }) => json(await mySubmissions(env.DB, user)));
  route("GET", "/api/recipe-submissions", "any", async ({ env, user, url }) => json(await listSubmissions(env.DB, user, url.searchParams.get("status") || "pending")));
  route("GET", "/api/recipe-submissions/:id", "any", async ({ env, user, params }) => json(await submissionDetail(env.DB, user, +params.id)));
  route("POST", "/api/recipe-submissions/:id/withdraw", "any", async ({ env, user, params }) => json(await withdrawSubmission(env.DB, user, +params.id)));
  route("POST", "/api/recipe-submissions/:id/decide", "any", async ({ env, user, params, request }) => json(await decideSubmission(env.DB, user, +params.id, await readJson(request))));
  route("GET", "/api/recipe-audit", "any", async ({ env, user }) => json(await listAudit(env.DB, user)));

  route("GET", "/api/groups", "admin", async ({ env, user }) => json(await allGroups(env.DB, user)));
  route("PUT", "/api/users/:id/groups", "admin", async ({ env, user, params, request }) => json(await setGroups(env.DB, user, +params.id, await readJson(request))));
  registerBatchRoutes(route);
  registerKioskRoutes(route);
}
