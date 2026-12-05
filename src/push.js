// Web push (phone alerts). Generic on purpose: drink check-ins use it today; "order ready" and temperature alarms call the same
// pushToUsers / pushToGroup / pushToAdmins helpers with their own `kind`.
//   - VAPID (RFC 8292) identifies this app to the phone makers' push services; payloads are encrypted (RFC 8291, aes128gcm).
//   - Everything uses WebCrypto, so it runs in a Worker with no dependencies.
//   - Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, (optional) VAPID_SUBJECT. Without them the feature is simply off and hidden.
import { HttpError, json, readJson } from "./lib/http.js";

const enc = new TextEncoder();

// ---------------- base64url ----------------
export function b64uEncode(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function b64uDecode(str) {
  const s = String(str).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

// ---------------- keys ----------------
/** Make a VAPID key pair: { publicKey, privateKey } as base64url (65-byte uncompressed point and 32-byte scalar). */
export async function generateVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  return { publicKey: b64uEncode(pub), privateKey: jwk.d };
}

export function pushConfig(env) {
  const pub = (env.VAPID_PUBLIC_KEY || "").trim(), priv = (env.VAPID_PRIVATE_KEY || "").trim();
  const enabled = !!pub && !!priv;
  return { enabled, publicKey: enabled ? pub : null, keyId: enabled ? pub.slice(0, 16) : null, subject: (env.VAPID_SUBJECT || env.APP_BASE_URL || "mailto:admin@example.com").trim() };
}

async function signingKey(env) {
  const pub = b64uDecode(env.VAPID_PUBLIC_KEY.trim());
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY isn't a valid P-256 public key.");
  const jwk = { kty: "EC", crv: "P-256", x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)), d: env.VAPID_PRIVATE_KEY.trim(), ext: true };
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

/** The Authorization header for one push service (its origin is the JWT audience). */
export async function vapidHeader(env, endpoint, { now = Date.now() } = {}) {
  const cfg = pushConfig(env);
  const aud = new URL(endpoint).origin;
  const head = b64uEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64uEncode(enc.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: cfg.subject })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await signingKey(env), enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64uEncode(sig)}, k=${cfg.publicKey}`;
}

// ---------------- payload encryption: RFC 8291 (aes128gcm) ----------------
async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/**
 * Encrypt `plaintext` (Uint8Array) for one browser subscription. `ephemeral` (a CryptoKeyPair) and `salt` are only passed by the test
 * that checks the RFC's published example; in real use both are fresh random values.
 */
export async function encryptPayload(plaintext, { p256dh, auth }, { ephemeral = null, salt = null } = {}) {
  const uaPublic = b64uDecode(p256dh), authSecret = b64uDecode(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length < 16) throw new Error("Bad subscription keys.");
  const eph = ephemeral || (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const s = salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(s, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(s, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const record = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // record size 4096
  return concat(s, rs, new Uint8Array([asPublic.length]), asPublic, record);
}

// ---------------- subscriptions ----------------
// Only the browsers' own push services are accepted, so a crafted "subscription" can't make this server call an arbitrary address.
const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)mozaws\.net$/];
export function validEndpoint(endpoint) {
  let u;
  try { u = new URL(String(endpoint)); } catch { return false; }
  return u.protocol === "https:" && !u.port && String(endpoint).length <= 1000 && PUSH_HOSTS.some((re) => re.test(u.hostname));
}

const MAX_DEVICES_PER_USER = 8;

export async function saveSubscription(env, user, sub, { userAgent } = {}) {
  const cfg = pushConfig(env);
  if (!cfg.enabled) throw new HttpError(409, "Phone alerts aren't set up yet.");
  const endpoint = sub?.endpoint, p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
  if (!validEndpoint(endpoint)) throw new HttpError(400, "That doesn't look like a phone alert subscription.");
  try {
    const k = b64uDecode(p256dh);
    if (k.length !== 65 || k[0] !== 4 || b64uDecode(auth).length < 16) throw new Error("bad");
  } catch { throw new HttpError(400, "That subscription is missing its keys."); }
  const db = env.DB;
  await db.prepare(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, key_id, user_agent) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, key_id = excluded.key_id, user_agent = excluded.user_agent, failures = 0`
  ).bind(user.id, endpoint, p256dh, auth, cfg.keyId, userAgent ? String(userAgent).slice(0, 200) : null).run();
  // keep only the newest few devices per person
  await db.prepare(
    `DELETE FROM push_subscriptions WHERE user_id = ? AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT ?)`
  ).bind(user.id, user.id, MAX_DEVICES_PER_USER).run();
  return { ok: true };
}

export async function removeSubscription(env, user, endpoint) {
  await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(String(endpoint || ""), user.id).run();
  return { ok: true };
}

