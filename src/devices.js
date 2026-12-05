// Device logins: Kitchen iPad, Server iPad, Brew iPad.
// A device is not a user. It has no email or password, can't be a manager, and its session cookie (gc_device) is only
// understood by deviceGate() below, which lets it reach exactly one screen's API and answers 403 to everything else.
import { HttpError, json, readJson, parseCookies } from "./lib/http.js";
import { randomToken, sha256 } from "./lib/crypto.js";
import { writeAudit, clientIp } from "./lib/auth.js";
import { assertNotLocked, recordFailure } from "./lib/ratelimit.js";
import { qrSvg } from "./lib/qr.js";
import { previewOf } from "./preview.js";

export const DEVICE_COOKIE = "gc_device";
export const DEVICE_KINDS = { kitchen: "Kitchen iPad", server: "Server iPad", brew: "Brew iPad", manager: "Manager Station", prep: "Prep Station" };
export const DEVICE_SCREENS = { kitchen: "/kitchen.html", server: "/server.html", brew: "/brew.html", manager: "/station/manager", prep: "/station/prep" };
/** Station iPads (0020): locked to their own screen even if someone signs in to the back office in the same browser. */
export const STATION_KINDS = ["manager", "prep"];
const SESSION_DAYS = 180;
const PAIR_HOURS = 24;
const TOUCH_EVERY_MS = 10 * 60 * 1000;
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O/1/I/L

