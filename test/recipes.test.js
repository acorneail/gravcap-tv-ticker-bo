import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { IBA_DRINKS } from "../src/data/ibaDrinks.js";
import { BREWING_RECIPES } from "../src/data/brewingSeed.js";
import { diffRecipe, wordDiff, mlToOzText, summarizeDiff } from "../public/js/shared/recipeDiff.js";
import { normalizeDrink, normalizeBrewing } from "../src/recipes.js";

const ORIGIN = "https://app.test";
const REQUIRED_STAGES = ["Pre-brew cleaning", "Milling", "Mash", "Lauter & sparge", "Boil & hops", "Whirlpool", "Knockout & chilling", "Oxygenation & pitching", "Fermentation", "Crash", "Transfer", "Carbonation", "Kegging", "Post-brew CIP"];

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") } };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = {
    admin: await mk("a@x.com", "Aaron", "admin"), admin2: await mk("m@x.com", "Michelle", "admin"),
    bar: await mk("bar@x.com", "Bea Bartender", "employee"), brew: await mk("brew@x.com", "Bo Brewer", "employee"),
    both: await mk("both@x.com", "Bo Both", "employee"), cook: await mk("cook@x.com", "Cy Cook", "employee"),
    server: await mk("srv@x.com", "Sam Server", "employee"), none: await mk("none@x.com", "Nina New", "employee")
  };
  const grant = (id, ...g) => Promise.all(g.map((x) => db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, x).run()));
  await grant(ids.bar, "bartender"); await grant(ids.brew, "brewer"); await grant(ids.both, "bartender", "brewer");
  await grant(ids.cook, "cook"); await grant(ids.server, "server");
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, {
      method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    }), env);
    let body = null; try { body = await res.json(); } catch { /* no body */ }
    return { status: res.status, body };
  };
  return { db, env, ids, call };
}

const drinkBody = (o = {}) => ({
  title: "Gravel Pit Old Fashioned", category: "House drinks", glass: "Rocks glass", technique: "Stir",
  ingredients: [{ name: "Bourbon", amount: "2", unit: "oz" }, { name: "Maple syrup", amount: "0.25", unit: "oz" }, { name: "Angostura bitters", amount: "2", unit: "dashes" }],
  method: ["Stir with ice.", "Strain over a large cube."], garnish: "Orange peel", notes: [], ...o
});

async function beerBody(call, o = {}) {
  const list = (await call("brew", "GET", "/api/recipes?book=brewing")).body.recipes;
  const r = (await call("brew", "GET", `/api/recipes/${list.find((x) => x.slug === "starter-american-pale-ale").id}`)).body;
  return { ...r.data, ...o };
}

test("seed data: IBA list and starter brewing recipes are complete", async () => {
  assert.equal(IBA_DRINKS.length, 102);
  for (const d of IBA_DRINKS) {
    assert.ok(d.title && d.ingredients.length >= 2 && d.method.length >= 1 && d.glass && d.garnish, d.title);
    assert.ok(d.ingredients.every((i) => i.name && (i.ml || i.measure)), `${d.title} amounts`);
    assert.ok(d.ingredients.every((i) => !i.ml || /oz$/.test(i.oz)), `${d.title} oz`);
    assert.match(d.source_url, /^https:\/\/iba-world\.com\/iba-cocktail\//);
  }
  assert.equal(new Set(IBA_DRINKS.map((d) => d.slug)).size, 102);
  const old = IBA_DRINKS.find((d) => d.slug === "old-fashioned");
  assert.equal(old.ingredients[0].ml, 45); assert.equal(old.ingredients[0].oz, "1½ oz");
  assert.equal(BREWING_RECIPES.filter((r) => r.kind === "beer").length, 4);
  assert.equal(BREWING_RECIPES.filter((r) => r.kind === "wine").length, 2);
  for (const r of BREWING_RECIPES) {
    const ids = r.steps.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length, `${r.slug} unique step ids`);
    assert.ok(r.targets.og && r.targets.fg && r.targets.abv, `${r.slug} targets`);
    assert.ok(r.steps.some((s) => s.stage === "Pre-brew cleaning") && r.steps.some((s) => s.stage === "Post-brew CIP"), `${r.slug} cleaning`);
    if (r.kind === "beer") for (const st of REQUIRED_STAGES) assert.ok(r.steps.some((s) => s.stage === st), `${r.slug} has ${st}`);
    assert.ok(!JSON.stringify(r).toLowerCase().includes("permit"), "no permit warnings in recipes");
  }
  for (const r of BREWING_RECIPES.filter((x) => /ipa|pale/.test(x.slug))) assert.ok(r.steps.some((s) => s.stage === "Dry hop"), `${r.slug} dry hop`);
});