export async function subscriptionStatus(env, user, endpoint) {
  const cfg = pushConfig(env);
  const mine = (await env.DB.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ? AND key_id = ?").bind(user.id, cfg.keyId || "").first()).n;
  const here = endpoint ? await env.DB.prepare("SELECT 1 x FROM push_subscriptions WHERE endpoint = ? AND user_id = ? AND key_id = ?").bind(String(endpoint), user.id, cfg.keyId || "").first() : null;
  return { subscribed: !!here, devices: mine };
}

// ---------------- sending ----------------
async function sendOne(env, sub, payload, { ttl, urgency, topic }) {
  const doFetch = env.PUSH_FETCH || fetch; // tests inject a fake push service here
  const body = await encryptPayload(enc.encode(JSON.stringify(payload)), sub);
  const headers = {
    authorization: await vapidHeader(env, sub.endpoint), "content-encoding": "aes128gcm", "content-type": "application/octet-stream",
    ttl: String(ttl), urgency
  };
  if (topic) headers.topic = topic;
  const res = await doFetch(sub.endpoint, { method: "POST", headers, body });
  return res.status;
}

/**
 * Send one notification to every phone these people have signed up.
 *   payload: { title, body, url, tag } (kept small and free of private details)
 *   opts:    { kind: "drink_checkin" | "order_ready" | "temp_alarm" | ..., ttl (seconds), urgency }
 * Returns { total, ok, failed, removed }. Never throws for a single bad phone; a dead subscription (404/410) is deleted.
 */
export async function pushToUsers(env, userIds, payload, { kind = "alert", ttl = 1800, urgency = "normal" } = {}) {
  const out = { total: 0, ok: 0, failed: 0, removed: 0 };
  const cfg = pushConfig(env);
  const ids = [...new Set((userIds || []).map(Number).filter(Number.isFinite))];
  if (!cfg.enabled || !ids.length) return out;
  const db = env.DB;
  const subs = (await db.prepare(`SELECT * FROM push_subscriptions WHERE key_id = ? AND user_id IN (${ids.map(() => "?").join(",")})`).bind(cfg.keyId, ...ids).all()).results;
  const msg = { title: String(payload.title || "Gravcap Brewing").slice(0, 80), body: String(payload.body || "").slice(0, 200), url: payload.url || "/", tag: payload.tag || kind, kind };
  const topic = payload.tag ? String(payload.tag).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) : "";
  for (const sub of subs) {
    out.total++;
    let status = 0;
    try { status = await sendOne(env, sub, msg, { ttl, urgency, topic }); } catch (e) { console.error("push send failed", e && e.message); }
    const ok = status >= 200 && status < 300;
    if (ok) { out.ok++; await db.prepare("UPDATE push_subscriptions SET last_success_at = datetime('now'), failures = 0 WHERE id = ?").bind(sub.id).run(); }
    else if (status === 404 || status === 410) { out.removed++; await db.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(sub.id).run(); }
    else {
      out.failed++;
      await db.prepare("UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?").bind(sub.id).run();
      await db.prepare("DELETE FROM push_subscriptions WHERE id = ? AND failures >= 10").bind(sub.id).run();
    }
    await db.prepare("INSERT INTO push_log (kind, user_id, title, ok, http_status) VALUES (?, ?, ?, ?, ?)").bind(kind, sub.user_id, msg.title, ok ? 1 : 0, status || null).run();
  }
  await db.prepare("DELETE FROM push_log WHERE at < datetime('now', '-14 days')").run();
  return out;
}

/** Everyone in a staff group (server, bartender, brewer, cook). */
export async function pushToGroup(env, group, payload, opts) {
  const ids = (await env.DB.prepare("SELECT u.id FROM users u JOIN user_groups g ON g.user_id = u.id WHERE g.group_name = ? AND u.disabled = 0").bind(group).all()).results.map((r) => r.id);
  return pushToUsers(env, ids, payload, opts);
}
/** The managers (for example for a tank temperature alarm). */
export async function pushToAdmins(env, payload, opts) {
  const ids = (await env.DB.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled = 0").all()).results.map((r) => r.id);
  return pushToUsers(env, ids, payload, opts);
}

// ---------------- manager overview ----------------
export async function pushOverview(env) {
  const cfg = pushConfig(env);
  const people = (await env.DB.prepare(
    `SELECT u.id, u.name, u.role, COUNT(s.id) AS devices, MAX(s.last_success_at) AS last_success_at
       FROM users u JOIN push_subscriptions s ON s.user_id = u.id AND s.key_id = ? WHERE u.disabled = 0 GROUP BY u.id ORDER BY u.name`
  ).bind(cfg.keyId || "").all()).results;
  const week = (await env.DB.prepare("SELECT kind, SUM(ok) AS ok, COUNT(*) AS total FROM push_log WHERE at >= datetime('now', '-7 days') GROUP BY kind ORDER BY kind").all()).results;
  return { enabled: cfg.enabled, people, last7days: week };
}

// ---------------- routes ----------------
export function registerPushRoutes(route) {
  route("GET", "/api/push/config", "any", async ({ env, user }) => {
    const cfg = pushConfig(env);
    return json({ enabled: cfg.enabled, public_key: cfg.publicKey, ...(cfg.enabled ? await subscriptionStatus(env, user) : { subscribed: false, devices: 0 }) });
  });
  route("POST", "/api/push/check", "any", async ({ env, user, request }) => json(await subscriptionStatus(env, user, (await readJson(request)).endpoint)));
  route("POST", "/api/push/subscribe", "any", async ({ env, user, request }) => {
    const b = await readJson(request);
    return json(await saveSubscription(env, user, b.subscription, { userAgent: request.headers.get("user-agent") }));
  });
  route("POST", "/api/push/unsubscribe", "any", async ({ env, user, request }) => json(await removeSubscription(env, user, (await readJson(request)).endpoint)));
  route("POST", "/api/push/test", "any", async ({ env, user }) => {
    if (!pushConfig(env).enabled) throw new HttpError(409, "Phone alerts aren't set up yet.");
    const r = await pushToUsers(env, [user.id], { title: "Gravcap test alert", body: "Phone alerts are working on this phone.", url: "/my-schedule.html", tag: "test" }, { kind: "test", ttl: 300 });
    if (!r.total) throw new HttpError(409, "No phone is signed up for alerts yet. Tap Turn on alerts first.");
    return json(r);
  });
  route("GET", "/api/push/overview", "admin", async ({ env }) => json(await pushOverview(env)));
}