export function deviceCookie(token) {
  return `${DEVICE_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}
export function clearDeviceCookie() {
  return `${DEVICE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function newPairingCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
export const normalizeCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const codeHash = (c) => sha256("pair:" + normalizeCode(c));

// ---------------- reading the device behind a request ----------------
export async function getDevice(db, request) {
  // Owner station preview (src/preview.js): a read-only stand-in for that kind of iPad. Writes never get this far.
  const pv = previewOf(request);
  if (pv) return { id: 0, name: "Owner preview", kind: pv.kind, preview: true };
  const token = parseCookies(request)[DEVICE_COOKIE];
  if (!token || token.length > 100) return null;
  const th = await sha256(token);
  const row = await db.prepare(
    `SELECT d.id, d.name, d.kind, d.revoked_at, s.expires_at, s.last_seen_at
       FROM device_sessions s JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ?`
  ).bind(th).first();
  if (!row || row.revoked_at) return null;
  if (new Date(row.expires_at) < new Date()) {
    await db.prepare("DELETE FROM device_sessions WHERE token_hash = ?").bind(th).run();
    return null;
  }
  const now = Date.now();
  if (now - Date.parse(row.last_seen_at) > TOUCH_EVERY_MS) {
    const iso = new Date(now).toISOString();
    // long-lived but sliding: an iPad that's in use never has to be paired again
    await db.batch([
      db.prepare("UPDATE device_sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?").bind(iso, new Date(now + SESSION_DAYS * 86400000).toISOString(), th),
      db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").bind(iso, row.id)
    ]);
  }
  return { id: row.id, name: row.name, kind: row.kind };
}

// ---------------- what each device may call ----------------
// Kitchen: the board plus read-only cook recipes. Server: its ready board only.
// Brew iPad: nothing here. It uses /api/kiosk/* (brew-kiosk.js), which checks the device cookie and the signed-in brewer itself.
const ALLOWED = {
  kitchen: [["GET", /^\/api\/cook-recipes(\/\d+)?$/]],
  server: [],
  brew: [],
  // Stations use only /api/mstation/* and /api/pstation/*, which check the device kind themselves. Nothing else.
  manager: [],
  prep: []
};

/** Decide whether this device may call this route. Throws 403 otherwise. Returns the user-like actor the handler sees. */
export function deviceGate(device, method, path, routeRole) {
  const ok = routeRole === `device:${device.kind}` || ALLOWED[device.kind].some(([m, re]) => m === method && re.test(path));
  if (!ok) throw new HttpError(403, "This iPad can only open its own screen.");
  // A device is never a manager: it is an employee-level actor that carries its kind.
  return { id: -device.id, name: device.name, email: null, role: "employee", device: device.kind, needs_enroll: false };
}

// ---------------- pairing ----------------
async function issueCode(db, deviceId) {
  const code = newPairingCode();
  const expires = new Date(Date.now() + PAIR_HOURS * 3600000).toISOString();
  await db.prepare("UPDATE devices SET pair_hash = ?, pair_expires_at = ? WHERE id = ?").bind(await codeHash(code), expires, deviceId).run();
  return { code, expires_at: expires };
}

function pairUrl(env, code) { return `${(env.APP_BASE_URL || "").replace(/\/$/, "")}/pair.html#code=${code}`; }
// The set-up link as a QR code (drawn on the server, so the one-time code never goes to a QR website).
const pairing = (env, code, expires_at) => { const url = pairUrl(env, code); return { code, expires_at, url, qr_svg: qrSvg(url) }; };

function publicDevice(d) {
  const waiting = !d.revoked_at && !d.paired_at;
  const expired = waiting && d.pair_expires_at && new Date(d.pair_expires_at) < new Date();
  return {
    id: d.id, name: d.name, kind: d.kind, kind_label: DEVICE_KINDS[d.kind], screen: DEVICE_SCREENS[d.kind],
    status: d.revoked_at ? "revoked" : d.paired_at ? "paired" : expired ? "code_expired" : "waiting",
    paired_at: d.paired_at, last_seen_at: d.last_seen_at, revoked_at: d.revoked_at, created_by_name: d.created_by_name,
    code_expires_at: waiting ? d.pair_expires_at : null
  };
}

export async function listDevices(db) {
  const rows = (await db.prepare("SELECT * FROM devices ORDER BY revoked_at IS NOT NULL, id DESC").all()).results;
  return { devices: rows.map(publicDevice), kinds: Object.entries(DEVICE_KINDS).map(([key, label]) => ({ key, label })) };
}

export async function createDevice(db, env, admin, body, { ip } = {}) {
  const kind = String(body.kind || "");
  if (!DEVICE_KINDS[kind]) throw new HttpError(400, "Choose Kitchen iPad, Server iPad, Brew iPad, Manager Station or Prep Station.");
  const name = String(body.name || "").trim().slice(0, 60) || DEVICE_KINDS[kind];
  const count = (await db.prepare("SELECT COUNT(*) n FROM devices WHERE revoked_at IS NULL").first()).n;
  if (count >= 25) throw new HttpError(400, "That's a lot of devices. Remove ones you don't use first.");
  const res = await db.prepare("INSERT INTO devices (name, kind, created_by, created_by_name) VALUES (?, ?, ?, ?)").bind(name, kind, admin.id, admin.name).run();
  const id = res.meta.last_row_id;
  const { code, expires_at } = await issueCode(db, id);
  await writeAudit(db, { actor: admin, action: "device_created", detail: `${DEVICE_KINDS[kind]} “${name}” created. Pairing code issued.`, ip });
  const row = await db.prepare("SELECT * FROM devices WHERE id = ?").bind(id).first();
  return { device: publicDevice(row), pairing: pairing(env, code, expires_at) };
}

export async function newCodeFor(db, env, admin, id, { ip } = {}) {
  const d = await db.prepare("SELECT * FROM devices WHERE id = ?").bind(id).first();
  if (!d) throw new HttpError(404, "That device wasn't found.");
  if (d.revoked_at) throw new HttpError(409, "That device was turned off. Create a new one instead.");
  const { code, expires_at } = await issueCode(db, id);
  await writeAudit(db, { actor: admin, action: "device_code_issued", detail: `New pairing code for “${d.name}”. The iPad that's paired now keeps working until the new code is used.`, ip });
  return { pairing: pairing(env, code, expires_at) };
}

export async function revokeDevice(db, admin, id, { ip } = {}) {
  const d = await db.prepare("SELECT * FROM devices WHERE id = ?").bind(id).first();
  if (!d) throw new HttpError(404, "That device wasn't found.");
  await db.batch([
    db.prepare("DELETE FROM device_sessions WHERE device_id = ?").bind(id),
    db.prepare("UPDATE devices SET revoked_at = ?, pair_hash = NULL, pair_expires_at = NULL WHERE id = ?").bind(new Date().toISOString(), id)
  ]);
  await writeAudit(db, { actor: admin, action: "device_revoked", detail: `“${d.name}” (${DEVICE_KINDS[d.kind]}) turned off and signed out.`, ip });
  return { ok: true };
}

export async function removeDevice(db, admin, id, { ip } = {}) {
  const d = await db.prepare("SELECT * FROM devices WHERE id = ?").bind(id).first();
  if (!d) throw new HttpError(404, "That device wasn't found.");
  await db.prepare("DELETE FROM devices WHERE id = ?").bind(id).run();
  await writeAudit(db, { actor: admin, action: "device_removed", detail: `“${d.name}” removed from the list.`, ip });
  return { ok: true };
}

export async function renameDevice(db, admin, id, body) {
  const name = String(body.name || "").trim().slice(0, 60);
  if (!name) throw new HttpError(400, "Give the device a name.");
  const r = await db.prepare("UPDATE devices SET name = ? WHERE id = ?").bind(name, id).run();
  if (!r.meta.changes) throw new HttpError(404, "That device wasn't found.");
  return { ok: true };
}

/** Redeem a pairing code from the iPad. Wrong guesses are rate limited per IP. */
export async function pairDevice(db, request, body) {
  const ip = clientIp(request);
  await assertNotLocked(db, { ip, kind: "pair" });
  const code = normalizeCode(body.code);
  const fail = async () => { await recordFailure(db, { ip, kind: "pair" }); throw new HttpError(400, "That code didn't work. Check it, or ask a manager for a new one."); };
  if (code.length !== 8) return fail();
  const d = await db.prepare("SELECT * FROM devices WHERE pair_hash = ? AND revoked_at IS NULL").bind(await codeHash(code)).first();
  if (!d || !d.pair_expires_at || new Date(d.pair_expires_at) < new Date()) return fail();
  const token = randomToken(32);
  const now = new Date();
  const claim = await db.prepare("UPDATE devices SET pair_hash = NULL, pair_expires_at = NULL, paired_at = ?, last_seen_at = ? WHERE id = ? AND pair_hash = ?")
    .bind(now.toISOString(), now.toISOString(), d.id, d.pair_hash).run();
  if (!claim.meta.changes) return fail(); // someone else used it a moment ago: single use
  await db.batch([
    db.prepare("DELETE FROM device_sessions WHERE device_id = ?").bind(d.id), // one iPad per device account
    db.prepare("INSERT INTO device_sessions (token_hash, device_id, expires_at, user_agent) VALUES (?, ?, ?, ?)")
      .bind(await sha256(token), d.id, new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString(), (request.headers.get("user-agent") || "").slice(0, 200))
  ]);
  await writeAudit(db, { actor: { name: `${d.name} (device)` }, action: "device_paired", detail: `${DEVICE_KINDS[d.kind]} “${d.name}” paired.`, ip });
  return { token, device: { id: d.id, name: d.name, kind: d.kind, screen: DEVICE_SCREENS[d.kind] } };
}

// ---------------- routes ----------------
export function registerDeviceRoutes(route) {
  route("POST", "/api/device/pair", null, async ({ env, request }) => {
    const r = await pairDevice(env.DB, request, await readJson(request));
    return json({ ok: true, device: r.device }, 200, { "set-cookie": deviceCookie(r.token) });
  });
  // Any signed-in device (and nobody else) can ask who it is. Everyone else just gets { device: null }.
  route("GET", "/api/device/me", null, async ({ env, request }) => {
    const d = await getDevice(env.DB, request);
    return json({ device: d ? { id: d.id, name: d.name, kind: d.kind, kind_label: DEVICE_KINDS[d.kind], screen: DEVICE_SCREENS[d.kind] } : null });
  });
  route("GET", "/api/devices", "admin", async ({ env }) => json(await listDevices(env.DB)));
  route("POST", "/api/devices", "admin", async ({ env, user, request }) => json(await createDevice(env.DB, env, user, await readJson(request), { ip: clientIp(request) }), 201));
  route("POST", "/api/devices/:id/pair-code", "admin", async ({ env, user, params, request }) => json(await newCodeFor(env.DB, env, user, +params.id, { ip: clientIp(request) })));
  route("POST", "/api/devices/:id/revoke", "admin", async ({ env, user, params, request }) => json(await revokeDevice(env.DB, user, +params.id, { ip: clientIp(request) })));
  route("POST", "/api/devices/:id/rename", "admin", async ({ env, user, params, request }) => json(await renameDevice(env.DB, user, +params.id, await readJson(request))));
  route("DELETE", "/api/devices/:id", "admin", async ({ env, user, params, request }) => json(await removeDevice(env.DB, user, +params.id, { ip: clientIp(request) })));
}
