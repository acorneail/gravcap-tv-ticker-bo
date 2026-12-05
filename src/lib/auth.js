import { hashPassword, verifyPassword, randomToken, sha256, passwordProblems } from "./crypto.js";
import { HttpError, parseCookies } from "./http.js";
import { assertNotLocked, recordFailure, clearFailures, clientIp, LOCK_MESSAGE } from "./ratelimit.js";
import {
  generateRecoveryCodes, hashRecoveryCode, normalizeRecovery, newTotpSecret, base32Encode,
  otpauthUrl, verifyTotp, encryptTotpSecret, decryptTotpSecret
} from "./totp.js";
import { qrSvg } from "./qr.js";
import {
  registrationOptions, verifyRegistration, authenticationOptions, verifyAuthentication, defaultPasskeyName
} from "./passkeys.js";

export { clientIp, LOCK_MESSAGE, defaultPasskeyName };
export const SESSION_COOKIE = "gc_session";
const SESSION_DAYS = 14;
const TICKET_MIN = 10;

export function sessionCookie(token, maxAgeSec = SESSION_DAYS * 86400) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}
export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function normEmail(e) { return String(e || "").trim().toLowerCase(); }

function flags(row) {
  const passkeyCount = Number(row.passkey_count) || 0;
  const totpEnrolled = !!row.totp_enrolled_at;
  const has2fa = totpEnrolled || passkeyCount > 0;
  return {
    id: row.id, email: row.email, name: row.name, role: row.role,
    square_team_member_id: row.square_team_member_id,
    totp_enrolled: totpEnrolled, passkey_count: passkeyCount, has_2fa: has2fa,
    needs_enroll: row.role === "admin" && !has2fa
  };
}

export async function createSession(db, userId) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString();
  await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), userId, expires).run();
  return token;
}

export async function getSessionUser(db, request) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const row = await db.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.square_team_member_id, u.totp_enrolled_at, s.expires_at,
            (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkey_count
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND u.disabled = 0`
  ).bind(await sha256(token)).first();
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return null;
  }
  return flags(row);
}

export async function destroySession(db, request) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (token) await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
}

export async function destroyAllSessions(db, userId) {
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
}

async function loadUserFlags(db, userId) {
  const row = await db.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.square_team_member_id, u.totp_enrolled_at,
            (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkey_count
       FROM users u WHERE u.id = ? AND u.disabled = 0`
  ).bind(userId).first();
  return row ? flags(row) : null;
}

export async function twoFactorStatus(db, userId) { return loadUserFlags(db, userId); }

export async function listPasskeys(db, userId) {
  return (await db.prepare(
    "SELECT id, name, device_type, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at"
  ).bind(userId).all()).results;
}

export async function methodsFor(db, user) {
  const codes = await db.prepare("SELECT COUNT(*) AS n FROM totp_recovery_codes WHERE user_id = ? AND used_at IS NULL").bind(user.id).first();
  const status = await loadUserFlags(db, user.id);
  const methods = [];
  if (status.passkey_count) methods.push("passkey");
  if (status.totp_enrolled) methods.push("totp");
  if ((codes?.n || 0) > 0) methods.push("recovery");
  return { ...status, methods, recovery_left: codes?.n || 0 };
}

export async function login(db, emailIn, password, { ip } = {}) {
  const email = normEmail(emailIn);
  if (!email || !password) throw new HttpError(400, "Enter your email and password.");
  await assertNotLocked(db, { email, ip, kind: "login" });
  const user = await db.prepare("SELECT * FROM users WHERE email = ? AND disabled = 0").bind(email).first();
  const ok = user ? await verifyPassword(password, user.password_hash) : await verifyPassword(password, DUMMY_HASH);
  if (!user || !ok) {
    await recordFailure(db, { email, ip, kind: "login" });
    throw new HttpError(401, "That email and password don't match.");
  }
  await clearFailures(db, { email, kind: "login" });
  return user;
}

