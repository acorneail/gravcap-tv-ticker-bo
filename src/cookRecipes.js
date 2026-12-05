// Cook recipe book: view only for cooks, suggestions and new recipes wait for a manager, every version is kept, everything is audited.
// Same rules as the drink book (recipes.js). Kept in its own tables: recipes.book can't take a third value without rebuilding that table.
import { HttpError, json, readJson } from "./lib/http.js";
import { cleanText, parse, groupsOf } from "./recipes.js";
import { diffCook, summarizeDiff } from "../public/js/shared/cookDiff.js";
import { COOK_RECIPES, COOK_CATEGORIES, COOK_SOURCE } from "./data/cookSeed.js";

const SEED_KEY = "cook_recipes_seed_v1";

// ---------------- access ----------------
/** Managers and cooks read the book. The Kitchen iPad (device login) reads it too, but never writes. */
export async function canRead(db, user) {
  if (!user) return false;
  if (user.role === "admin") return true;
  if (user.device) return user.device === "kitchen";
  return (await groupsOf(db, user.id)).includes("cook");
}
export async function canSuggest(db, user) {
  if (!user || user.device) return false;
  return user.role === "admin" || (await groupsOf(db, user.id)).includes("cook");
}
async function requireRead(db, user) { if (!(await canRead(db, user))) throw new HttpError(403, "The cook recipe book isn't part of your role."); }
async function requireSuggest(db, user) { if (!(await canSuggest(db, user))) throw new HttpError(403, "Only cooks and managers can suggest recipes."); }
function requireAdmin(user) { if (!user || user.role !== "admin") throw new HttpError(403, "Managers only."); }

