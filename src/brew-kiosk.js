// Brew iPad: a paired "brew" device (devices / device_sessions from 0006) plus a per-brewer sign-in on top
// (pick your name, enter your personal PIN). A kiosk brewer can reach ONLY the batch endpoints under /api/kiosk,
// acts as an employee (never a manager), and is locked after 10 minutes without use (the checklist stays on the iPad).
import { HttpError, json, readJson, parseCookies } from "./lib/http.js";
import { randomToken, sha256, hashPassword, verifyPassword } from "./lib/crypto.js";
import { getDevice } from "./devices.js";
import { audit, groupsOf, listRecipes, requireAdmin } from "./recipes.js";
import { listBatches, getBatch, createBatch, checkStep, completeBatch, previewBatchId } from "./batches.js";
import { pendingRequired } from "./hr-docs.js";
import { previewOf } from "./preview.js";

export const BREWER_COOKIE = "gc_brewer";
export const IDLE_MS = 10 * 60 * 1000;
export const HARD_MS = 12 * 3600 * 1000;
export const MAX_TRIES = 5;
export const LOCK_MS = 5 * 60 * 1000;
export const asDate = (v) => new Date(String(v).includes("T") ? v : String(v).replace(" ", "T") + "Z");

const brewerCookie = (token, maxAge = HARD_MS / 1000) => `${BREWER_COOKIE}=${token}; Path=/api/kiosk; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

/** The paired brew iPad making this request, or null. Uses the device login from devices.js (cookie, expiry, revoke). */
export async function brewDevice(db, request) {
  const d = await getDevice(db, request);
  return d && d.kind === "brew" ? { id: d.id, name: d.name } : null;
}

async function requireDevice(db, request) {
  const d = await brewDevice(db, request);
  if (!d) throw new HttpError(401, "This iPad isn't set up as a Brew iPad yet. Ask a manager to pair it.");
  return d;
}

/** The brewer signed in on this iPad, as an employee-level user. `touch` marks activity (not for background refreshes). */
export async function brewerPrincipal(db, request, { touch = false } = {}) {
  const dev = await requireDevice(db, request);
  const pv = previewOf(request);
  if (pv) return { id: pv.owner.id, name: pv.owner.name, email: pv.owner.email, role: "admin", kiosk: true, device_id: 0, device_name: "Owner preview", preview: true };
  const tok = parseCookies(request)[BREWER_COOKIE];
  if (!tok || tok.length > 100) throw new HttpError(401, "Pick your name to sign in.");
  const th = await sha256(tok);
  const row = await db.prepare(
    `SELECT s.last_active_at, s.expires_at, s.device_id, u.id, u.name, u.email FROM brewer_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND u.disabled = 0`
  ).bind(th).first();
  if (!row || row.device_id !== dev.id) throw new HttpError(401, "Pick your name to sign in.");
  const now = Date.now();
  if (now - asDate(row.last_active_at).getTime() > IDLE_MS || now > asDate(row.expires_at).getTime()) {
    await db.prepare("DELETE FROM brewer_sessions WHERE token_hash = ?").bind(th).run();
    await audit(db, { id: row.id, name: row.name }, "kiosk_idle_signout", { detail: `${dev.name}: signed out after 10 minutes without use` });
    throw new HttpError(401, "You were signed out after 10 minutes without use. Your batch is still in progress. Pick your name to continue.");
  }
  if (!(await groupsOf(db, row.id)).includes("brewer")) throw new HttpError(401, "Pick your name to sign in.");
  if ((await pendingRequired(db, row)).length) throw new HttpError(403, "Sign your required documents on your phone before you start your shift.", "docs_required");
  if (touch) await db.prepare("UPDATE brewer_sessions SET last_active_at = ? WHERE token_hash = ?").bind(new Date(now).toISOString(), th).run();
  return { id: row.id, name: row.name, email: row.email, role: "employee", kiosk: true, device_id: dev.id, device_name: dev.name };
}

// ---------------- PINs ----------------
const SEQ = "01234567890123456789", RSEQ = "98765432109876543210";
export function checkPin(pin) {
  if (typeof pin !== "string" || !/^\d{4,6}$/.test(pin)) throw new HttpError(400, "Use 4 to 6 digits.");
  if (/^(\d)\1+$/.test(pin) || SEQ.includes(pin) || RSEQ.includes(pin)) throw new HttpError(400, "That PIN is too easy to guess. Avoid repeats like 1111 and runs like 1234.");
  return pin;
}

// One personal iPad PIN per person: brewers use it on the Brew iPad, managers on the Manager Station (0020).
async function eligible(db, user) {
  if ((await groupsOf(db, user.id)).includes("brewer")) return true;
  if (user.role === "admin") return true;
  return !!(await db.prepare("SELECT 1 FROM station_access WHERE user_id = ?").bind(user.id).first());
}

export async function pinStatus(db, user) {
  const r = await db.prepare("SELECT set_at FROM brewer_pins WHERE user_id = ?").bind(user.id).first();
  return { eligible: await eligible(db, user), has_pin: !!r, set_at: r ? r.set_at : null };
}

export async function setMyPin(db, user, body) {
  if (!(await eligible(db, user))) throw new HttpError(403, "The iPad PIN is for people in the Brewer group and people allowed on the Manager Station.");
  const pin = checkPin(body && body.pin);
  const hash = await hashPassword(pin);
  await db.batch([
    db.prepare("INSERT INTO brewer_pins (user_id, pin_hash, set_at, failed_count, locked_until) VALUES (?, ?, datetime('now'), 0, NULL) ON CONFLICT(user_id) DO UPDATE SET pin_hash = excluded.pin_hash, set_at = datetime('now'), failed_count = 0, locked_until = NULL").bind(user.id, hash),
    db.prepare("DELETE FROM brewer_sessions WHERE user_id = ?").bind(user.id)
  ]);
  await audit(db, user, "brew_pin_set", { detail: user.name });
  return { ok: true, has_pin: true };
}

export async function clearPin(db, actor, userId) {
  const target = await db.prepare("SELECT id, name FROM users WHERE id = ?").bind(userId).first();
  if (!target) throw new HttpError(404, "Person not found.");
  await db.batch([
    db.prepare("DELETE FROM brewer_pins WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM brewer_sessions WHERE user_id = ?").bind(userId)
  ]);
  await audit(db, actor, "brew_pin_cleared", { detail: actor.id === userId ? `${target.name} removed their own PIN` : `${target.name}'s PIN was cleared by a manager. They must set a new one.` });
  return { ok: true };
}