test("seeding loads once and is idempotent", async () => {
  const { db, call } = await setup();
  assert.equal((await call("admin", "GET", "/api/recipes?book=drink")).body.recipes.length, 102);
  assert.equal((await call("admin", "GET", "/api/recipes?book=drink")).body.recipes.length, 102);
  assert.equal((await call("admin", "GET", "/api/recipes?book=brewing")).body.recipes.length, 6);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM recipe_versions").first()).n, 108);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM recipe_audit WHERE action = 'seed'").first()).n, 1);
});

test("role access: bartenders see drinks, brewers see brewing, admins see all, others get 403", async () => {
  const { call } = await setup();
  const drink = (await call("admin", "GET", "/api/recipes?book=drink")).body.recipes[0];
  const brewing = (await call("admin", "GET", "/api/recipes?book=brewing")).body.recipes[0];
  const matrix = {
    admin: [200, 200], bar: [200, 403], brew: [403, 200], both: [200, 200], cook: [403, 403], server: [403, 403], none: [403, 403]
  };
  for (const [who, [d, b]] of Object.entries(matrix)) {
    assert.equal((await call(who, "GET", "/api/recipes?book=drink")).status, d, `${who} drink list`);
    assert.equal((await call(who, "GET", "/api/recipes?book=brewing")).status, b, `${who} brewing list`);
    assert.equal((await call(who, "GET", `/api/recipes/${drink.id}`)).status, d, `${who} drink detail`);
    assert.equal((await call(who, "GET", `/api/recipes/${brewing.id}`)).status, b, `${who} brewing detail`);
    assert.equal((await call(who, "GET", `/api/batches`)).status, b, `${who} batches list`);
    assert.equal((await call(who, "POST", "/api/batches", { recipe_id: brewing.id })).status, b === 200 ? 201 : 403, `${who} new batch`);
  }
  assert.equal((await call(null, "GET", "/api/recipes?book=drink")).status, 401);
  assert.equal((await call("bar", "GET", "/api/recipes?book=nope")).status, 400);
  // the book list tells each person which books exist for them; nothing unfinished is offered
  assert.deepEqual((await call("bar", "GET", "/api/recipes/books")).body.books, ["drink"]);
  assert.deepEqual((await call("brew", "GET", "/api/recipes/books")).body.books, ["brewing"]);
  assert.deepEqual((await call("cook", "GET", "/api/recipes/books")).body.books, []);
  assert.deepEqual((await call("none", "GET", "/api/recipes/books")).body.books, []);
  assert.deepEqual((await call("admin", "GET", "/api/recipes/books")).body.books, ["drink", "brewing"]);
  // the wrong role cannot submit into the other book either
  assert.equal((await call("bar", "POST", "/api/recipe-submissions", { kind: "new", book: "brewing", data: {} })).status, 403);
  assert.equal((await call("cook", "POST", "/api/recipe-submissions", { kind: "new", book: "drink", data: drinkBody() })).status, 403);
  assert.equal((await call("brew", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: drink.id, data: drinkBody() })).status, 403);
});