export async function startLogin(db, emailIn, password, { ip, request } = {}) {
  if (request) await destroySession(db, request); // rotate any existing session cookie
  const user = await login(db, emailIn, password, { ip });
  const status = await methodsFor(db, user);
  if (status.has_2fa) {
    const ticket = await createTicket(db, user.id, "verify");
    return { status: "need_2fa", ticket, methods: status.methods, name: user.name, role: user.role };
  }
  if (user.role === "admin") {
    const ticket = await createTicket(db, user.id, "enroll");
    return { status: "enroll", ticket, name: user.name, role: user.role };
  }
  const token = await createSession(db, user.id);
  return { status: "ok", role: user.role, token };
}

// Fixed dummy hash so unknown emails take the same time as real ones.
const DUMMY_HASH = "pbkdf2-sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function createInvite(db, { email, name, squareTeamMemberId, createdBy, role = "employee" }) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
  const e = normEmail(email);
  const r = role === "admin" ? "admin" : "employee";
  const existing = await db.prepare("SELECT id FROM users WHERE email = ?").bind(e).first();
  if (existing) throw new HttpError(409, "Someone with that email already has a login.");
  await db.prepare(
    "INSERT INTO invites (token_hash, email, name, role, square_team_member_id, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(await sha256(token), e, name, r, squareTeamMemberId || null, expires, createdBy ?? null).run();
  return { token, expires_at: expires, role: r, email: e, name };
}

export async function acceptInvite(db, token, password) {
  const problem = passwordProblems(password);
  if (problem) throw new HttpError(400, problem);
  const inv = await db.prepare("SELECT * FROM invites WHERE token_hash = ?").bind(await sha256(String(token || ""))).first();
  if (!inv || inv.used_at || new Date(inv.expires_at) < new Date()) throw new HttpError(400, "This invite link has expired or was already used. Ask your manager for a new one.");
  const hash = await hashPassword(password);
  let res;
  try {
    res = await db.prepare(
      "INSERT INTO users (email, name, role, password_hash, square_team_member_id) VALUES (?, ?, ?, ?, ?)"
    ).bind(inv.email, inv.name, inv.role, hash, inv.square_team_member_id).run();
  } catch {
    throw new HttpError(409, "Someone with that email already has a login.");
  }
  await db.prepare("UPDATE invites SET used_at = datetime('now') WHERE token_hash = ?").bind(inv.token_hash).run();
  return { id: res.meta.last_row_id, email: inv.email, name: inv.name, role: inv.role };
}

export async function lookupInvite(db, token) {
  const inv = await db.prepare("SELECT email, name, role, expires_at, used_at FROM invites WHERE token_hash = ?").bind(await sha256(String(token || ""))).first();
  if (!inv || inv.used_at || new Date(inv.expires_at) < new Date()) return null;
  return { email: inv.email, name: inv.name, role: inv.role };
}

/** CSRF defence for cookie auth: mutating requests must come from our own origin. */
export function checkOrigin(request) {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  if (!origin || origin !== url.origin) throw new HttpError(403, "Cross-site request blocked.");
}

export function requireRole(user, role) {
  if (!user) throw new HttpError(401, "Please sign in.");
  if (role === "admin" && user.role !== "admin") throw new HttpError(403, "Managers only.");
}

// ---------- tickets, audit, 2FA ----------
export async function createTicket(db, userId, purpose, meta = null, ttlMin = TICKET_MIN) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + ttlMin * 60_000).toISOString();
  if (userId != null) {
    await db.prepare("DELETE FROM auth_tickets WHERE expires_at < datetime('now') OR (user_id = ? AND purpose = ? AND used_at IS NULL)").bind(userId, purpose).run();
  } else {
    await db.prepare("DELETE FROM auth_tickets WHERE expires_at < datetime('now')").run();
  }
  await db.prepare(
    "INSERT INTO auth_tickets (ticket_hash, user_id, purpose, expires_at, meta) VALUES (?, ?, ?, ?, ?)"
  ).bind(await sha256(token), userId, purpose, expires, meta ? JSON.stringify(meta) : null).run();
  return token;
}

