// Station iPads (Manager Station, Prep Station). Each is a dedicated, enrolled iPad: a `devices` row of kind
// 'manager' or 'prep' with the long-lived gc_device cookie from devices.js. Its screen and its API open only for
// that kind of device. Everybody else gets the "only runs on its registered station iPad" page or a 403.
//
// The Manager Station also signs a person in (name + personal PIN) and times out exactly like the Brew iPad:
// 10 minutes without a tap locks it (server-side, last_active_at), a 60 s warning first, 12 hours max, 5 wrong PINs
// lock that person for 5 minutes. The PIN and lockout are the Brew iPad's (brewer_pins, verifyKioskPin).
import { HttpError, json, parseCookies } from "../lib/http.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { getDevice, DEVICE_KINDS, DEVICE_SCREENS } from "../devices.js";
import { IDLE_MS, HARD_MS, asDate, verifyKioskPin } from "../brew-kiosk.js";
import { audit } from "../recipes.js";
import { previewOf } from "../preview.js";

export const STATION_COOKIE = "gc_mstation";
export { IDLE_MS, HARD_MS };
const stationCookie = (token, maxAge = HARD_MS / 1000) => `${STATION_COOKIE}=${token}; Path=/api/mstation; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

/** The enrolled station iPad of `kind` making this request. 403 (code station_only) for anything else. */
export async function requireStation(db, request, kind) {
  const d = await getDevice(db, request);
  if (!d || d.kind !== kind) {
    throw new HttpError(403, `This screen only runs on its registered ${DEVICE_KINDS[kind]} iPad.`, "station_only");
  }
  return d;
}

// ---------------- the station web pages ----------------
const PAGE = { manager: "/station/manager", prep: "/station/prep" };
export const STATION_PAGE_RE = /^\/station\/(manager|prep)(?:\.html)?\/?$/;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function blockedPage(kind, device) {
  const other = device && device.kind !== kind;
  const body = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Station iPad only · Gravcap Brewing</title><link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/station.css"></head>
<body class="st-blocked"><main class="st-blocked-card">
<img src="/assets/gravcap-logo.png" alt="" width="103" height="120">
<span class="st-kicker">GRAVCAP BREWING · ${esc(DEVICE_KINDS[kind].toUpperCase())}</span>
<h1>This screen only runs on its registered station iPad</h1>
<p>The ${esc(DEVICE_KINDS[kind])} opens only on the iPad the owner enrolled for it. Phones, computers and other iPads can't open it, even when signed in to the back office.</p>
${other ? `<p class="st-blocked-note">This iPad is enrolled as <b>${esc(device.name)}</b> (${esc(DEVICE_KINDS[device.kind])}).</p><a class="st-btn st-btn-primary" href="${esc(DEVICE_SCREENS[device.kind])}">Open ${esc(DEVICE_KINDS[device.kind])}</a>`
    : `<p class="st-blocked-note">Setting up the station iPad? The owner creates a one-time code or QR code in the back office under <b>Stations</b>. Open it on that iPad.</p><a class="st-btn st-btn-primary" href="/pair.html">Enter a set-up code</a>`}
</main></body></html>`;
  return new Response(body, { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

/** Serve /station/manager or /station/prep only to its own enrolled iPad. Runs before the static assets. */
export async function stationPage(request, env) {
  const kind = STATION_PAGE_RE.exec(new URL(request.url).pathname)[1];
  const d = await getDevice(env.DB, request);
  if (!d || d.kind !== kind) return blockedPage(kind, d);
  const res = await env.ASSETS.fetch(new Request(new URL(PAGE[kind], request.url), { headers: request.headers }));
  const out = new Response(res.body, res);
  out.headers.set("cache-control", "no-store");
  // The station iPads scan barcodes with the camera (everything else in the app keeps the camera off).
  out.headers.set("permissions-policy", "camera=(self), microphone=(), geolocation=(), payment=()");
  return out;
}

// ---------------- Manager Station sign-in (same timeout as the Brew iPad) ----------------
export async function managerEligible(db, user) {
  if (!user) return false;
  if (user.role === "admin") return true;
  return !!(await db.prepare("SELECT 1 FROM station_access WHERE user_id = ? AND station = 'manager'").bind(user.id).first());
}

export async function listStationManagers(db, request) {
  await requireStation(db, request, "manager");
  const rows = (await db.prepare(
    `SELECT u.id, u.name, (SELECT 1 FROM brewer_pins p WHERE p.user_id = u.id) AS has_pin FROM users u
      WHERE u.disabled = 0 AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM station_access a WHERE a.user_id = u.id AND a.station = 'manager'))
      ORDER BY u.name`
  ).all()).results;
  return { managers: rows.map((r) => ({ id: r.id, name: r.name, has_pin: !!r.has_pin })) };
}

/** The manager signed in on this Manager Station. `touch` marks activity (taps), background refreshes don't. */
export async function managerPrincipal(db, request, { touch = false } = {}) {
  const dev = await requireStation(db, request, "manager");
  const pv = previewOf(request);
  if (pv) return { id: pv.owner.id, name: pv.owner.name, email: pv.owner.email, role: "admin", owner: true, station: "manager", device_id: 0, device_name: "Owner preview", preview: true };
  const tok = parseCookies(request)[STATION_COOKIE];
  if (!tok || tok.length > 100) throw new HttpError(401, "Pick your name to sign in.");
  const th = await sha256(tok);
  const row = await db.prepare(
    `SELECT s.last_active_at, s.expires_at, s.device_id, u.id, u.name, u.email, u.role FROM station_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.station = 'manager' AND u.disabled = 0`
  ).bind(th).first();
  if (!row || row.device_id !== dev.id) throw new HttpError(401, "Pick your name to sign in.");
  const now = Date.now();
  if (now - asDate(row.last_active_at).getTime() > IDLE_MS || now > asDate(row.expires_at).getTime()) {
    await db.prepare("DELETE FROM station_sessions WHERE token_hash = ?").bind(th).run();
    await audit(db, { id: row.id, name: row.name }, "station_idle_signout", { detail: `${dev.name}: signed out after 10 minutes without use` });
    throw new HttpError(401, "Locked after 10 minutes without use. Enter your PIN to continue.", "idle");
  }
  if (!(await managerEligible(db, row))) throw new HttpError(401, "Pick your name to sign in.");
  if (touch) await db.prepare("UPDATE station_sessions SET last_active_at = ? WHERE token_hash = ?").bind(new Date(now).toISOString(), th).run();
  // Acts as a manager, but only through the /api/mstation handlers (the route table gives a station device nothing else).
  return { id: row.id, name: row.name, email: row.email, role: "admin", owner: row.role === "admin", station: "manager", device_id: dev.id, device_name: dev.name };
}

export async function managerSignIn(db, request, body) {
  const dev = await requireStation(db, request, "manager");
  const userId = +(body && body.user_id);
  const pin = body && typeof body.pin === "string" ? body.pin : "";
  const u = userId ? await db.prepare("SELECT id, name, email, role FROM users WHERE id = ? AND disabled = 0").bind(userId).first() : null;
  if (!u || !(await managerEligible(db, u))) throw new HttpError(401, "That PIN didn't match.");
  await verifyKioskPin(db, u, pin, dev.name, "No PIN yet. Set yours on your phone or computer: back office, Stations, Your iPad PIN.");
  const token = randomToken(32), now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM station_sessions WHERE device_id = ?").bind(dev.id),   // one manager per iPad at a time
    db.prepare("INSERT INTO station_sessions (token_hash, device_id, user_id, station, created_at, last_active_at, expires_at) VALUES (?, ?, ?, 'manager', ?, ?, ?)")
      .bind(await sha256(token), dev.id, u.id, new Date(now).toISOString(), new Date(now).toISOString(), new Date(now + HARD_MS).toISOString())
  ]);
  await audit(db, u, "station_signin", { detail: `${dev.name}: ${u.name} signed in` });
  return json({ ok: true, manager: { id: u.id, name: u.name, owner: u.role === "admin" }, idle_seconds: IDLE_MS / 1000 }, 200, { "set-cookie": stationCookie(token) });
}

