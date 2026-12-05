// Regression: a manager who is ALREADY signed in (invite link, session mode) registers a passkey and then taps
// "Set up an authenticator app" or "I'll do this later". Both used to fail with "That step expired. Please sign in again."
// because the passkey step hands out an "add_passkey" ticket and the next steps only accepted "enroll"/"add_totp".
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { hashPassword } from "../src/lib/crypto.js";
import { createSession, startLogin } from "../src/lib/auth.js";
import { LIVE_HOST } from "../src/lib/passkeys.js";
import { totpAt, base32Decode } from "../src/lib/totp.js";

const ORIGIN = `https://${LIVE_HOST}`;
const KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");
const PW = "manager-pass-123";

// ---- a tiny software authenticator (attestation "none", ES256) ----
const b64u = (b) => Buffer.from(b).toString("base64url");
function cbor(v) {
  const head = (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]);
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") { const s = Buffer.from(v); return Buffer.concat([head(3, s.length), s]); }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  const e = v instanceof Map ? [...v.entries()] : Object.entries(v);
  return Buffer.concat([head(5, e.length), ...e.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}
function makeCredential(challenge) {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
  const credId = randomBytes(32);
  const idLen = Buffer.from([0, credId.length]);
  const authData = Buffer.concat([createHash("sha256").update(LIVE_HOST).digest(), Buffer.from([0x45]), Buffer.from([0, 0, 0, 0]), Buffer.alloc(16), idLen, credId, cose]);
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin: ORIGIN, crossOrigin: false }));
  return {
    id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {},
    response: { clientDataJSON: b64u(clientData), attestationObject: b64u(cbor({ fmt: "none", attStmt: {}, authData })), transports: ["internal"] }
  };
}

async function setup() {
  const db = makeDb();
  const env = { DB: db, TOKEN_ENC_KEY: KEY, APP_BASE_URL: ORIGIN, ASSETS: { fetch: async () => new Response("asset") } };
  const id = (await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").bind("boss@example.com", "Boss", "admin", await hashPassword(PW)).run()).meta.last_row_id;
  const call = (method, path, { token, body } = {}) => worker.fetch(new Request(ORIGIN + path, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (Macintosh)", ...(token ? { cookie: `gc_session=${token}` } : {}), "cf-connecting-ip": "1.2.3.4" },
    body: body ? JSON.stringify(body) : (method === "POST" ? "{}" : undefined)
  }), env);
  return { db, env, id, call };
}
const j = async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) });

/** The page's own sequence in session mode: options (no ticket) -> authenticator -> register (with the returned ticket). */
async function registerPasskeyInSession(call, token) {
  const o = await j(await call("POST", "/api/auth/passkey/register/options", { token, body: {} }));
  assert.equal(o.status, 200);
  const r = await j(await call("POST", "/api/auth/passkey/register", { token, body: { ticket: o.body.ticket, credential: makeCredential(o.body.options.challenge) } }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.needs_enroll, false);
  return o.body.ticket;
}

test("session mode: passkey registered, then 'I'll do this later' finishes without error and keeps the session", async () => {
  const { db, id, call } = await setup();
  const token = await createSession(db, id);
  const ticket = await registerPasskeyInSession(call, token);
  const done = await j(await call("POST", "/api/auth/enroll/complete", { token, body: { ticket } }));
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.role, "admin");
  // still signed in, and the passkey is saved
  assert.equal((await call("GET", "/api/auth/passkeys", { token })).status, 200);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM passkeys WHERE user_id = ?").bind(id).first()).n, 1);
  // the ticket is single-use
  assert.equal((await call("POST", "/api/auth/enroll/complete", { token, body: { ticket } })).status, 401);
});

test("session mode: passkey registered, then 'Set up an authenticator app' works end to end", async () => {
  const { db, env, id, call } = await setup();
  const token = await createSession(db, id);
  const ticket = await registerPasskeyInSession(call, token);
  const start = await j(await call("POST", "/api/auth/2fa/totp/start", { token, body: { ticket } }));
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.ok(start.body.secret && start.body.qr_svg);
  const code = await totpAt(base32Decode(start.body.secret.replace(/\s/g, "")), Math.floor(Date.now() / 30_000));
  const confirm = await j(await call("POST", "/api/auth/2fa/totp/confirm", { token, body: { ticket: start.body.ticket, code } }));
  assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
  const done = await j(await call("POST", "/api/auth/enroll/complete", { token, body: { ticket: start.body.ticket } }));
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const u = await db.prepare("SELECT totp_enrolled_at FROM users WHERE id = ?").bind(id).first();
  assert.ok(u.totp_enrolled_at);
});

test("session mode: a ticket from the passkey step can't finish someone else's setup, or sign you in without a session", async () => {
  const { db, id, call } = await setup();
  const token = await createSession(db, id);
  const ticket = await registerPasskeyInSession(call, token);
  assert.equal((await call("POST", "/api/auth/enroll/complete", { body: { ticket } })).status, 401); // no session at all
  const other = (await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('o@example.com','O','employee','x')").run()).meta.last_row_id;
  const otherToken = await createSession(db, other);
  assert.equal((await call("POST", "/api/auth/enroll/complete", { token: otherToken, body: { ticket } })).status, 401);
});

test("ticket mode (password login -> enroll ticket): passkey then 'later' still signs in; 'later' without any 2FA is refused", async () => {
  const { db, id, call } = await setup();
  const login = await j(await call("POST", "/api/auth/login", { body: { email: "boss@example.com", password: PW } }));
  assert.equal(login.body.status, "enroll");
  const ticket = login.body.ticket;
  assert.equal((await call("POST", "/api/auth/enroll/complete", { body: { ticket } })).status, 400); // nothing set up yet
  const o = await j(await call("POST", "/api/auth/passkey/register/options", { body: { ticket } }));
  assert.equal(o.body.ticket, ticket);
  const r = await j(await call("POST", "/api/auth/passkey/register", { body: { ticket, credential: makeCredential(o.body.options.challenge) } }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const done = await call("POST", "/api/auth/enroll/complete", { body: { ticket } });
  assert.equal(done.status, 200);
  assert.match(done.headers.get("set-cookie") || "", /gc_session=/);
});