export async function audit(db, user, action, { recipeId = null, submissionId = null, detail = "" } = {}) {
  await db.prepare("INSERT INTO cook_audit (actor_id, actor_name, action, recipe_id, submission_id, detail) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(user ? user.id : null, user ? user.name : "System", action, recipeId, submissionId, String(detail).slice(0, 500)).run();
}

function slugify(s) { return String(s).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "recipe"; }

// ---------------- seeding ----------------
export async function ensureCookSeeded(db) {
  if (await db.prepare("SELECT 1 x FROM settings WHERE key = ?").bind(SEED_KEY).first()) return;
  const stmts = [];
  for (const r of COOK_RECIPES) {
    const data = {
      title: r.title, category: r.category, portion: r.portion, summary: r.summary, ingredients: r.ingredients, method: r.method, plating: r.plating,
      food_safety: r.food_safety, allergens: r.allergens, holding: r.holding, notes: r.notes, source: COOK_SOURCE
    };
    stmts.push(db.prepare("INSERT OR IGNORE INTO cook_recipes (slug, title, category, current_version, is_seed) VALUES (?, ?, ?, 1, 1)").bind(r.slug, r.title, r.category));
    stmts.push(db.prepare(
      `INSERT INTO cook_recipe_versions (recipe_id, version, data, change_summary, author_name, approved_by_name)
       SELECT c.id, 1, ?, 'Example starter recipe loaded with the app.', 'Seed data', 'Seed data' FROM cook_recipes c
        WHERE c.slug = ? AND NOT EXISTS (SELECT 1 FROM cook_recipe_versions v WHERE v.recipe_id = c.id)`
    ).bind(JSON.stringify(data), r.slug));
  }
  for (let i = 0; i < stmts.length; i += 40) await db.batch(stmts.slice(i, i + 40));
  const flag = await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(SEED_KEY, new Date().toISOString()).run();
  if (flag.meta.changes) await audit(db, null, "seed", { detail: `${COOK_RECIPES.length} starter recipes` });
}

// ---------------- validation ----------------
function lines(v, name, maxItems, maxLen) {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split("\n") : [];
  const out = arr.map((x) => cleanText(x, name, maxLen)).filter(Boolean);
  if (out.length > maxItems) throw new HttpError(400, `${name}: no more than ${maxItems} lines.`);
  return out;
}

export function normalizeCook(d) {
  if (!d || typeof d !== "object") throw new HttpError(400, "Send the recipe details.");
  const title = cleanText(d.title, "Dish name", 80, { required: true });
  const rawIngs = Array.isArray(d.ingredients) ? d.ingredients : [];
  if (!rawIngs.length) throw new HttpError(400, "Add at least one ingredient.");
  if (rawIngs.length > 40) throw new HttpError(400, "No more than 40 ingredients.");
  const ingredients = rawIngs.map((i, n) => ({ name: cleanText(i.name, `Ingredient ${n + 1} name`, 100, { required: true }), amount: cleanText(i.amount, `Ingredient ${n + 1} amount`, 40) }));
  const method = lines(d.method, "Steps", 40, 800);
  if (!method.length) throw new HttpError(400, "Add the steps to make it.");
  const rawSafety = Array.isArray(d.food_safety) ? d.food_safety : [];
  if (rawSafety.length > 12) throw new HttpError(400, "No more than 12 food-safety lines.");
  const food_safety = rawSafety.map((f, n) => ({
    item: cleanText(f.item, `Food-safety line ${n + 1} (what)`, 120, { required: true }), temp: cleanText(f.temp, `Food-safety line ${n + 1} (temperature)`, 160, { required: true }), note: cleanText(f.note, `Food-safety line ${n + 1} (note)`, 300)
  }));
  const category = cleanText(d.category, "Category", 40) || "Specials";
  return {
    title, category, portion: cleanText(d.portion, "Portion", 80), summary: cleanText(d.summary, "Summary", 300), ingredients, method,
    plating: cleanText(d.plating, "Plating", 400), food_safety, allergens: lines(d.allergens, "Allergens", 12, 300),
    holding: cleanText(d.holding, "Holding", 400), notes: lines(d.notes, "Notes", 10, 600),
    ...(d.source && typeof d.source === "object" && d.source.name ? { source: { name: cleanText(d.source.name, "Source", 120), url: cleanText(d.source.url, "Source link", 300) } } : {})
  };
}

// ---------------- reading ----------------
async function recipeRow(db, id) {
  const r = await db.prepare("SELECT * FROM cook_recipes WHERE id = ?").bind(id).first();
  if (!r) throw new HttpError(404, "Recipe not found.");
  return r;
}

export async function listCookRecipes(db, user) {
  await ensureCookSeeded(db);
  await requireRead(db, user);
  const rows = (await db.prepare(
    `SELECT c.id, c.slug, c.title, c.category, c.current_version, c.updated_at, c.is_seed, v.data
       FROM cook_recipes c JOIN cook_recipe_versions v ON v.recipe_id = c.id AND v.version = c.current_version ORDER BY c.title COLLATE NOCASE`
  ).all()).results;
  const admin = user.role === "admin";
  return {
    recipes: rows.map((r) => { const d = parse(r.data); return { id: r.id, slug: r.slug, title: r.title, category: r.category, version: r.current_version, updated_at: r.updated_at, is_seed: !!r.is_seed, portion: d.portion, summary: d.summary, ingredients: (d.ingredients || []).slice(0, 4).map((i) => i.name) }; }),
    categories: [...new Set([...COOK_CATEGORIES, ...rows.map((r) => r.category)])],
    can_suggest: await canSuggest(db, user), is_admin: admin, pending: admin ? await pendingCount(db) : undefined, viewer: { name: user.name, device: user.device || null }
  };
}

export async function getCookRecipe(db, user, id) {
  await ensureCookSeeded(db);
  await requireRead(db, user);
  const r = await recipeRow(db, id);
  const v = await db.prepare("SELECT * FROM cook_recipe_versions WHERE recipe_id = ? AND version = ?").bind(r.id, r.current_version).first();
  const out = { id: r.id, slug: r.slug, title: r.title, category: r.category, version: r.current_version, is_seed: !!r.is_seed, data: parse(v.data), updated_at: r.updated_at, can_suggest: await canSuggest(db, user) };
  if (user.role === "admin") {
    out.approved_by = v.approved_by_name;
    out.version_count = (await db.prepare("SELECT COUNT(*) n FROM cook_recipe_versions WHERE recipe_id = ?").bind(r.id).first()).n;
  }
  return out;
}

export async function cookVersionHistory(db, user, id) {
  requireAdmin(user);
  await recipeRow(db, id);
  const rows = (await db.prepare("SELECT version, change_summary, author_name, approved_by_name, admin_edited, created_at FROM cook_recipe_versions WHERE recipe_id = ? ORDER BY version DESC").bind(id).all()).results;
  return { versions: rows.map((x) => ({ ...x, admin_edited: !!x.admin_edited })) };
}

export async function cookVersionDetail(db, user, id, version) {
  requireAdmin(user);
  const r = await recipeRow(db, id);
  const v = await db.prepare("SELECT * FROM cook_recipe_versions WHERE recipe_id = ? AND version = ?").bind(id, version).first();
  if (!v) throw new HttpError(404, "Version not found.");
  const prev = await db.prepare("SELECT data FROM cook_recipe_versions WHERE recipe_id = ? AND version = ?").bind(id, version - 1).first();
  const data = parse(v.data);
  return { version: v.version, current: v.version === r.current_version, change_summary: v.change_summary, author_name: v.author_name, approved_by_name: v.approved_by_name, created_at: v.created_at, data, diff: prev ? diffCook(parse(prev.data), data) : [] };
}

// ---------------- submissions ----------------
async function submissionRow(db, id) {
  const s = await db.prepare("SELECT * FROM cook_submissions WHERE id = ?").bind(id).first();
  if (!s) throw new HttpError(404, "Submission not found.");
  return s;
}
function publicSubmission(s, title) {
  return {
    id: s.id, kind: s.kind, recipe_id: s.recipe_id, base_version: s.base_version, note: s.note, status: s.status, title: title || parse(s.proposed).title || "Recipe",
    submitted_by_name: s.submitted_by_name, submitted_at: s.submitted_at, decided_by_name: s.decided_by_name, decided_at: s.decided_at, decision_note: s.decision_note, result_version: s.result_version
  };
}
async function uniqueSlug(db, title) {
  const base = slugify(title);
  let slug = base, n = 1;
  while (await db.prepare("SELECT 1 x FROM cook_recipes WHERE slug = ?").bind(slug).first()) slug = `${base}-${++n}`;
  return slug;
}
async function createRecipe(db, { data, authorId, authorName, approverId, approverName, summary, adminEdited = false }) {
  const slug = await uniqueSlug(db, data.title);
  const res = await db.prepare("INSERT INTO cook_recipes (slug, title, category, current_version, is_seed, created_by) VALUES (?, ?, ?, 1, 0, ?)").bind(slug, data.title, data.category, authorId).run();
  const id = res.meta.last_row_id;
  await db.prepare("INSERT INTO cook_recipe_versions (recipe_id, version, data, change_summary, author_id, author_name, approved_by, approved_by_name, admin_edited) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, JSON.stringify(data), summary, authorId, authorName, approverId, approverName, adminEdited ? 1 : 0).run();
  return { recipe_id: id, version: 1 };
}
async function addVersion(db, recipe, { data, authorId, authorName, approverId, approverName, summary, adminEdited = false }) {
  const next = recipe.current_version + 1;
  try {
    await db.prepare("INSERT INTO cook_recipe_versions (recipe_id, version, data, change_summary, author_id, author_name, approved_by, approved_by_name, admin_edited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(recipe.id, next, JSON.stringify(data), summary, authorId, authorName, approverId, approverName, adminEdited ? 1 : 0).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) throw new HttpError(409, "Someone else just approved a change to this recipe. Refresh and try again.");
    throw e;
  }
  await db.prepare("UPDATE cook_recipes SET current_version = ?, title = ?, category = ?, updated_at = datetime('now') WHERE id = ?").bind(next, data.title, data.category, recipe.id).run();
  return { recipe_id: recipe.id, version: next };
}

export async function submitCookRecipe(db, user, body) {
  await ensureCookSeeded(db);
  await requireSuggest(db, user);
  const kind = body.kind === "edit" ? "edit" : body.kind === "new" ? "new" : null;
  if (!kind) throw new HttpError(400, "Choose a new recipe or a suggested edit.");
  const note = cleanText(body.note, "Note", 600);
  const data = normalizeCook(body.data);
  const isAdmin = user.role === "admin";
  const recipe = kind === "edit" ? await recipeRow(db, +body.recipe_id) : null;
  if (recipe) {
    const cur = await db.prepare("SELECT data FROM cook_recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipe.id, recipe.current_version).first();
    const changes = diffCook(parse(cur.data), data);
    if (!changes.length) throw new HttpError(400, "That is the same as the current recipe. Change something first.");
    if (isAdmin) {
      const summary = [note, summarizeDiff(changes)].filter(Boolean).join(" · ");
      const out = await addVersion(db, recipe, { data, authorId: user.id, authorName: user.name, approverId: user.id, approverName: user.name, summary });
      const sub = await db.prepare("INSERT INTO cook_submissions (kind, recipe_id, base_version, proposed, note, status, submitted_by, submitted_by_name, decided_by, decided_by_name, decided_at, result_recipe_id, result_version) VALUES ('edit', ?, ?, ?, ?, 'approved', ?, ?, ?, ?, datetime('now'), ?, ?)")
        .bind(recipe.id, recipe.current_version, JSON.stringify(data), note, user.id, user.name, user.id, user.name, out.recipe_id, out.version).run();
      await audit(db, user, "admin_edit", { recipeId: recipe.id, submissionId: sub.meta.last_row_id, detail: `v${out.version}: ${summarizeDiff(changes)}` });
      return { id: sub.meta.last_row_id, status: "approved", recipe_id: out.recipe_id, version: out.version };
    }
    await assertPendingRoom(db, user);
    const sub = await db.prepare("INSERT INTO cook_submissions (kind, recipe_id, base_version, proposed, note, submitted_by, submitted_by_name) VALUES ('edit', ?, ?, ?, ?, ?, ?)")
      .bind(recipe.id, recipe.current_version, JSON.stringify(data), note, user.id, user.name).run();
    await audit(db, user, "submit_edit", { recipeId: recipe.id, submissionId: sub.meta.last_row_id, detail: `${recipe.title} (based on v${recipe.current_version}): ${summarizeDiff(changes)}` });
    return { id: sub.meta.last_row_id, status: "pending" };
  }
  if (isAdmin) {
    const out = await createRecipe(db, { data, authorId: user.id, authorName: user.name, approverId: user.id, approverName: user.name, summary: note || "Added by a manager" });
    const sub = await db.prepare("INSERT INTO cook_submissions (kind, proposed, note, status, submitted_by, submitted_by_name, decided_by, decided_by_name, decided_at, result_recipe_id, result_version) VALUES ('new', ?, ?, 'approved', ?, ?, ?, ?, datetime('now'), ?, 1)")
      .bind(JSON.stringify(data), note, user.id, user.name, user.id, user.name, out.recipe_id).run();
    await audit(db, user, "admin_create", { recipeId: out.recipe_id, submissionId: sub.meta.last_row_id, detail: data.title });
    return { id: sub.meta.last_row_id, status: "approved", recipe_id: out.recipe_id, version: 1 };
  }
  await assertPendingRoom(db, user);
  const sub = await db.prepare("INSERT INTO cook_submissions (kind, proposed, note, submitted_by, submitted_by_name) VALUES ('new', ?, ?, ?, ?)").bind(JSON.stringify(data), note, user.id, user.name).run();
  await audit(db, user, "submit_new", { submissionId: sub.meta.last_row_id, detail: data.title });
  return { id: sub.meta.last_row_id, status: "pending" };
}
async function assertPendingRoom(db, user) {
  const n = (await db.prepare("SELECT COUNT(*) n FROM cook_submissions WHERE status = 'pending' AND submitted_by = ?").bind(user.id).first()).n;
  if (n >= 25) throw new HttpError(429, "You have a lot waiting for approval. Ask a manager to review them first.");
}

export async function myCookSubmissions(db, user) {
  await requireSuggest(db, user);
  const rows = (await db.prepare("SELECT * FROM cook_submissions WHERE submitted_by = ? ORDER BY id DESC LIMIT 50").bind(user.id).all()).results;
  return { submissions: rows.map((s) => publicSubmission(s)) };
}
export async function withdrawCookSubmission(db, user, id) {
  const s = await submissionRow(db, id);
  if (s.submitted_by !== user.id) throw new HttpError(403, "That isn't your submission.");
  if (s.status !== "pending") throw new HttpError(409, "That was already decided.");
  await db.prepare("UPDATE cook_submissions SET status = 'withdrawn', decided_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(id).run();
  await audit(db, user, "withdraw", { recipeId: s.recipe_id, submissionId: id, detail: parse(s.proposed).title });
  return { ok: true };
}
export async function pendingCount(db) { return (await db.prepare("SELECT COUNT(*) n FROM cook_submissions WHERE status = 'pending'").first()).n; }

export async function listCookSubmissions(db, user, status = "pending") {
  requireAdmin(user);
  const st = ["pending", "approved", "rejected", "withdrawn"].includes(status) ? status : "pending";
  const rows = (await db.prepare("SELECT * FROM cook_submissions WHERE status = ? ORDER BY submitted_at DESC, id DESC LIMIT 100").bind(st).all()).results;
  return { submissions: rows.map((s) => publicSubmission(s)), pending: await pendingCount(db) };
}

export async function cookSubmissionDetail(db, user, id) {
  requireAdmin(user);
  const s = await submissionRow(db, id);
  const proposed = parse(s.proposed);
  let current = null, currentVersion = null, recipe = null;
  if (s.kind === "edit") {
    recipe = await recipeRow(db, s.recipe_id);
    const cur = await db.prepare("SELECT data FROM cook_recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipe.id, recipe.current_version).first();
    current = parse(cur.data); currentVersion = recipe.current_version;
  }
  const finalData = s.approved_data ? parse(s.approved_data) : proposed;
  return {
    ...publicSubmission(s, proposed.title), proposed, final: finalData, current, current_version: currentVersion, recipe_title: recipe ? recipe.title : null,
    stale: s.kind === "edit" && s.status === "pending" && s.base_version !== currentVersion, diff: s.kind === "edit" ? diffCook(current, finalData) : []
  };
}

export async function decideCookSubmission(db, user, id, body) {
  requireAdmin(user);
  const s = await submissionRow(db, id);
  if (s.status !== "pending") throw new HttpError(409, "This was already decided.");
  const note = cleanText(body.note, "Note", 600);
  if (body.decision === "reject") {
    if (!note) throw new HttpError(400, "Add a note so they know why.");
    const r = await db.prepare("UPDATE cook_submissions SET status = 'rejected', decided_by = ?, decided_by_name = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ? AND status = 'pending'").bind(user.id, user.name, note, id).run();
    if (!r.meta.changes) throw new HttpError(409, "This was already decided.");
    await audit(db, user, "reject", { recipeId: s.recipe_id, submissionId: id, detail: `${parse(s.proposed).title}: ${note}` });
    return { ok: true, status: "rejected" };
  }
  if (body.decision !== "approve") throw new HttpError(400, "Choose approve or reject.");
  const edited = body.data !== undefined && body.data !== null;
  const data = normalizeCook(edited ? body.data : parse(s.proposed));
  const adminEdited = edited && JSON.stringify(data) !== JSON.stringify(normalizeCook(parse(s.proposed)));
  const claim = await db.prepare("UPDATE cook_submissions SET status = 'approved', decided_by = ?, decided_by_name = ?, decided_at = datetime('now'), decision_note = ?, approved_data = ? WHERE id = ? AND status = 'pending'")
    .bind(user.id, user.name, note || null, adminEdited ? JSON.stringify(data) : null, id).run();
  if (!claim.meta.changes) throw new HttpError(409, "This was already decided.");
  let out;
  try {
    if (s.kind === "new") out = await createRecipe(db, { data, authorId: s.submitted_by, authorName: s.submitted_by_name, approverId: user.id, approverName: user.name, summary: s.note || "New recipe", adminEdited });
    else {
      const recipe = await recipeRow(db, s.recipe_id);
      const cur = await db.prepare("SELECT data FROM cook_recipe_versions WHERE recipe_id = ? AND version = ?").bind(recipe.id, recipe.current_version).first();
      const changes = diffCook(parse(cur.data), data);
      if (!changes.length) throw new HttpError(409, "This suggestion matches the current recipe already.");
      out = await addVersion(db, recipe, { data, authorId: s.submitted_by, authorName: s.submitted_by_name, approverId: user.id, approverName: user.name, summary: [s.note, summarizeDiff(changes)].filter(Boolean).join(" · "), adminEdited });
    }
  } catch (e) {
    await db.prepare("UPDATE cook_submissions SET status = 'pending', decided_by = NULL, decided_by_name = NULL, decided_at = NULL, decision_note = NULL, approved_data = NULL WHERE id = ?").bind(id).run();
    throw e;
  }
  await db.prepare("UPDATE cook_submissions SET result_recipe_id = ?, result_version = ? WHERE id = ?").bind(out.recipe_id, out.version, id).run();
  await audit(db, user, adminEdited ? "approve_edited" : "approve", { recipeId: out.recipe_id, submissionId: id, detail: `${data.title} → v${out.version}${note ? `: ${note}` : ""}` });
  return { ok: true, status: "approved", recipe_id: out.recipe_id, version: out.version };
}

export async function listCookAudit(db, user) {
  requireAdmin(user);
  const rows = (await db.prepare("SELECT a.*, r.title AS recipe_title FROM cook_audit a LEFT JOIN cook_recipes r ON r.id = a.recipe_id ORDER BY a.id DESC LIMIT 150").all()).results;
  return { audit: rows };
}

// ---------------- routes ----------------
export function registerCookRecipeRoutes(route) {
  route("GET", "/api/cook-recipes/access", "any", async ({ env, user }) => json({ allowed: await canRead(env.DB, user) }));
  route("GET", "/api/cook-recipes", "any", async ({ env, user }) => json(await listCookRecipes(env.DB, user)));
  route("GET", "/api/cook-recipes/:id", "any", async ({ env, user, params }) => json(await getCookRecipe(env.DB, user, +params.id)));
  route("GET", "/api/cook-recipes/:id/versions", "any", async ({ env, user, params }) => json(await cookVersionHistory(env.DB, user, +params.id)));
  route("GET", "/api/cook-recipes/:id/versions/:v", "any", async ({ env, user, params }) => json(await cookVersionDetail(env.DB, user, +params.id, +params.v)));
  route("POST", "/api/cook-submissions", "any", async ({ env, user, request }) => json(await submitCookRecipe(env.DB, user, await readJson(request)), 201));
  route("GET", "/api/cook-submissions/mine", "any", async ({ env, user }) => json(await myCookSubmissions(env.DB, user)));
  route("GET", "/api/cook-submissions", "any", async ({ env, user, url }) => json(await listCookSubmissions(env.DB, user, url.searchParams.get("status") || "pending")));
  route("GET", "/api/cook-submissions/:id", "any", async ({ env, user, params }) => json(await cookSubmissionDetail(env.DB, user, +params.id)));
  route("POST", "/api/cook-submissions/:id/withdraw", "any", async ({ env, user, params }) => json(await withdrawCookSubmission(env.DB, user, +params.id)));
  route("POST", "/api/cook-submissions/:id/decide", "any", async ({ env, user, params, request }) => json(await decideCookSubmission(env.DB, user, +params.id, await readJson(request))));
  route("GET", "/api/cook-audit", "any", async ({ env, user }) => json(await listCookAudit(env.DB, user)));
}