export async function managerSignOut(db, request, reason) {
  const dev = await requireStation(db, request, "manager");
  const tok = parseCookies(request)[STATION_COOKIE];
  if (tok && tok.length <= 100) {
    const th = await sha256(tok);
    const row = await db.prepare("SELECT s.user_id AS id, u.name FROM station_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.device_id = ?").bind(th, dev.id).first();
    if (row) {
      await db.prepare("DELETE FROM station_sessions WHERE token_hash = ?").bind(th).run();
      await audit(db, row, reason === "idle" ? "station_idle_signout" : "station_signout", { detail: `${dev.name}: ${row.name} ${reason === "idle" ? "signed out after 10 minutes without use" : "signed out"}` });
    }
  }
  return json({ ok: true }, 200, { "set-cookie": stationCookie("", 0) });
}

// ---------------- shared helpers ----------------
export const cleanStr = (v, max = 200) => (v == null ? null : String(v).replace(/\s+/g, " ").trim().slice(0, max) || null);
export function initials(v) {
  const s = String(v || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (s.length < 2 || s.length > 4) throw new HttpError(400, "Enter your initials (2 to 4 letters).");
  return s;
}
export async function savePhoto(db, dataUrl, purpose, by) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!m) throw new HttpError(400, "That photo couldn't be read. Try again.");
  const bytes = Math.floor(m[2].length * 3 / 4);
  if (bytes > 700_000) throw new HttpError(413, "That photo is too large.");
  const r = await db.prepare("INSERT INTO station_photos (mime, data, bytes, purpose, created_by_name) VALUES (?, ?, ?, ?, ?)").bind(m[1], m[2], bytes, purpose, by || null).run();
  return r.meta.last_row_id;
}
export async function photoResponse(db, id) {
  const p = await db.prepare("SELECT mime, data FROM station_photos WHERE id = ?").bind(+id).first();
  if (!p) throw new HttpError(404, "Photo not found.");
  const bin = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { "content-type": p.mime, "cache-control": "private, max-age=3600" } });
}