test("only admins see the queue, history, audit and group tools", async () => {
  const { call, ids } = await setup();
  const brewing = (await call("admin", "GET", "/api/recipes?book=brewing")).body.recipes[0];
  for (const who of ["bar", "brew", "both", "cook", "server", "none"]) {
    for (const [m, p, b] of [["GET", "/api/recipe-submissions"], ["GET", "/api/recipe-submissions/1"], ["POST", "/api/recipe-submissions/1/decide", { decision: "approve" }], ["GET", "/api/recipe-audit"], ["GET", `/api/recipes/${brewing.id}/versions`], ["GET", `/api/recipes/${brewing.id}/versions/1`], ["GET", "/api/groups"], ["PUT", `/api/users/${ids.none}/groups`, { groups: ["brewer"] }]]) {
      assert.equal((await call(who, m, p, b)).status, 403, `${who} ${m} ${p}`);
    }
  }
  assert.equal((await call(null, "GET", "/api/recipe-submissions")).status, 401);
});

test("admins assign groups (several per person) and access follows", async () => {
  const { call, ids, db } = await setup();
  assert.equal((await call("none", "GET", "/api/recipes?book=drink")).status, 403);
  assert.equal((await call("admin", "PUT", `/api/users/${ids.none}/groups`, { groups: ["bartender", "brewer", "cook"] })).status, 200);
  assert.equal((await call("none", "GET", "/api/recipes?book=drink")).status, 200);
  assert.equal((await call("none", "GET", "/api/recipes?book=brewing")).status, 200);
  assert.deepEqual((await call("admin", "GET", "/api/groups")).body.groups[ids.none].sort(), ["bartender", "brewer", "cook"]);
  assert.equal((await call("admin", "PUT", `/api/users/${ids.none}/groups`, { groups: ["cook"] })).status, 200);
  assert.equal((await call("none", "GET", "/api/recipes?book=brewing")).status, 403);
  assert.equal((await call("admin", "PUT", `/api/users/${ids.none}/groups`, { groups: ["chef"] })).status, 400);
  assert.equal((await call("admin", "PUT", `/api/users/9999/groups`, { groups: [] })).status, 404);
  const log = (await db.prepare("SELECT detail FROM recipe_audit WHERE action = 'groups_changed' ORDER BY id").all()).results.map((r) => r.detail);
  assert.equal(log.length, 2);
  assert.match(log[0], /Nina New: none → bartender, brewer, cook/);
});

