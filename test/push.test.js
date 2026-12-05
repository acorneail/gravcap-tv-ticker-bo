import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { b64uEncode, b64uDecode, encryptPayload, vapidHeader, generateVapidKeys, validEndpoint, pushToUsers, pushToGroup, pushToAdmins, pushConfig } from "../src/push.js";

const ORIGIN = "https://app.test";
const EP = (id = "abc") => `https://fcm.googleapis.com/fcm/send/${id}`;

// ---- a pretend phone: a real P-256 key pair and auth secret, so we can decrypt what the server sends ----
async function phone(id = "abc") {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { kp, pub, auth, subscription: { endpoint: EP(id), keys: { p256dh: b64uEncode(pub), auth: b64uEncode(auth) } } };
}
const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt, ikm, info, n) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, n * 8));
}
async function decrypt(body, ph) {
  const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, ph.kp.privateKey, 256));
  const te = new TextEncoder();
  const ikm = await hkdf(ph.auth, ecdh, cat(te.encode("WebPush: info\0"), ph.pub, asPub), 32);
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]), ct));
  assert.equal(plain[plain.length - 1], 2); // padding delimiter
  return new TextDecoder().decode(plain.slice(0, -1));
}

test("payload encryption matches the published RFC 8291 example byte for byte", async () => {
  const x = (s) => b64uDecode(s);
  const asPub = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
  const pub = x(asPub);
  const jwk = { kty: "EC", crv: "P-256", x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", ext: true };
  const ephemeral = {
    privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
    publicKey: await crypto.subtle.importKey("raw", pub, { name: "ECDH", namedCurve: "P-256" }, true, [])
  };
  const body = await encryptPayload(new TextEncoder().encode("When I grow up, I want to be a watermelon"),
    { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
    { ephemeral, salt: x("DGv6ra1nlYgDCS1FRnbzlw") });
  assert.equal(b64uEncode(body),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("a random phone can decrypt what we encrypt, and a different phone cannot", async () => {
  const a = await phone(), b = await phone("other");
  const body = await encryptPayload(new TextEncoder().encode('{"hi":1}'), a.subscription.keys);
  assert.equal(await decrypt(body, a), '{"hi":1}');
  await assert.rejects(() => decrypt(body, b));
});

test("VAPID header: ES256 JWT for the push service's origin, signed by the private key, matching public key", async () => {
  const keys = await generateVapidKeys();
  assert.equal(b64uDecode(keys.publicKey).length, 65);
  assert.equal(b64uDecode(keys.privateKey).length, 32);
  const env = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:owner@example.com" };
  const now = Date.now();
  const h = await vapidHeader(env, EP(), { now });
  const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h);
  assert.equal(k, keys.publicKey);
  const [head, claims, sig] = t.split(".");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64uDecode(head))), { typ: "JWT", alg: "ES256" });
  const c = JSON.parse(new TextDecoder().decode(b64uDecode(claims)));
  assert.equal(c.aud, "https://fcm.googleapis.com"); assert.equal(c.sub, "mailto:owner@example.com");
  assert.ok(c.exp > now / 1000 && c.exp <= now / 1000 + 24 * 3600);
  const pub = await crypto.subtle.importKey("raw", b64uDecode(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.equal(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, b64uDecode(sig), new TextEncoder().encode(`${head}.${claims}`)), true);
});

test("only the browsers' own push services are accepted as subscription endpoints", () => {
  for (const ok of [EP(), "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/Q123", "https://wns2-par02p.notify.windows.com/w/?token=x"]) assert.equal(validEndpoint(ok), true, ok);
  for (const bad of ["http://fcm.googleapis.com/x", "https://evil.example.com/x", "https://fcm.googleapis.com.evil.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com:8443/x", "javascript:alert(1)", "", "not a url"]) assert.equal(validEndpoint(bad), false, bad);
});

async function setup(extra = {}) {
  const db = makeDb();
  const keys = await generateVapidKeys();
  const sent = [];
  const env = {
    DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey,
    PUSH_FETCH: async (url, init) => { sent.push({ url, init }); return new Response(null, { status: sent.status ?? 201 }); }, ...extra
  };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam", "employee"), avery: await mk("av@x.com", "Avery", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.sam).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.avery).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  return { db, env, ids, call, sent };
}

test("subscribe, check, test alert, unsubscribe: per person, validated, and the sender uses VAPID + encryption", async () => {
  const { call, sent, db, ids } = await setup();
  const ph = await phone();
  assert.equal((await call(null, "GET", "/api/push/config")).status, 401);
  const cfg = (await call("sam", "GET", "/api/push/config")).body;
  assert.equal(cfg.enabled, true); assert.equal(cfg.subscribed, false); assert.ok(cfg.public_key.length > 60);
  assert.equal((await call("sam", "POST", "/api/push/subscribe", { subscription: { endpoint: "https://evil.example.com/x", keys: ph.subscription.keys } })).status, 400);
  assert.equal((await call("sam", "POST", "/api/push/subscribe", { subscription: { endpoint: EP(), keys: { p256dh: "AAAA", auth: "AAAA" } } })).status, 400);
  assert.equal((await call("sam", "POST", "/api/push/test")).status, 409);                               // nothing signed up yet
  assert.equal((await call("sam", "POST", "/api/push/subscribe", { subscription: ph.subscription })).status, 200);
  assert.deepEqual((await call("sam", "POST", "/api/push/check", { endpoint: EP() })).body, { subscribed: true, devices: 1 });
  assert.equal((await call("avery", "POST", "/api/push/check", { endpoint: EP() })).body.subscribed, false);   // Avery doesn't share Sam's phone
  const t = await call("sam", "POST", "/api/push/test");
  assert.equal(t.status, 200); assert.equal(t.body.ok, 1);
  assert.equal(sent.length, 1);
  const { url, init } = sent[0];
  assert.equal(url, EP());
  assert.equal(init.headers["content-encoding"], "aes128gcm"); assert.match(init.headers.authorization, /^vapid t=.+, k=.+$/);
  const msg = JSON.parse(await decrypt(init.body, ph));
  assert.equal(msg.title, "Gravcap test alert"); assert.equal(msg.kind, "test");
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM push_log WHERE ok = 1").first()).n, 1);
  // someone else can't remove Sam's phone
  await call("avery", "POST", "/api/push/unsubscribe", { endpoint: EP() });
  assert.equal((await call("sam", "POST", "/api/push/check", { endpoint: EP() })).body.subscribed, true);
  await call("sam", "POST", "/api/push/unsubscribe", { endpoint: EP() });
  assert.equal((await call("sam", "POST", "/api/push/check", { endpoint: EP() })).body.subscribed, false);
  // same phone signs in as another person: it moves, it isn't duplicated
  await call("sam", "POST", "/api/push/subscribe", { subscription: ph.subscription });
  await call("avery", "POST", "/api/push/subscribe", { subscription: ph.subscription });
  assert.equal((await db.prepare("SELECT user_id FROM push_subscriptions").all()).results.map((r) => r.user_id).join(), String(ids.avery));
});

test("generic sender: users, groups and managers; dead phones (410) are removed; failures are counted, never thrown", async () => {
  const { env, call, db, ids, sent } = await setup();
  const p1 = await phone("one"), p2 = await phone("two"), p3 = await phone("three");
  await call("sam", "POST", "/api/push/subscribe", { subscription: p1.subscription });
  await call("avery", "POST", "/api/push/subscribe", { subscription: p2.subscription });
  await call("admin", "POST", "/api/push/subscribe", { subscription: p3.subscription });
  const r = await pushToGroup(env, "server", { title: "Order ready", body: "Cust 12", url: "/my-tickets.html", tag: "ready-12" }, { kind: "order_ready" });
  assert.deepEqual([r.total, r.ok], [2, 2]);
  assert.equal(sent.filter((s) => s.url === EP("three")).length, 0);          // managers weren't in the server group
  const a = await pushToAdmins(env, { title: "Tank 3 is warm", body: "58°F", tag: "temp-3" }, { kind: "temp_alarm", urgency: "high" });
  assert.deepEqual([a.total, a.ok], [1, 1]);
  assert.equal(sent.at(-1).init.headers.urgency, "high"); assert.equal(sent.at(-1).init.headers.topic, "temp-3");
  assert.deepEqual((await db.prepare("SELECT kind, COUNT(*) n FROM push_log GROUP BY kind ORDER BY kind").all()).results.map((x) => [x.kind, x.n]), [["order_ready", 2], ["temp_alarm", 1]]);
  // a dead subscription is removed, a flaky one is counted
  const flaky = env.PUSH_FETCH;
  env.PUSH_FETCH = async (url) => new Response(null, { status: url === EP("one") ? 410 : 503 });
  const d = await pushToUsers(env, [ids.sam, ids.avery], { title: "x", body: "y" });
  assert.deepEqual([d.removed, d.failed], [1, 1]);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM push_subscriptions").first()).n, 2);
  env.PUSH_FETCH = async () => { throw new Error("network down"); };
  assert.equal((await pushToUsers(env, [ids.avery], { title: "x", body: "y" })).failed, 1);
  env.PUSH_FETCH = flaky;
});

test("without VAPID secrets the feature is off: config says so, subscribing and sending do nothing", async () => {
  const { env, call, ids, sent } = await setup({ VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" });
  assert.equal(pushConfig(env).enabled, false);
  assert.equal((await call("sam", "GET", "/api/push/config")).body.enabled, false);
  assert.equal((await call("sam", "POST", "/api/push/subscribe", { subscription: (await phone()).subscription })).status, 409);
  assert.equal((await call("sam", "POST", "/api/push/test")).status, 409);
  assert.deepEqual(await pushToUsers(env, [ids.sam], { title: "x" }), { total: 0, ok: 0, failed: 0, removed: 0 });
  assert.equal(sent.length, 0);
});

test("manager overview lists people and device counts, employees can't open it", async () => {
  const { call } = await setup();
  await call("sam", "POST", "/api/push/subscribe", { subscription: (await phone()).subscription });
  assert.equal((await call("sam", "GET", "/api/push/overview")).status, 403);
  const o = (await call("admin", "GET", "/api/push/overview")).body;
  assert.deepEqual(o.people.map((p) => [p.name, p.devices]), [["Sam", 1]]);
  assert.equal(JSON.stringify(o).includes("fcm.googleapis.com"), false);       // endpoints are never shown
});
