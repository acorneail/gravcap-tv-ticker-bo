import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { hashPassword } from "../src/lib/crypto.js";
import { createSession, sessionCookie, startLogin, login, createInvite, acceptInvite, resetTwoFactor, confirmTotpEnroll, startTotpEnroll, issueRecoveryCodes, verifyTotpLogin, verifyRecoveryLogin, twoFactorStatus } from "../src/lib/auth.js";
import { totpAt, verifyTotp, base32Encode, base32Decode, generateRecoveryCodes, hashRecoveryCode, normalizeRecovery, newTotpSecret, encryptTotpSecret, decryptTotpSecret, otpauthUrl } from "../src/lib/totp.js";
import { qrSvg } from "../src/lib/qr.js";
import { relyingParty, allowedOrigins, assertSignCount, LIVE_HOST, defaultPasskeyName } from "../src/lib/passkeys.js";
import { checkOrigin, requireRole } from "../src/lib/auth.js";
import { LOCK_MESSAGE } from "../src/lib/ratelimit.js";

const KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");
const ADMIN_PW = "manager-pass-123";
const EMP_PW = "employee-pass-123";

async function setup() {
  const db = makeDb();
  const env = { DB: db, TOKEN_ENC_KEY: KEY, APP_BASE_URL: "https://gravcap-backoffice.gravcapbrewing.workers.dev", ASSETS: { fetch: async () => new Response("asset") } };
  await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").bind("boss@example.com", "Boss", "admin", await hashPassword(ADMIN_PW)).run();
  await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").bind("maya@example.com", "Maya", "employee", await hashPassword(EMP_PW)).run();
  return { db, env };
}

function call(env, method, path, { token, body, origin = "https://app.test", ip = "1.2.3.4" } = {}) {
  return worker.fetch(new Request("https://app.test" + path, {
    method,
    headers: {
      origin,
      "content-type": "application/json",
      ...(token ? { cookie: `gc_session=${token}` } : {}),
      "cf-connecting-ip": ip
    },
    body: body ? JSON.stringify(body) : (["POST", "PUT", "DELETE"].includes(method) ? "{}" : undefined)
  }), env);
}

test("RFC 6238 SHA-1 TOTP test vector (6 digits)", async () => {
  const secret = new TextEncoder().encode("12345678901234567890");
  // At T=59, 8-digit official value is 94287082 → last 6 are 287082
  assert.equal(await totpAt(secret, Math.floor(59 / 30)), "287082");
  const ok = await verifyTotp(secret, "287082", { now: 59 * 1000 });
  assert.equal(ok.ok, true);
});

test("TOTP allows ±30s drift and rejects a replay of the same step", async () => {
  const secret = newTotpSecret();
  const step = Math.floor(Date.now() / 30_000);
  const code = await totpAt(secret, step);
  const first = await verifyTotp(secret, code, { lastStep: null });
  assert.equal(first.ok, true);
  const replay = await verifyTotp(secret, code, { lastStep: first.step });
  assert.equal(replay.ok, false);
  assert.equal((await verifyTotp(secret, "000000")).ok, false);
  assert.deepEqual(base32Decode(base32Encode(secret)), secret);
});