test("new recipe: waits in the queue, invisible until approved, then v1 for everyone in the role", async () => {
  const { call, db } = await setup();
  const sub = await call("bar", "POST", "/api/recipe-submissions", { kind: "new", book: "drink", data: drinkBody(), note: "Our house old fashioned" });
  assert.equal(sub.status, 201); assert.equal(sub.body.status, "pending");
  const before = (await call("both", "GET", "/api/recipes?book=drink")).body.recipes;
  assert.equal(before.length, 102);
  assert.ok(!before.some((r) => r.title === "Gravel Pit Old Fashioned"));
  const q = await call("admin", "GET", "/api/recipe-submissions?status=pending");
  assert.equal(q.body.submissions.length, 1); assert.equal(q.body.pending, 1);
  assert.equal(q.body.submissions[0].submitted_by_name, "Bea Bartender");
  assert.equal((await call("bar", "GET", "/api/recipe-submissions/mine")).body.submissions[0].status, "pending");
  assert.equal((await call("both", "GET", "/api/recipe-submissions/mine")).body.submissions.length, 0, "people only see their own");
  const ok = await call("admin", "POST", `/api/recipe-submissions/${sub.body.id}/decide`, { decision: "approve", note: "Love it" });
  assert.equal(ok.status, 200); assert.equal(ok.body.version, 1);
  const after = (await call("both", "GET", "/api/recipes?book=drink")).body.recipes;
  assert.equal(after.length, 103);
  const rec = (await call("bar", "GET", `/api/recipes/${ok.body.recipe_id}`)).body;
  assert.equal(rec.data.ingredients[0].ml, 60); assert.equal(rec.data.ingredients[0].oz, "2 oz");
  assert.equal(rec.data.ingredients[2].measure, "2 dashes");
  assert.equal(rec.approved_by, undefined, "employees don't see who approved");
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${sub.body.id}/decide`, { decision: "approve" })).status, 409, "no double approval");
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM recipe_versions WHERE recipe_id = ?").bind(ok.body.recipe_id).first()).n, 1);
  const actions = (await db.prepare("SELECT action FROM recipe_audit ORDER BY id").all()).results.map((r) => r.action);
  assert.deepEqual(actions.filter((a) => a !== "seed"), ["submit_new", "approve"]);
});

test("suggested edit: diff, approve creates v2, history is kept, employees only ever see the current version", async () => {
  const { call, db } = await setup();
  const list = (await call("bar", "GET", "/api/recipes?book=drink")).body.recipes;
  const margarita = list.find((r) => r.slug === "iba-margarita");
  const cur = (await call("bar", "GET", `/api/recipes/${margarita.id}`)).body;
  assert.equal(cur.version, 1);
  const edited = { ...cur.data, garnish: "Salt rim and a lime wheel", ingredients: cur.data.ingredients.map((i) => (i.name.toLowerCase().includes("lime") ? { ...i, ml: 20, oz: undefined } : i)) };
  const sug = await call("bar", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: margarita.id, data: edited, note: "Less sour" });
  assert.equal(sug.status, 201);
  assert.equal((await call("brew", "GET", `/api/recipes/${margarita.id}`)).status, 403);
  assert.equal((await call("bar", "GET", `/api/recipes/${margarita.id}`)).body.version, 1, "still v1 before approval");
  const detail = (await call("admin", "GET", `/api/recipe-submissions/${sug.body.id}`)).body;
  assert.equal(detail.kind, "edit"); assert.equal(detail.stale, false);
  assert.ok(detail.diff.some((d) => d.label === "Garnish" && d.type === "changed" && d.after === "Salt rim and a lime wheel"));
  assert.ok(detail.diff.some((d) => d.section === "Ingredients" && d.type === "changed" && /20 ml/.test(d.after)));
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${sug.body.id}/decide`, { decision: "approve" })).body.version, 2);
  const now = (await call("bar", "GET", `/api/recipes/${margarita.id}`)).body;
  assert.equal(now.version, 2); assert.equal(now.data.garnish, "Salt rim and a lime wheel");
  // history: admin only
  assert.equal((await call("bar", "GET", `/api/recipes/${margarita.id}/versions`)).status, 403);
  assert.equal((await call("bar", "GET", `/api/recipes/${margarita.id}/versions/1`)).status, 403);
  const hist = (await call("admin", "GET", `/api/recipes/${margarita.id}/versions`)).body.versions;
  assert.deepEqual(hist.map((v) => v.version), [2, 1]);
  assert.equal(hist[0].author_name, "Bea Bartender"); assert.equal(hist[0].approved_by_name, "Aaron"); assert.match(hist[0].change_summary, /Less sour/);
  const v1 = (await call("admin", "GET", `/api/recipes/${margarita.id}/versions/1`)).body;
  assert.equal(v1.data.garnish, cur.data.garnish, "v1 is kept exactly");
  const v2 = (await call("admin", "GET", `/api/recipes/${margarita.id}/versions/2`)).body;
  assert.ok(v2.diff.length >= 2);
  // an identical suggestion is rejected as a no-op
  assert.equal((await call("bar", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: margarita.id, data: now.data })).status, 400);
  assert.equal((await db.prepare("SELECT version FROM recipe_versions WHERE recipe_id = ? ORDER BY version").bind(margarita.id).all()).results.length, 2);
});