export async function pinsSet(db) {
  const rows = (await db.prepare("SELECT user_id FROM brewer_pins").all()).results;
  return Object.fromEntries(rows.map((r) => [r.user_id, true]));
}

// ---------------- kiosk sign-in ----------------
async function brewers(db, request) {
  await requireDevice(db, request);
  const rows = (await db.prepare(
    `SELECT u.id, u.name, (SELECT 1 FROM brewer_pins p WHERE p.user_id = u.id) AS has_pin
       FROM users u JOIN user_groups g ON g.user_id = u.id AND g.group_name = 'brewer'
      WHERE u.disabled = 0 ORDER BY u.name`
  ).all()).results;
  return { brewers: rows.map((r) => ({ id: r.id, name: r.name, has_pin: !!r.has_pin })) };
}

/** Check a person's iPad PIN with the shared lockout (5 wrong tries, then 5 minutes). Used by the Brew iPad and the Manager Station. */
export async function verifyKioskPin(db, u, pin, devName, noPinMessage) {
  const p = await db.prepare("SELECT pin_hash, failed_count, locked_until FROM brewer_pins WHERE user_id = ?").bind(u.id).first();
  if (!p) throw new HttpError(403, noPinMessage);
  if (p.locked_until && asDate(p.locked_until) > new Date()) {
    const mins = Math.max(1, Math.ceil((asDate(p.locked_until) - new Date()) / 60000));
    throw new HttpError(429, `Too many wrong PINs. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`);
  }
  if (!/^\d{4,6}$/.test(pin) || !(await verifyPassword(pin, p.pin_hash))) {
    const n = p.failed_count + 1;
    if (n >= MAX_TRIES) {
      await db.prepare("UPDATE brewer_pins SET failed_count = 0, locked_until = ? WHERE user_id = ?").bind(new Date(Date.now() + LOCK_MS).toISOString(), u.id).run();
      await audit(db, u, "kiosk_locked", { detail: `${devName}: ${MAX_TRIES} wrong PINs, locked for 5 minutes` });
      throw new HttpError(429, "Too many wrong PINs. Try again in 5 minutes.");
    }
    await db.prepare("UPDATE brewer_pins SET failed_count = ? WHERE user_id = ?").bind(n, u.id).run();
    await audit(db, u, "kiosk_signin_failed", { detail: `${devName}: wrong PIN (${n} of ${MAX_TRIES})` });
    throw new HttpError(401, `That PIN didn't match. ${MAX_TRIES - n} ${MAX_TRIES - n === 1 ? "try" : "tries"} left.`);
  }
  await db.prepare("UPDATE brewer_pins SET failed_count = 0, locked_until = NULL WHERE user_id = ?").bind(u.id).run();
}

async function signIn(db, request, body) {
  const dev = await requireDevice(db, request);
  const userId = +(body && body.user_id);
  const pin = body && typeof body.pin === "string" ? body.pin : "";
  const u = userId ? await db.prepare("SELECT id, name, email FROM users WHERE id = ? AND disabled = 0").bind(userId).first() : null;
  if (!u || !(await groupsOf(db, u.id)).includes("brewer")) throw new HttpError(401, "That PIN didn't match.");
  await verifyKioskPin(db, u, pin, dev.name, "No PIN yet. Set yours on your phone or computer: Recipe Books, Batches, Your brew iPad PIN.");
  // Signed in with the right PIN, but required documents are still unsigned: no brew iPad until they're done.
  if ((await pendingRequired(db, u)).length) throw new HttpError(403, "Sign your required documents on your phone before you start your shift.", "docs_required");
  const token = randomToken(32), now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM brewer_sessions WHERE device_id = ?").bind(dev.id),   // one brewer per iPad at a time
    db.prepare("INSERT INTO brewer_sessions (token_hash, device_id, user_id, created_at, last_active_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(await sha256(token), dev.id, u.id, new Date(now).toISOString(), new Date(now).toISOString(), new Date(now + HARD_MS).toISOString())
  ]);
  await audit(db, u, "kiosk_signin", { detail: `${dev.name}: ${u.name} signed in` });
  return json({ ok: true, brewer: { id: u.id, name: u.name }, idle_seconds: IDLE_MS / 1000 }, 200, { "set-cookie": brewerCookie(token) });
}

