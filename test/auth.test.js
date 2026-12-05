import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import { hashPassword, verifyPassword, encryptString, decryptString, randomToken, PBKDF2_ITERATIONS } from "../src/lib/crypto.js";
import { login, createSession, getSessionUser, createInvite, acceptInvite, checkOrigin, sessionCookie, requireRole } from "../src/lib/auth.js";

test("PBKDF2 hashes verify, are salted, and reject wrong passwords", async () => {
  const h1 = await hashPassword("correct horse battery");
  const h2 = await hashPassword("correct horse battery");
  assert.match(h1, new RegExp(`^pbkdf2-sha256\\$${PBKDF2_ITERATIONS}\\$`));
  assert.notEqual(h1, h2);
  assert.equal(await verifyPassword("correct horse battery", h1), true);
  assert.equal(await verifyPassword("wrong", h1), false);
  assert.equal(await verifyPassword("x", "garbage"), false);
});

test("AES-GCM token encryption round-trips and fails with another key", async () => {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const blob = await encryptString("sq0atp-secret-token", key);
  assert.ok(!blob.includes("secret"));
  assert.equal(await decryptString(blob, key), "sq0atp-secret-token");
  await assert.rejects(decryptString(blob, other));
});

test("session cookie flags", () => {
  const c = sessionCookie("abc");
  for (const f of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(c.includes(f), f);
});

async function seedUser(db, email, role = "admin", password = "manager-pass-123") {
  await db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").bind(email, "Test", role, await hashPassword(password)).run();
}

test("login, session lookup, and lockout after 5 failures", async () => {
  const db = makeDb();
  await seedUser(db, "boss@example.com");
  const user = await login(db, " BOSS@example.com ", "manager-pass-123");
  const token = await createSession(db, user.id);
  const req = new Request("https://app.test/api/me", { headers: { cookie: `gc_session=${token}` } });
  const s = await getSessionUser(db, req);
  assert.equal(s.email, "boss@example.com");
  assert.equal(s.role, "admin");
  assert.equal(await getSessionUser(db, new Request("https://app.test/", { headers: { cookie: "gc_session=nope" } })), null);
  for (let i = 0; i < 5; i++) await assert.rejects(login(db, "boss@example.com", "bad"), { status: 401 });
  await assert.rejects(login(db, "boss@example.com", "manager-pass-123"), { status: 429 });
});

test("invite flow creates an employee linked to a Square team member, single use", async () => {
  const db = makeDb();
  await seedUser(db, "boss@example.com");
  const inv = await createInvite(db, { email: "Maya@Example.com", name: "Maya", squareTeamMemberId: "TM1", createdBy: 1 });
  await assert.rejects(acceptInvite(db, inv.token, "short"), { status: 400 });
  const u = await acceptInvite(db, inv.token, "maya-long-password");
  assert.equal(u.role, "employee");
  const row = await db.prepare("SELECT * FROM users WHERE email = 'maya@example.com'").first();
  assert.equal(row.square_team_member_id, "TM1");
  await assert.rejects(acceptInvite(db, inv.token, "maya-long-password"), { status: 400 });
  await assert.rejects(createInvite(db, { email: "maya@example.com", name: "Maya", createdBy: 1 }), { status: 409 });
});

test("role and origin checks", () => {
  assert.throws(() => requireRole(null, "any"), { status: 401 });
  assert.throws(() => requireRole({ role: "employee" }, "admin"), { status: 403 });
  requireRole({ role: "admin" }, "admin");
  assert.throws(() => checkOrigin(new Request("https://app.test/api/x", { method: "POST", headers: { origin: "https://evil.test" } })), { status: 403 });
  assert.throws(() => checkOrigin(new Request("https://app.test/api/x", { method: "POST" })), { status: 403 });
  checkOrigin(new Request("https://app.test/api/x", { method: "POST", headers: { origin: "https://app.test" } }));
  checkOrigin(new Request("https://app.test/api/x"));
  assert.equal(randomToken().length, 43);
});

test("admin invite creates a manager login from the set-password flow", async () => {
  const db = makeDb();
  const inv = await createInvite(db, { email: "acorneail@example.com", name: "Aaron", role: "admin" });
  assert.equal(inv.role, "admin");
  const looked = await (await import("../src/lib/auth.js")).lookupInvite(db, inv.token);
  assert.equal(looked.role, "admin");
  const u = await acceptInvite(db, inv.token, "manager-long-password");
  assert.equal(u.role, "admin");
  assert.equal(u.email, "acorneail@example.com");
});