test("reject needs a note, keeps the recipe unchanged, and the person sees why", async () => {
  const { call } = await setup();
  const id = (await call("bar", "GET", "/api/recipes?book=drink")).body.recipes.find((r) => r.slug === "iba-negroni").id;
  const cur = (await call("bar", "GET", `/api/recipes/${id}`)).body.data;
  const sug = await call("bar", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: id, data: { ...cur, garnish: "Pickle" } });
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${sug.body.id}/decide`, { decision: "reject" })).status, 400);
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${sug.body.id}/decide`, { decision: "reject", note: "Not a negroni garnish" })).status, 200);
  assert.equal((await call("bar", "GET", `/api/recipes/${id}`)).body.version, 1);
  const mine = (await call("bar", "GET", "/api/recipe-submissions/mine")).body.submissions[0];
  assert.equal(mine.status, "rejected"); assert.equal(mine.decision_note, "Not a negroni garnish");
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${sug.body.id}/decide`, { decision: "approve" })).status, 409, "decided submissions are final");
  assert.equal((await call("admin", "GET", "/api/recipe-submissions?status=rejected")).body.submissions.length, 1);
});

test("edit-then-approve saves the manager's version and marks it", async () => {
  const { call, db } = await setup();
  const id = (await call("bar", "GET", "/api/recipes?book=drink")).body.recipes.find((r) => r.slug === "iba-daiquiri").id;
  const cur = (await call("bar", "GET", `/api/recipes/${id}`)).body.data;
  const sug = await call("bar", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: id, data: { ...cur, garnish: "Lime wheel and a cherry" }, note: "fancier" });
  const detail = (await call("admin", "GET", `/api/recipe-submissions/${sug.body.id}`)).body;
  const final = { ...detail.proposed, garnish: "Lime wheel" };
  const ok = await call("admin", "POST", `/api/recipe-submissions/${sug.body.id}/decide`, { decision: "approve", data: final, note: "Dropped the cherry" });
  assert.equal(ok.status, 200);
  assert.equal((await call("bar", "GET", `/api/recipes/${id}`)).body.data.garnish, "Lime wheel");
  assert.equal((await db.prepare("SELECT admin_edited FROM recipe_versions WHERE recipe_id = ? AND version = 2").bind(id).first()).admin_edited, 1);
  const hist = (await call("admin", "GET", `/api/recipes/${id}/versions`)).body.versions;
  assert.equal(hist[0].admin_edited, true);
  assert.ok((await db.prepare("SELECT 1 x FROM recipe_audit WHERE action = 'approve_edited'").first()));
  const sub = (await call("admin", "GET", `/api/recipe-submissions/${sug.body.id}`)).body;
  assert.equal(sub.proposed.garnish, "Lime wheel and a cherry", "what they asked for is kept");
  assert.equal(sub.final.garnish, "Lime wheel");
});

test("a suggestion made on an older version is flagged as stale", async () => {
  const { call } = await setup();
  const id = (await call("bar", "GET", "/api/recipes?book=drink")).body.recipes.find((r) => r.slug === "iba-mojito").id;
  const cur = (await call("bar", "GET", `/api/recipes/${id}`)).body.data;
  const a = await call("bar", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: id, data: { ...cur, garnish: "Mint sprig only" } });
  const b = await call("both", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: id, data: { ...cur, glass: "Collins glass" } });
  await call("admin", "POST", `/api/recipe-submissions/${a.body.id}/decide`, { decision: "approve" });
  const stale = (await call("admin", "GET", `/api/recipe-submissions/${b.body.id}`)).body;
  assert.equal(stale.stale, true); assert.equal(stale.current_version, 2); assert.equal(stale.base_version, 1);
  assert.ok(stale.diff_from_base);
  // approving still works and builds v3 on top of v2
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${b.body.id}/decide`, { decision: "approve" })).body.version, 3);
});