export async function readTicket(db, token, purposes) {
  const want = Array.isArray(purposes) ? purposes : [purposes];
  const row = await db.prepare("SELECT * FROM auth_tickets WHERE ticket_hash = ?").bind(await sha256(String(token || ""))).first();
  if (!row || row.used_at || new Date(row.expires_at) < new Date() || !want.includes(row.purpose)) {
    throw new HttpError(401, "That step expired. Please sign in again.");
  }
  const user = await loadUserFlags(db, row.user_id);
  if (!user) throw new HttpError(401, "That step expired. Please sign in again.");
  return { row, user, meta: row.meta ? JSON.parse(row.meta) : {} };
}

export async function setTicketMeta(db, token, meta) {
  await db.prepare("UPDATE auth_tickets SET meta = ? WHERE ticket_hash = ?").bind(JSON.stringify(meta), await sha256(String(token || ""))).run();
}

export async function consumeTicket(db, token) {
  await db.prepare("UPDATE auth_tickets SET used_at = datetime('now') WHERE ticket_hash = ?").bind(await sha256(String(token || ""))).run();
}

export async function writeAudit(db, { actor, action, target, detail, ip }) {
  await db.prepare(
    "INSERT INTO security_audit (actor_id, actor_name, action, target_user_id, target_email, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(actor?.id ?? null, actor?.name || actor?.email || "System", action, target?.id ?? null, target?.email ?? null, detail || null, ip || null).run();
}

export async function listAudit(db, limit = 30) {
  return (await db.prepare(
    "SELECT id, actor_name, action, target_email, detail, at FROM security_audit ORDER BY id DESC LIMIT ?"
  ).bind(limit).all()).results;
}

async function sessionFor(db, user, { ticket, request } = {}) {
  if (ticket) await consumeTicket(db, ticket);
  if (request) await destroySession(db, request);
  const token = await createSession(db, user.id);
  return { status: "ok", role: user.role, token };
}

/** Finish login after a second step, or after a manager finishes enrollment. */
export async function finishWithSession(db, user, ticket, request) {
  const status = await loadUserFlags(db, user.id);
  if (status.role === "admin" && !status.has_2fa) throw new HttpError(400, "Set up Touch ID, Face ID, or an authenticator app first.");
  return sessionFor(db, status, { ticket, request });
}

export async function issueRecoveryCodes(db, user, { ip, actor } = {}) {
  const codes = generateRecoveryCodes(8);
  const stmts = [db.prepare("DELETE FROM totp_recovery_codes WHERE user_id = ?").bind(user.id)];
  for (const c of codes) stmts.push(db.prepare("INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES (?, ?)").bind(user.id, await hashRecoveryCode(c)));
  await db.batch(stmts);
  await writeAudit(db, { actor: actor || user, action: "recovery_issued", target: user, detail: "New backup codes created", ip });
  return codes;
}

export async function startTotpEnroll(db, env, user) {
  if (!env.TOKEN_ENC_KEY) throw new HttpError(500, "Two-step login isn't configured on the server yet.");
  const secret = newTotpSecret();
  const secretB32 = base32Encode(secret);
  const url = otpauthUrl({ email: user.email, secretB32 });
  const enc = await encryptTotpSecret(secret, env.TOKEN_ENC_KEY);
  return { secretB32, otpauth: url, qr_svg: qrSvg(url), pending_enc: enc };
}

export async function confirmTotpEnroll(db, env, user, { code, pendingEnc, ip, actor }) {
  if (!env.TOKEN_ENC_KEY) throw new HttpError(500, "Two-step login isn't configured on the server yet.");
  const secret = await decryptTotpSecret(pendingEnc, env.TOKEN_ENC_KEY);
  const check = await verifyTotp(secret, code);
  if (!check.ok) throw new HttpError(400, "That code didn't work. Wait for a new one and try again.");
  await db.prepare("UPDATE users SET totp_secret_enc = ?, totp_enrolled_at = datetime('now'), totp_last_step = ? WHERE id = ?")
    .bind(pendingEnc, check.step, user.id).run();
  await writeAudit(db, { actor: actor || user, action: "totp_enrolled", target: user, detail: "Authenticator app turned on", ip });
  const existing = await db.prepare("SELECT COUNT(*) AS n FROM totp_recovery_codes WHERE user_id = ? AND used_at IS NULL").bind(user.id).first();
  const recovery_codes = existing?.n ? null : await issueRecoveryCodes(db, user, { ip, actor: actor || user });
  return { ok: true, recovery_codes };
}

export async function verifyTotpLogin(db, env, user, code, { ip, ticket, request } = {}) {
  await assertNotLocked(db, { email: user.email, ip, kind: "2fa" });
  if (!user.totp_enrolled && !(await loadUserFlags(db, user.id)).totp_enrolled) {
    await recordFailure(db, { email: user.email, ip, kind: "2fa" });
    throw new HttpError(401, "That code didn't work. Try again.");
  }
  const row = await db.prepare("SELECT totp_secret_enc, totp_last_step, totp_enrolled_at FROM users WHERE id = ?").bind(user.id).first();
  if (!row?.totp_secret_enc) {
    await recordFailure(db, { email: user.email, ip, kind: "2fa" });
    throw new HttpError(401, "That code didn't work. Try again.");
  }
  let check;
  try {
    const secret = await decryptTotpSecret(row.totp_secret_enc, env.TOKEN_ENC_KEY);
    check = await verifyTotp(secret, code, { lastStep: row.totp_last_step });
  } catch {
    check = { ok: false };
  }
  if (!check.ok) {
    await recordFailure(db, { email: user.email, ip, kind: "2fa" });
    throw new HttpError(401, "That code didn't work. Try again.");
  }
  await db.prepare("UPDATE users SET totp_last_step = ? WHERE id = ?").bind(check.step, user.id).run();
  await clearFailures(db, { email: user.email, kind: "2fa" });
  return finishWithSession(db, user, ticket, request);
}

export async function verifyRecoveryLogin(db, user, code, { ip, ticket, request, actor } = {}) {
  await assertNotLocked(db, { email: user.email, ip, kind: "2fa" });
  const hash = await hashRecoveryCode(code);
  if (normalizeRecovery(code).length < 8) {
    await recordFailure(db, { email: user.email, ip, kind: "2fa" });
    throw new HttpError(401, "That code didn't work. Try again.");
  }
  const row = await db.prepare("SELECT used_at FROM totp_recovery_codes WHERE user_id = ? AND code_hash = ?").bind(user.id, hash).first();
  if (!row || row.used_at) {
    await recordFailure(db, { email: user.email, ip, kind: "2fa" });
    throw new HttpError(401, "That code didn't work. Try again.");
  }
  await db.prepare("UPDATE totp_recovery_codes SET used_at = datetime('now') WHERE user_id = ? AND code_hash = ?").bind(user.id, hash).run();
  await clearFailures(db, { email: user.email, kind: "2fa" });
  await writeAudit(db, { actor: actor || user, action: "recovery_used", target: user, detail: "Signed in with a backup code", ip });
  return finishWithSession(db, user, ticket, request);
}

export async function beginPasskeyRegister(db, request, env, user) {
  const existing = (await db.prepare("SELECT credential_id, transports FROM passkeys WHERE user_id = ?").bind(user.id).all()).results;
  const { options } = await registrationOptions(request, env, user, existing);
  return options;
}

export async function completePasskeyRegister(db, request, env, user, { response, name, expectedChallenge, ip, actor }) {
  const saved = await verifyRegistration(request, env, expectedChallenge, response);
  const label = String(name || defaultPasskeyName(request.headers.get("user-agent") || "")).trim().slice(0, 60) || "This device";
  try {
    await db.prepare(
      `INSERT INTO passkeys (user_id, credential_id, public_key, sign_count, device_type, backed_up, transports, name, aaguid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(user.id, saved.credentialId, saved.publicKey, saved.signCount, saved.deviceType, saved.backedUp, JSON.stringify(saved.transports || []), label, saved.aaguid).run();
  } catch {
    throw new HttpError(409, "That passkey is already registered.");
  }
  await writeAudit(db, { actor: actor || user, action: "passkey_added", target: user, detail: `Added passkey “${label}”`, ip });
  const status = await loadUserFlags(db, user.id);
  const codesLeft = (await db.prepare("SELECT COUNT(*) AS n FROM totp_recovery_codes WHERE user_id = ? AND used_at IS NULL").bind(user.id).first())?.n || 0;
  const recovery_codes = (status.role === "admin" && !codesLeft) ? await issueRecoveryCodes(db, status, { ip, actor: actor || user }) : null;
  return { ok: true, name: label, id: saved.credentialId, recovery_codes, ...status };
}

export async function beginPasskeyAuth(db, request, env, user /* null for passwordless */) {
  const allow = user
    ? (await db.prepare("SELECT credential_id, transports FROM passkeys WHERE user_id = ?").bind(user.id).all()).results
    : null;
  if (user && (!allow || !allow.length)) throw new HttpError(400, "No passkey is set up on this login.");
  const { options } = await authenticationOptions(request, env, allow);
  return options;
}

export async function completePasskeyAuth(db, request, env, { response, expectedChallenge, expectedUserId, ip, ticket }) {
  await assertNotLocked(db, { ip, kind: "2fa" });
  const credId = String(response?.id || "");
  const stored = credId ? await db.prepare("SELECT * FROM passkeys WHERE credential_id = ?").bind(credId).first() : null;
  if (!stored) {
    await recordFailure(db, { ip, kind: "2fa" });
    throw new HttpError(401, "No passkey on this device matched. Sign in with your email and password, or use a backup code.");
  }
  if (expectedUserId && stored.user_id !== expectedUserId) {
    await recordFailure(db, { ip, kind: "2fa" });
    throw new HttpError(401, "That passkey couldn't be verified. Try again.");
  }
  try {
    const result = await verifyAuthentication(request, env, expectedChallenge, response, stored);
    await db.prepare("UPDATE passkeys SET sign_count = ?, last_used_at = datetime('now') WHERE id = ?").bind(result.newCounter, stored.id).run();
  } catch (e) {
    await recordFailure(db, { email: "", ip, kind: "2fa" });
    throw e;
  }
  const user = await loadUserFlags(db, stored.user_id);
  if (!user) throw new HttpError(401, "That login is no longer active.");
  await clearFailures(db, { email: user.email, kind: "2fa" });
  await writeAudit(db, { actor: user, action: "passkey_signin", target: user, detail: `Signed in with “${stored.name}”`, ip });
  return finishWithSession(db, user, ticket, request);
}

export async function renamePasskey(db, user, id, name) {
  const label = String(name || "").trim().slice(0, 60);
  if (!label) throw new HttpError(400, "Give this passkey a short name.");
  const r = await db.prepare("UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?").bind(label, +id, user.id).run();
  if (!r.meta.changes) throw new HttpError(404, "That passkey wasn't found.");
  return { ok: true };
}

export async function removePasskey(db, user, id, { ip } = {}) {
  const status = await loadUserFlags(db, user.id);
  const row = await db.prepare("SELECT * FROM passkeys WHERE id = ? AND user_id = ?").bind(+id, user.id).first();
  if (!row) throw new HttpError(404, "That passkey wasn't found.");
  if (status.role === "admin" && status.passkey_count <= 1 && !status.totp_enrolled) {
    throw new HttpError(400, "Add an authenticator app or another passkey before removing this one.");
  }
  await db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").bind(+id, user.id).run();
  await writeAudit(db, { actor: user, action: "passkey_removed", target: user, detail: `Removed passkey “${row.name}”`, ip });
  return { ok: true };
}

export async function resetTwoFactor(db, admin, targetId, { ip } = {}) {
  if (+targetId === admin.id) throw new HttpError(400, "Ask another manager to reset yours, so you aren't locked out.");
  const target = await db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").bind(+targetId).first();
  if (!target) throw new HttpError(404, "That login wasn't found.");
  await db.batch([
    db.prepare("UPDATE users SET totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_step = NULL WHERE id = ?").bind(target.id),
    db.prepare("DELETE FROM totp_recovery_codes WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM passkeys WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM auth_tickets WHERE user_id = ?").bind(target.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id)
  ]);
  await writeAudit(db, { actor: admin, action: "2fa_reset", target, detail: "Two-step login and passkeys cleared. They'll set it up again next time they sign in.", ip });
  return { ok: true };
}