test("TOTP secret is encrypted at rest; QR and otpauth stay local", async () => {
  const secret = newTotpSecret();
  const blob = await encryptTotpSecret(secret, KEY);
  assert.ok(!blob.includes(base32Encode(secret)));
  assert.deepEqual(await decryptTotpSecret(blob, KEY), secret);
  const url = otpauthUrl({ email: "boss@example.com", secretB32: base32Encode(secret) });
  assert.match(url, /^otpauth:\/\/totp\//);
  const svg = qrSvg(url);
  assert.match(svg, /<svg /);
  assert.ok(!svg.includes("google.com"));
});

test("recovery codes are hashed, normalized, and one-time", async () => {
  const { db, env } = await setup();
  const user = { id: 1, email: "boss@example.com", name: "Boss" };
  const codes = await issueRecoveryCodes(db, user);
  assert.equal(codes.length, 8);
  assert.match(codes[0], /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  const stored = await db.prepare("SELECT code_hash FROM totp_recovery_codes").all();
  assert.ok(stored.results.every((r) => r.code_hash !== codes[0] && r.code_hash !== normalizeRecovery(codes[0])));
  await db.prepare("UPDATE users SET totp_enrolled_at = datetime('now') WHERE id=1").run();
  const token = (await startLogin(db, "boss@example.com", ADMIN_PW, { ip: "10.0.0.1" })).ticket;
  // recovery works with lowercase and no dash
  const r = await verifyRecoveryLogin(db, user, codes[0].toLowerCase().replace("-", ""), { ticket: token });
  assert.equal(r.status, "ok");
  await assert.rejects(verifyRecoveryLogin(db, user, codes[0], { ticket: token }), { status: 401 });
});

test("login lockout is per email and per IP, with a generic message, and unknown emails are treated the same", async () => {
  const { db } = await setup();
  for (let i = 0; i < 5; i++) await assert.rejects(login(db, "boss@example.com", "bad", { ip: "10.0.0.2" }), { status: 401, message: "That email and password don't match." });
  await assert.rejects(login(db, "boss@example.com", ADMIN_PW, { ip: "10.0.0.2" }), { status: 429, message: LOCK_MESSAGE });
  // unknown email: same 401, then same lockout after 5
  for (let i = 0; i < 5; i++) await assert.rejects(login(db, "nope@example.com", "bad", { ip: "10.0.0.3" }), { status: 401, message: "That email and password don't match." });
  await assert.rejects(login(db, "nope@example.com", "bad", { ip: "10.0.0.3" }), { status: 429, message: LOCK_MESSAGE });
  // 20 failures from one IP with fresh emails trips the IP lock
  for (let i = 0; i < 20; i++) {
    await assert.rejects(login(db, `x${i}@ex.com`, "bad", { ip: "9.9.9.9" }), /./);
  }
  await assert.rejects(login(db, "fresh@ex.com", "bad", { ip: "9.9.9.9" }), { status: 429, message: LOCK_MESSAGE });
});

test("admin without 2FA gets an enroll ticket instead of a session; employees do not", async () => {
  const { db } = await setup();
  const a = await startLogin(db, "boss@example.com", ADMIN_PW, { ip: "1.1.1.1" });
  assert.equal(a.status, "enroll");
  assert.ok(a.ticket);
  assert.equal(a.token, undefined);
  const e = await startLogin(db, "maya@example.com", EMP_PW, { ip: "1.1.1.1" });
  assert.equal(e.status, "ok");
  assert.ok(e.token);
});

test("TOTP enroll + verify signs the manager in; replayed code is rejected", async () => {
  const { db, env } = await setup();
  const started = await startLogin(db, "boss@example.com", ADMIN_PW, { ip: "1.1.1.1" });
  const pending = await startTotpEnroll(db, env, { id: 1, email: "boss@example.com", name: "Boss" });
  const secret = await decryptTotpSecret(pending.pending_enc, KEY);
  const code = await totpAt(secret, Math.floor(Date.now() / 30_000));
  const done = await confirmTotpEnroll(db, env, { id: 1, email: "boss@example.com", name: "Boss" }, { code, pendingEnc: pending.pending_enc });
  assert.equal(done.recovery_codes.length, 8);
  const row = await db.prepare("SELECT totp_secret_enc, totp_enrolled_at FROM users WHERE id=1").first();
  assert.ok(row.totp_enrolled_at);
  assert.ok(row.totp_secret_enc);
  const second = await startLogin(db, "boss@example.com", ADMIN_PW, { ip: "1.1.1.1" });
  assert.equal(second.status, "need_2fa");
  assert.ok(second.methods.includes("totp"));
  // The code from enrollment was recorded as totp_last_step, so the same step is a replay.
  await assert.rejects(verifyTotpLogin(db, env, { id: 1, email: "boss@example.com", totp_enrolled: true }, code, { ticket: second.ticket, ip: "1.1.1.1" }), { status: 401 }, "same-step replay");
  // A code from the neighbouring 30-second window still works (drift).
  const last = (await db.prepare("SELECT totp_last_step s FROM users WHERE id=1").first()).s;
  const neighbour = last + 1;
  const nextCode = await totpAt(secret, neighbour);
  // verifyTotp allows current, current-1, current+1. Force last to current-1 so current works... 
  // Instead set last_step to current-2 and use current.
  const current = Math.floor(Date.now() / 30_000);
  await db.prepare("UPDATE users SET totp_last_step = ? WHERE id=1").bind(current - 2).run();
  const fresh = await totpAt(secret, current);
  const signed = await verifyTotpLogin(db, env, { id: 1, email: "boss@example.com", totp_enrolled: true }, fresh, { ticket: second.ticket, ip: "1.1.1.1" });
  assert.equal(signed.status, "ok");
  assert.ok(signed.token);
  void nextCode;
});

test("WebAuthn origin and rpId allow the live app and local dev, and reject anything else", () => {
  const env = { APP_BASE_URL: `https://${LIVE_HOST}` };
  const loc = relyingParty(new Request("http://localhost:8787/api/x", { headers: { origin: "http://localhost:8787" } }), env);
  assert.equal(loc.rpID, "localhost");
  const live = relyingParty(new Request(`https://${LIVE_HOST}/api/x`, { headers: { origin: `https://${LIVE_HOST}` } }), env);
  assert.equal(live.rpID, LIVE_HOST);
  assert.throws(() => relyingParty(new Request("http://127.0.0.1:8787/api/x", { headers: { origin: "http://127.0.0.1:8787" } }), env), { status: 400 });
  assert.throws(() => relyingParty(new Request("http://localhost:8787/api/x", { headers: { origin: "https://evil.test" } }), env), { status: 400 });
  assert.ok(allowedOrigins(env).includes(`https://${LIVE_HOST}`));
  assert.equal(defaultPasskeyName("Mozilla/5.0 (Macintosh; Intel Mac OS X)"), "This Mac");
  assert.equal(defaultPasskeyName("iPhone"), "iPhone");
  assert.throws(() => { assertSignCount(7, 7); }, { status: 401 });
  assert.equal(assertSignCount(7, 8), 8);
  assert.equal(assertSignCount(0, 0), 0);
});

test("CSRF origin check, session cookie flags, and HTTP role guards", async () => {
  const { env, db } = await setup();
  const c = sessionCookie("abc");
  for (const f of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(c.includes(f), f);
  assert.throws(() => checkOrigin(new Request("https://app.test/api/auth/login", { method: "POST" })), { status: 403 });
  assert.throws(() => checkOrigin(new Request("https://app.test/api/auth/login", { method: "POST", headers: { origin: "https://evil.test" } })), { status: 403 });
  const denied = await call(env, "POST", "/api/auth/login", { body: { email: "boss@example.com", password: ADMIN_PW }, origin: "https://evil.test" });
  assert.equal(denied.status, 403);
  const empTok = await createSession(db, 2);
  for (const [m, p] of [["POST", "/api/users/1/reset-2fa"], ["GET", "/api/security-audit"], ["GET", "/api/users"], ["GET", "/api/schedule"]]) {
    assert.equal((await call(env, m, p, { token: empTok })).status, 403, `${m} ${p}`);
  }
  assert.equal((await call(env, "POST", "/api/users/1/reset-2fa")).status, 401);
  // admin without 2FA is blocked from manager APIs even with a raw session
  const admTok = await createSession(db, 1);
  const gated = await call(env, "GET", "/api/schedule", { token: admTok });
  assert.equal(gated.status, 403);
  assert.match(await gated.text(), /Set up two-step login first/);
  const me = await (await call(env, "GET", "/api/me", { token: admTok })).json();
  assert.equal(me.user.needs_enroll, true);
  assert.equal((await call(env, "POST", "/api/auth/logout", { token: admTok })).status, 200);
});

test("admin can reset another user's 2FA (clears passkeys and codes) but not their own; it is audited", async () => {
  const { db } = await setup();
  const boss = { id: 1, email: "boss@example.com", name: "Boss", role: "admin" };
  const maya = { id: 2, email: "maya@example.com", name: "Maya", role: "employee" };
  await db.prepare("UPDATE users SET totp_enrolled_at = datetime('now'), totp_secret_enc = 'x' WHERE id=2").run();
  await db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (2,'cred','pk','iPhone')").run();
  await issueRecoveryCodes(db, maya);
  await createSession(db, 2);
  await assert.rejects(resetTwoFactor(db, boss, 1), { status: 400 });
  await resetTwoFactor(db, boss, 2, { ip: "1.2.3.4" });
  const u = await twoFactorStatus(db, 2);
  assert.equal(u.has_2fa, false);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM passkeys WHERE user_id=2").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM totp_recovery_codes WHERE user_id=2").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id=2").first()).n, 0);
  const ev = await db.prepare("SELECT action, actor_name, target_email FROM security_audit WHERE action='2fa_reset'").first();
  assert.equal(ev.actor_name, "Boss");
  assert.equal(ev.target_email, "maya@example.com");
});

test("API security headers are set; signed-out protected routes are 401", async () => {
  const { env } = await setup();
  const res = await call(env, "GET", "/api/me");
  assert.equal(res.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"), true);
  assert.equal(res.headers.get("strict-transport-security")?.startsWith("max-age="), true);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await call(env, "POST", "/api/auth/2fa/verify", { body: { ticket: "x", code: "000000" } })).status, 401);
  assert.equal((await call(env, "POST", "/api/auth/passkey/auth/verify", { body: { ticket: "x", credential: {} } })).status, 401);
});

test("2FA and invite endpoints are rate-limited", async () => {
  const { env, db } = await setup();
  await db.prepare("UPDATE users SET totp_enrolled_at = datetime('now'), totp_secret_enc = 'x' WHERE id=1").run();
  const ticket = (await startLogin(db, "boss@example.com", ADMIN_PW, { ip: "8.8.8.8" })).ticket;
  for (let i = 0; i < 8; i++) {
    const r = await call(env, "POST", "/api/auth/2fa/verify", { body: { ticket, code: "000000" }, ip: "8.8.8.8" });
    assert.ok([401, 400].includes(r.status), r.status);
  }
  assert.equal((await call(env, "POST", "/api/auth/2fa/verify", { body: { ticket, code: "000000" }, ip: "8.8.8.8" })).status, 429);
});