test("people can withdraw their own pending suggestion, not someone else's", async () => {
  const { call } = await setup();
  const s = await call("bar", "POST", "/api/recipe-submissions", { kind: "new", book: "drink", data: drinkBody() });
  assert.equal((await call("both", "POST", `/api/recipe-submissions/${s.body.id}/withdraw`)).status, 403);
  assert.equal((await call("bar", "POST", `/api/recipe-submissions/${s.body.id}/withdraw`)).status, 200);
  assert.equal((await call("admin", "GET", "/api/recipe-submissions")).body.submissions.length, 0);
  assert.equal((await call("admin", "POST", `/api/recipe-submissions/${s.body.id}/decide`, { decision: "approve" })).status, 409);
});

test("managers publish directly (still versioned and audited)", async () => {
  const { call, db } = await setup();
  const made = await call("admin", "POST", "/api/recipe-submissions", { kind: "new", book: "drink", data: drinkBody({ title: "Aaron's Special" }) });
  assert.equal(made.body.status, "approved");
  const id = made.body.recipe_id;
  const cur = (await call("admin", "GET", `/api/recipes/${id}`)).body.data;
  const e = await call("admin", "POST", "/api/recipe-submissions", { kind: "edit", recipe_id: id, data: { ...cur, garnish: "Lemon twist" } });
  assert.equal(e.body.version, 2);
  assert.equal((await call("bar", "GET", `/api/recipes/${id}`)).body.data.garnish, "Lemon twist");
  const acts = (await db.prepare("SELECT action FROM recipe_audit WHERE action LIKE 'admin_%' ORDER BY id").all()).results.map((r) => r.action);
  assert.deepEqual(acts, ["admin_create", "admin_edit"]);
  const log = (await call("admin", "GET", "/api/recipe-audit")).body.audit;
  assert.ok(log.length >= 3 && log[0].actor_name === "Aaron");
});

test("brewing: new recipe needs cleaning steps; approved wine and beer appear for brewers only", async () => {
  const { call } = await setup();
  const body = await beerBody(call, { title: "Test Brown Ale" });
  const noClean = { ...body, steps: body.steps.filter((s) => s.stage !== "Post-brew CIP") };
  const bad = await call("brew", "POST", "/api/recipe-submissions", { kind: "new", book: "brewing", data: noClean });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /Post-brew CIP/);
  const good = await call("brew", "POST", "/api/recipe-submissions", { kind: "new", book: "brewing", data: body, note: "Brown ale try" });
  assert.equal(good.status, 201);
  assert.equal((await call("bar", "GET", `/api/recipe-submissions/${good.body.id}`)).status, 403);
  const ok = await call("admin", "POST", `/api/recipe-submissions/${good.body.id}/decide`, { decision: "approve" });
  const rec = (await call("brew", "GET", `/api/recipes/${ok.body.recipe_id}`)).body;
  assert.equal(rec.data.steps.length, body.steps.length); assert.ok(rec.equipment.confirmed.length >= 3);
  assert.equal((await call("bar", "GET", `/api/recipes/${ok.body.recipe_id}`)).status, 403);
  assert.equal((await call("brew", "GET", "/api/recipes?book=brewing")).body.recipes.length, 7);
});

test("input checks: drink and brewing validation", () => {
  assert.throws(() => normalizeDrink({ title: "", ingredients: [{ name: "x", amount: 1, unit: "oz" }], method: ["a"] }), { status: 400 });
  assert.throws(() => normalizeDrink({ title: "X", ingredients: [], method: ["a"] }), { status: 400 });
  assert.throws(() => normalizeDrink({ title: "X", ingredients: [{ name: "Gin", amount: "0", unit: "oz" }], method: ["a"] }), { status: 400 });
  assert.throws(() => normalizeDrink({ title: "X", ingredients: [{ name: "Gin", amount: "1", unit: "oz" }], method: [] }), { status: 400 });
  const d = normalizeDrink({ title: "X", ingredients: [{ name: "Gin", amount: "1.5", unit: "oz" }, { name: "Soda", amount: "", unit: "top up" }], method: "Stir.\nStrain." });
  assert.equal(d.ingredients[0].ml, 45); assert.equal(d.ingredients[0].oz, "1½ oz"); assert.equal(d.ingredients[1].measure, "top up"); assert.equal(d.method.length, 2);
  assert.throws(() => normalizeBrewing({ title: "X", ingredients: [{ name: "m" }], steps: [{ stage: "Mash", title: "t" }] }), { status: 400 });
  assert.throws(() => normalizeBrewing({ title: "X", ingredients: [{ name: "m" }], steps: [{ stage: "Nonsense", title: "t" }] }), { status: 400 });
});