async function signOut(db, request, reason) {
  const dev = await requireDevice(db, request);
  const tok = parseCookies(request)[BREWER_COOKIE];
  if (tok && tok.length <= 100) {
    const th = await sha256(tok);
    const row = await db.prepare("SELECT s.user_id AS id, u.name FROM brewer_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.device_id = ?").bind(th, dev.id).first();
    if (row) {
      await db.prepare("DELETE FROM brewer_sessions WHERE token_hash = ?").bind(th).run();
      await audit(db, row, reason === "idle" ? "kiosk_idle_signout" : "kiosk_signout", { detail: `${dev.name}: ${row.name} ${reason === "idle" ? "signed out after 10 minutes without use" : "signed out"}` });
    }
  }
  return json({ ok: true }, 200, { "set-cookie": brewerCookie("", 0) });
}

// ---------------- routes ----------------
const ensureName = (list, name) => {
  const parts = String(list || "").split(",").map((x) => x.trim()).filter(Boolean);
  return (parts.some((x) => x.toLowerCase() === name.toLowerCase()) ? parts : [name, ...parts]).join(", ");
};

export function registerKioskRoutes(route) {
  // device only (no brewer yet)
  route("GET", "/api/kiosk/me", null, async ({ env, request }) => {
    const dev = await requireDevice(env.DB, request);
    let brewer = null;
    try { const u = await brewerPrincipal(env.DB, request); brewer = { id: u.id, name: u.name }; } catch (e) { if (!(e instanceof HttpError) || e.status !== 401) throw e; }
    return json({ device: { name: dev.name }, brewer, idle_seconds: IDLE_MS / 1000 });
  });
  route("GET", "/api/kiosk/brewers", null, async ({ env, request }) => json(await brewers(env.DB, request)));
  route("POST", "/api/kiosk/sign-in", null, async ({ env, request }) => signIn(env.DB, request, await readJson(request)));
  route("POST", "/api/kiosk/sign-out", null, async ({ env, request }) => {
    const b = await readJson(request).catch(() => ({}));
    return signOut(env.DB, request, b && b.reason === "idle" ? "idle" : "manual");
  });

  // signed-in brewer only. Background refreshes (GET) don't count as use; taps (POST) do.
  const k = (method, path, handler) => route(method, "/api/kiosk" + path, null, async (ctx) => {
    const user = await brewerPrincipal(ctx.env.DB, ctx.request, { touch: method !== "GET" });
    return handler({ ...ctx, user });
  });
  k("POST", "/ping", async () => json({ ok: true }));
  k("GET", "/recipes", async ({ env, user }) => json({ recipes: await listRecipes(env.DB, user, "brewing") }));
  k("GET", "/batch-ids/next", async ({ env, user, url }) => json(await previewBatchId(env.DB, user, url.searchParams.get("brew_date") || "")));
  k("GET", "/batches", async ({ env, user, url }) => json(await listBatches(env.DB, user, { status: url.searchParams.get("status") || "all", recipeId: +url.searchParams.get("recipe_id") || null })));
  k("POST", "/batches", async ({ env, user, request }) => { const b = await readJson(request); return json(await createBatch(env.DB, user, { ...b, brewers: ensureName(b.brewers, user.name) }), 201); });
  k("GET", "/batches/:id", async ({ env, user, params }) => json(await getBatch(env.DB, user, +params.id)));
  k("POST", "/batches/:id/steps/:stepId", async ({ env, user, params, request }) => json(await checkStep(env.DB, user, +params.id, params.stepId, await readJson(request))));
  k("POST", "/batches/:id/complete", async ({ env, user, params }) => json(await completeBatch(env.DB, user, +params.id)));

  // a brewer's own PIN (normal sign-in), and a manager clearing one
  route("GET", "/api/me/brew-pin", "any", async ({ env, user }) => json(await pinStatus(env.DB, user)));
  route("PUT", "/api/me/brew-pin", "any", async ({ env, user, request }) => json(await setMyPin(env.DB, user, await readJson(request))));
  route("DELETE", "/api/me/brew-pin", "any", async ({ env, user }) => json(await clearPin(env.DB, user, user.id)));
  route("DELETE", "/api/users/:id/brew-pin", "admin", async ({ env, user, params }) => { requireAdmin(user); return json(await clearPin(env.DB, user, +params.id)); });
}