test("diff helpers", () => {
  assert.equal(mlToOzText(45), "1½ oz"); assert.equal(mlToOzText(15), "½ oz"); assert.equal(mlToOzText(22.5), "¾ oz"); assert.equal(mlToOzText(10), "⅓ oz");
  const w = wordDiff("shake with ice", "stir with ice cubes");
  assert.deepEqual(w.filter((x) => x.op === "del").map((x) => x.text), ["shake"]);
  assert.deepEqual(w.filter((x) => x.op === "add" && x.text.trim()).map((x) => x.text), ["stir", "cubes"]);
  const a = { title: "T", kind: "beer", targets: { og: "1.050" }, ingredients: [{ group: "Hops", name: "Cascade", amount: "2 lb", note: "10 min" }], steps: [{ id: "s1", stage: "Mash", title: "Mash in", detail: "152F" }, { id: "s2", stage: "Boil & hops", title: "Boil", detail: "60 min" }, { id: "s3", stage: "Crash", title: "Crash", detail: "" }] };
  const b = { ...a, targets: { og: "1.052" }, ingredients: [{ group: "Hops", name: "Cascade", amount: "3 lb", note: "10 min" }, { group: "Hops", name: "Citra", amount: "1 lb", note: "" }], steps: [{ id: "s1", stage: "Mash", title: "Mash in", detail: "154F" }, { id: "s3", stage: "Crash", title: "Crash", detail: "" }, { id: "s2", stage: "Boil & hops", title: "Boil", detail: "60 min" }, { id: "n1", stage: "Mash", title: "Iodine test", detail: "" }] };
  const d = diffRecipe("brewing", a, b);
  assert.ok(d.some((x) => x.section === "Targets" && x.label === "OG" && x.after === "1.052"));
  assert.ok(d.some((x) => x.type === "added" && x.label === "Citra"));
  assert.ok(d.some((x) => x.type === "changed" && x.label === "Cascade"));
  assert.ok(d.some((x) => x.type === "changed" && /Mash in: Instructions/.test(x.label)));
  assert.ok(d.some((x) => x.type === "added" && x.label === "Iodine test"));
  assert.ok(d.some((x) => x.type === "moved"));
  assert.equal(summarizeDiff(diffRecipe("brewing", a, a)), "No changes");
});

import { drinkToForm, formToDrink, brewingToForm, formToBrewing } from "../public/js/shared/recipeForm.js";
test("opening a recipe in the edit form and saving it unchanged produces no differences", () => {
  for (const d of IBA_DRINKS) {
    const stored = normalizeDrink({ title: d.title, category: d.category, glass: d.glass, technique: d.technique, ingredients: d.ingredients, method: d.method, garnish: d.garnish, notes: d.notes });
    const back = normalizeDrink(formToDrink(drinkToForm(stored)));
    assert.deepEqual(diffRecipe("drink", stored, back), [], d.title);
    assert.deepEqual(back.ingredients, stored.ingredients, d.title);
  }
  for (const r of BREWING_RECIPES) {
    const stored = normalizeBrewing({ ...r, batch: undefined });
    const back = normalizeBrewing(formToBrewing(brewingToForm(stored)));
    assert.deepEqual(diffRecipe("brewing", stored, back), [], r.slug);
  }
});
