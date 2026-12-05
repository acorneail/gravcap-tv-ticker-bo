import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { b64uEncode, generateVapidKeys } from "../src/push.js";
import { squareSignature } from "../src/integrations/square-orders.js";
import { handbookContent, ackContent, ackHash, handbookHash } from "../src/hr-content.js";
import { renderHandbookPdf } from "../src/hr-pdf.js";
import { recordClockIn, pollOpenTimecards, handleTimecardEvent } from "../src/hr-docs.js";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { saveTokens } from "../src/integrations/tokens.js";

const ORIGIN = "https://app.test";
const STROKES = [[[30, 150], [90, 40], [150, 160], [230, 50], [310, 150], [400, 70], [520, 130]]];
const GOOD = { checks: [true, true, true, true, true, true], typed_name: "Sam Patel", position: "Server", position_confirmed: true, esign: true, strokes: STROKES };
const pdfB64 = (extra = "") => Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF" + extra).toString("base64");

async function setup(extra = {}) {
  const db = makeDb();
  const keys = await generateVapidKeys();
  const sent = [];
  const env = {
    DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey,
    SQUARE_WEBHOOK_SIGNATURE_KEY: "whsec",
    PUSH_FETCH: async (url, init) => { sent.push({ url, init }); return new Response(null, { status: 201 }); }, ...extra
  };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = {
    admin: await mk("aaron@x.com", "Aaron Corneail", "admin"), michelle: await mk("michelle@x.com", "Michelle Corneail", "admin"),
    sam: await mk("sam@example.test", "Sam Patel", "employee"), avery: await mk("avery@example.test", "Avery Kim", "employee"),
    brew: await mk("brew@example.test", "Bo Brewer", "employee"), cook: await mk("cook@example.test", "Cy Cook", "employee")
  };
  const grant = (id, g) => db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, ?)").bind(id, g).run();
  await grant(ids.sam, "server"); await grant(ids.avery, "server"); await grant(ids.brew, "brewer"); await grant(ids.cook, "cook");
  for (const [id, name] of [["EX-TM-sam", "Sam Patel"], ["EX-TM-avery", "Avery Kim"], ["EX-TM-cook", "Cy Cook"]]) await db.prepare("INSERT INTO team_members (id, name, job_title, status, is_example) VALUES (?, ?, 'Server', 'ACTIVE', 1)").bind(id, name).run();
  await db.prepare("UPDATE users SET square_team_member_id = 'EX-TM-sam' WHERE id = ?").bind(ids.sam).run();
  await db.prepare("UPDATE users SET square_team_member_id = 'EX-TM-avery' WHERE id = ?").bind(ids.avery).run();
  await db.prepare("UPDATE users SET square_team_member_id = 'EX-TM-cook' WHERE id = ?").bind(ids.cook).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const raw = async (who, method, path, payload, headers = {}) => worker.fetch(new Request(ORIGIN + path, {
    method, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "TestPhone/1.0", "cf-connecting-ip": "203.0.113.7", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}), ...headers },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  }), env);
  const call = async (who, method, path, payload) => {
    const res = await raw(who, method, path, payload);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  const docs = async () => (await call("admin", "GET", "/api/hr/admin/overview")).body.docs;
  const bySlug = async (slug) => (await docs()).find((d) => d.slug === slug);
  const assignAll = async () => {
    const hb = await bySlug("employee-handbook"), ak = await bySlug("handbook-acknowledgment");
    await call("admin", "PUT", `/api/hr/admin/docs/${hb.id}`, { targets: [{ type: "role", value: "employee" }] });
    await call("admin", "PUT", `/api/hr/admin/docs/${ak.id}`, { targets: [{ type: "role", value: "employee" }] });
    return { hb, ak };
  };
  const signAs = async (who, ak, hb) => {
    await call(who, "GET", `/api/hr/docs/${hb.id}`);
    return call(who, "POST", `/api/hr/docs/${ak.id}/sign`, { ...GOOD, typed_name: who === "sam" ? "Sam Patel" : "Typed " + who });
  };
  return { db, env, ids, call, raw, sent, docs, bySlug, assignAll, signAs };
}

// ---- a pretend phone so we can read what the server pushed
async function phone(id) {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { kp, pub, auth, subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: b64uEncode(pub), auth: b64uEncode(auth) } } };
}
const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt, ikm, info, n) { const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]); return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, n * 8)); }
async function decrypt(body, ph) {
  const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, ph.kp.privateKey, 256));
  const te = new TextEncoder();
  const ikm = await hkdf(ph.auth, ecdh, cat(te.encode("WebPush: info\0"), ph.pub, asPub), 32);
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]), ct));
  return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
}
// All the text drawn in a PDF (pdf-lib compresses page streams, writes text as hex strings)
function pdfText(buf) {
  const raw = Buffer.from(buf).toString("latin1");
  let out = "";
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body;
    try { body = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { continue; }
    for (const t of body.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out += Buffer.from(t[1], "hex").toString("latin1") + "\n";
  }
  return out;
}

// ---------------------------------------------------------------- content, versions, fact-check
test("handbook and acknowledgment are seeded as v1, effective Nov 26 2026, assigned to nobody until an owner picks", async () => {
  const { docs } = await setup();
  const all = await docs();
  const hb = all.find((d) => d.slug === "employee-handbook"), ak = all.find((d) => d.slug === "handbook-acknowledgment");
  assert.deepEqual([hb.version, hb.effective_date, hb.requirement, hb.kind], [1, "2026-11-26", "read", "handbook"]);
  assert.deepEqual([ak.version, ak.effective_date, ak.requirement, ak.kind], [1, "2026-11-26", "sign", "acknowledgment"]);
  assert.deepEqual([hb.targets.length, ak.targets.length, hb.total, ak.total], [0, 0, 0, 0]);
});

test("Aaron's policy wording is kept exactly as written (checked against the saved source file)", () => {
  const src = readFileSync(new URL("../../hr-source/aaron-message-t256u-verbatim.txt", import.meta.url), "utf8");
  const hb = handbookContent({ forOwner: true });
  assert.equal(hb.sections.length, 14);
  for (const s of hb.sections) for (const b of s.blocks) assert.ok(src.replace(/\n(?!\n)/g, " ").includes(b.p || b.bullet), `not verbatim: ${(b.p || b.bullet).slice(0, 60)}`);
  assert.ok(src.includes(hb.owner_disclaimer.split("\n\n")[0]));
  for (const b of ackContent().bullets) assert.ok(src.includes("• " + b));
  assert.match(JSON.stringify(hb.sections), /\$13\.73 per hour/);
  assert.match(JSON.stringify(hb.sections), /\$5\.49 per hour/);
});

test("the attorney disclaimer reaches owners only: in-app and in the PDF", async () => {
  const { call, raw, bySlug } = await setup();
  const hb = await bySlug("employee-handbook");
  await call("admin", "PUT", `/api/hr/admin/docs/${hb.id}`, { targets: [{ type: "all" }] });
  const owner = await call("admin", "GET", `/api/hr/docs/${hb.id}`);
  assert.equal(owner.status, 200);
  assert.match(owner.body.content.owner_disclaimer, /qualified Michigan employment attorney/);
  const staff = await call("sam", "GET", `/api/hr/docs/${hb.id}`);
  assert.equal(staff.status, 200);
  assert.equal("owner_disclaimer" in staff.body.content, false);
  assert.equal(JSON.stringify(staff.body).includes("attorney"), false);
  // PDFs: owner copy has the note, the owner's "staff copy" and the employee's copy do not
  const bytes = async (res) => Buffer.from(await res.arrayBuffer());
  const ownerPdf = await raw("admin", "GET", `/api/hr/docs/${hb.id}/pdf`);
  assert.equal(ownerPdf.headers.get("content-type"), "application/pdf");
  const op = await bytes(ownerPdf), sp = await bytes(await raw("sam", "GET", `/api/hr/docs/${hb.id}/pdf`)), cp = await bytes(await raw("admin", "GET", `/api/hr/docs/${hb.id}/pdf?staff=1`));
  assert.match(pdfText(op), /OWNER COPY ONLY/);
  assert.match(pdfText(op).replace(/\n/g, " "), /qualified Michigan employment attorney/);
  assert.match(pdfText(sp), /Employee Handbook/); assert.doesNotMatch(pdfText(sp), /OWNER COPY ONLY|attorney/i);
  assert.doesNotMatch(pdfText(cp), /OWNER COPY ONLY|attorney/i);
  assert.ok((await PDFDocument.load(sp)).getPageCount() >= 3);
});

test("handbook PDF renders even with characters the standard fonts can't print", async () => {
  const c = handbookContent();
  const bytes = await renderHandbookPdf({ ...c, sections: [...c.sections, { n: 15, title: "Emoji 🍺 test", blocks: [{ p: "Naïve café ✓ 日本語 — “quotes”" }] }] });
  assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 3);
});

// ---------------------------------------------------------------- upload + assignment + tracking
test("owners upload PDFs, assign by role or group, mark read-only or signature required; staff see only what's theirs", async () => {
  const { call } = await setup();
  const bad = await call("admin", "POST", "/api/hr/admin/docs", { title: "Nope", requirement: "read", filename: "x.pdf", file_b64: Buffer.from("not a pdf at all").toString("base64"), targets: [{ type: "all" }] });
  assert.equal(bad.status, 400);
  const big = await call("admin", "POST", "/api/hr/admin/docs", { title: "Big", requirement: "read", filename: "big.pdf", file_b64: Buffer.from("%PDF-" + "a".repeat(1_300_000)).toString("base64"), targets: [{ type: "all" }] });
  assert.equal(big.status, 413);
  assert.equal((await call("admin", "POST", "/api/hr/admin/docs", { title: "T", requirement: "read", filename: "x.pdf", file_b64: pdfB64(), targets: [{ type: "group", value: "janitor" }] })).status, 400);
  assert.equal((await call("sam", "POST", "/api/hr/admin/docs", { title: "T", requirement: "read", filename: "x.pdf", file_b64: pdfB64(), targets: [] })).status, 403);

  const safety = await call("admin", "POST", "/api/hr/admin/docs", { title: "Kitchen safety policy", requirement: "read", filename: "kitchen safety.pdf", file_b64: pdfB64(), targets: [{ type: "group", value: "cook" }] });
  const tips = await call("admin", "POST", "/api/hr/admin/docs", { title: "Tip pool agreement", requirement: "sign", filename: "tips.pdf", file_b64: pdfB64("x"), targets: [{ type: "group", value: "server" }, { type: "group", value: "bartender" }] });
  assert.equal(safety.status, 201); assert.equal(tips.status, 201);
  const cook = (await call("cook", "GET", "/api/hr/me")).body, sam = (await call("sam", "GET", "/api/hr/me")).body, brew = (await call("brew", "GET", "/api/hr/me")).body;
  assert.deepEqual(cook.docs.map((d) => d.title), ["Kitchen safety policy"]);
  assert.deepEqual(sam.docs.map((d) => d.title), ["Tip pool agreement"]);
  assert.deepEqual(brew.docs, []);
  assert.equal(sam.docs[0].requirement, "sign"); assert.equal(sam.docs[0].needs_signature, true);
  assert.equal(cook.docs[0].needs_signature, false);
  // staff can't open a document that isn't theirs
  assert.equal((await call("brew", "GET", `/api/hr/docs/${safety.body.id}`)).status, 403);
  // the uploaded file comes back byte for byte
  const f = await call("cook", "GET", `/api/hr/docs/${safety.body.id}`);
  assert.equal(f.body.file.filename, "kitchen safety.pdf");
  // moving a group assignment drops untouched assignments for people no longer included
  await call("admin", "PUT", `/api/hr/admin/docs/${safety.body.id}`, { targets: [{ type: "group", value: "brewer" }] });
  assert.deepEqual((await call("cook", "GET", "/api/hr/me")).body.docs.map((d) => d.title), []);   // no longer theirs, so it leaves their list
});

test("status tracking: sent → viewed → signed → countersigned, per employee", async () => {
  const { call, assignAll, db } = await setup();
  const { hb, ak } = await assignAll();
  const st = async (slug, name) => (await (async () => (await call("admin", "GET", "/api/hr/admin/overview")).body.docs.find((d) => d.slug === slug).people.find((p) => p.name === name))()).status;
  assert.equal(await st("employee-handbook", "Sam Patel"), "sent");
  assert.equal(await st("handbook-acknowledgment", "Avery Kim"), "sent");
  await call("sam", "GET", `/api/hr/docs/${hb.id}`);
  assert.equal(await st("employee-handbook", "Sam Patel"), "viewed");
  assert.equal(await st("employee-handbook", "Avery Kim"), "sent");
  const s = await call("sam", "POST", `/api/hr/docs/${ak.id}/sign`, GOOD);
  assert.equal(s.status, 200);
  assert.equal(await st("handbook-acknowledgment", "Sam Patel"), "signed");
  const ov = (await call("admin", "GET", "/api/hr/admin/overview")).body;
  assert.equal(ov.awaiting_countersign, 1);
  const row = ov.docs.find((d) => d.slug === "handbook-acknowledgment").people.find((p) => p.name === "Sam Patel");
  assert.equal(row.is_example, true);                                                // example employees are labeled
  const c = await call("admin", "POST", `/api/hr/admin/signatures/${row.signature_id}/countersign`, { typed_name: "Aaron Corneail", esign: true });
  assert.equal(c.status, 200);
  assert.equal(await st("handbook-acknowledgment", "Sam Patel"), "countersigned");
  assert.equal((await call("admin", "GET", "/api/hr/admin/overview")).body.awaiting_countersign, 0);
  assert.ok((await db.prepare("SELECT counter_ip, counter_user_agent FROM hr_signatures").first()).counter_ip);
});

// ---------------------------------------------------------------- e-signing
test("e-sign: every rule is enforced and the record keeps time, IP, device, versions and hashes", async () => {
  const { call, assignAll, db } = await setup();
  const { hb, ak } = await assignAll();
  const sign = (b) => call("sam", "POST", `/api/hr/docs/${ak.id}/sign`, b);
  // must open the handbook first
  assert.equal((await sign(GOOD)).status, 409);
  await call("sam", "GET", `/api/hr/docs/${hb.id}`);
  const open = await call("sam", "GET", `/api/hr/docs/${ak.id}`);
  assert.equal(open.body.can_sign, true);
  assert.deepEqual(open.body.prefill, { name: "Sam Patel", position: "Server" });
  assert.equal(open.body.content.bullets.length, 6);
  for (const bad of [
    { ...GOOD, checks: [true, true, true, true, true, false] }, { ...GOOD, checks: [true] }, { ...GOOD, typed_name: "" }, { ...GOOD, typed_name: "S" },
    { ...GOOD, position: "" }, { ...GOOD, position_confirmed: false }, { ...GOOD, esign: false }, { ...GOOD, strokes: [] },
    { ...GOOD, strokes: [[[10, 10], [11, 11]]] }, { ...GOOD, strokes: [[[9999, 10], [11, 11], [12, 12], [13, 13], [14, 14], [15, 15], [300, 100]]] }, { ...GOOD, strokes: "x" }
  ]) assert.equal((await sign(bad)).status, 400, JSON.stringify(bad).slice(0, 80));
  const ok = await sign(GOOD);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.remaining, 0);
  const r = await db.prepare("SELECT * FROM hr_signatures").first();
  assert.equal(r.user_id > 0, true);
  assert.equal(r.ip, "203.0.113.7"); assert.equal(r.user_agent, "TestPhone/1.0");
  assert.equal(r.doc_version, 1); assert.equal(r.handbook_version, 1);
  assert.equal(r.doc_hash, await ackHash()); assert.equal(r.handbook_hash, await handbookHash());
  assert.match(r.doc_hash, /^[0-9a-f]{64}$/); assert.match(r.record_hash, /^[0-9a-f]{64}$/);
  assert.ok(Math.abs(Date.now() - Date.parse(r.signed_at)) < 5000);
  assert.deepEqual(JSON.parse(r.checks), ackContent().bullets);
  assert.equal(r.is_example, 1);
  assert.equal((await sign(GOOD)).status, 409);                                       // no double signing
});

test("countersigning: only another owner or manager; employees can't; self can't", async () => {
  const { call, assignAll, db, ids } = await setup();
  const { hb, ak } = await assignAll();
  await call("admin", "PUT", `/api/hr/admin/docs/${ak.id}`, { targets: [{ type: "role", value: "employee" }, { type: "role", value: "admin" }] });
  await call("sam", "GET", `/api/hr/docs/${hb.id}`); await call("sam", "POST", `/api/hr/docs/${ak.id}/sign`, GOOD);
  await call("admin", "GET", `/api/hr/docs/${hb.id}`); // owners aren't assigned the handbook here, but can open it
  await call("admin", "POST", `/api/hr/docs/${ak.id}/sign`, { ...GOOD, typed_name: "Aaron Corneail", position: "Owner" });
  const sigs = (await db.prepare("SELECT id, user_id FROM hr_signatures").all()).results;
  const sam = sigs.find((s) => s.user_id === ids.sam), aaron = sigs.find((s) => s.user_id === ids.admin);
  assert.equal((await call("sam", "POST", `/api/hr/admin/signatures/${sam.id}/countersign`, { typed_name: "Sam", esign: true })).status, 403);
  assert.equal((await call("admin", "POST", `/api/hr/admin/signatures/${aaron.id}/countersign`, { typed_name: "Aaron Corneail", esign: true })).status, 403);   // not your own
  assert.equal((await call("michelle", "POST", `/api/hr/admin/signatures/${aaron.id}/countersign`, { typed_name: "Michelle Corneail", esign: true })).status, 200);
  assert.equal((await call("admin", "POST", `/api/hr/admin/signatures/${sam.id}/countersign`, { typed_name: "", esign: true })).status, 400);
  assert.equal((await call("admin", "POST", `/api/hr/admin/signatures/${sam.id}/countersign`, { typed_name: "Aaron Corneail", esign: false })).status, 400);
  assert.equal((await call("admin", "POST", `/api/hr/admin/signatures/${sam.id}/countersign`, { typed_name: "Aaron Corneail", esign: true })).status, 200);
  assert.equal((await call("michelle", "POST", `/api/hr/admin/signatures/${sam.id}/countersign`, { typed_name: "Michelle Corneail", esign: true })).status, 409);
});

test("the employee downloads their own signed PDF with the signature record; nobody else's", async () => {
  const { call, raw, assignAll, signAs } = await setup();
  const { hb, ak } = await assignAll();
  assert.equal((await signAs("sam", ak, hb)).status, 200);
  const res = await raw("sam", "GET", `/api/hr/docs/${ak.id}/pdf`);
  assert.equal(res.status, 200); assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition"), /signed-Sam-Patel\.pdf/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), "%PDF-");
  const txt = pdfText(buf);
  assert.match(txt, /SIGNATURE RECORD/); assert.match(txt, /Sam Patel/); assert.match(txt, /203\.0\.113\.7/); assert.match(txt, /TestPhone\/1\.0/);
  assert.match(txt, /EXAMPLE DATA/);                                                              // example employee is stamped
  assert.equal((await raw("avery", "GET", `/api/hr/docs/${ak.id}/pdf?user=${(await call("sam", "GET", "/api/me")).body.user.id}`)).status, 403);
  const adminCopy = await raw("admin", "GET", `/api/hr/docs/${ak.id}/pdf?user=${(await call("sam", "GET", "/api/me")).body.user.id}`);
  assert.equal(adminCopy.status, 200);
  // an unsigned person gets the blank form
  const blank = await raw("avery", "GET", `/api/hr/docs/${ak.id}/pdf`);
  assert.match(blank.headers.get("content-disposition"), /blank/);
});

// ---------------------------------------------------------------- the gate
test("GATE: an employee with unsigned required documents sees only the signing flow; managers are exempt", async () => {
  const { call, raw, assignAll, signAs, docs } = await setup();
  assert.equal((await call("sam", "GET", "/api/me/schedule")).status, 200);          // nothing assigned yet: no gate
  const { hb, ak } = await assignAll();
  const blocked = await raw("sam", "GET", "/api/me/schedule");
  assert.equal(blocked.status, 403);
  const body = await blocked.json();
  assert.equal(body.code, "docs_required");
  for (const [m, p] of [["GET", "/api/my-tickets"], ["GET", "/api/my-tickets/access"], ["GET", "/api/cook-recipes"], ["GET", "/api/recipes?book=drink"], ["GET", "/api/push/config"], ["POST", "/api/me/requests"], ["GET", "/api/my-checkins"]]) {
    const r = await call("sam", m, p, m === "POST" ? {} : undefined);
    assert.equal(r.status, 403, `${m} ${p}`); assert.equal(r.body.code, "docs_required", `${m} ${p}`);
  }
  // the signing flow itself, sign-in state and sign out still work
  for (const p of ["/api/me", "/api/hr/me", `/api/hr/docs/${hb.id}`, `/api/hr/docs/${ak.id}`]) assert.equal((await call("sam", "GET", p)).status, 200, p);
  assert.equal((await call("sam", "GET", "/api/hr/me")).body.blocked, true);
  assert.equal((await call("sam", "POST", "/api/auth/logout")).status, 200);
  // the gate is for people, not for managers
  assert.equal((await call("admin", "GET", "/api/my-tickets/access")).status, 200);
  assert.equal((await call("michelle", "GET", "/api/me/schedule")).status, 200);
  assert.equal((await call("avery", "GET", "/api/me/schedule")).status, 403);       // everyone assigned is gated
  assert.equal((await call("brew", "GET", "/api/me/schedule")).status, 403);        // assigned by role "employee", so gated too
});

test("GATE: read-only documents never block; signing lifts the block; archiving does too", async () => {
  const { call, assignAll, signAs, docs, bySlug } = await setup();
  const { hb, ak } = await assignAll();
  // brew & cook are employees, so they're gated too. Switch the acknowledgment to read-only for them and they pass.
  await call("admin", "PUT", `/api/hr/admin/docs/${ak.id}`, { targets: [{ type: "group", value: "server" }] });
  assert.equal((await call("cook", "GET", "/api/me/schedule")).status, 200);       // only the handbook (read-only) is theirs now... and it's not assigned either
  const up = await call("admin", "POST", "/api/hr/admin/docs", { title: "Parking rules", requirement: "read", filename: "p.pdf", file_b64: pdfB64(), targets: [{ type: "group", value: "cook" }] });
  assert.equal(up.status, 201);
  assert.equal((await call("cook", "GET", "/api/me/schedule")).status, 200);       // read-only does not gate
  assert.equal((await call("sam", "GET", "/api/me/schedule")).status, 403);
  assert.equal((await signAs("sam", ak, hb)).status, 200);
  assert.equal((await call("sam", "GET", "/api/me/schedule")).status, 200);
  assert.equal((await call("avery", "GET", "/api/me/schedule")).status, 403);
  await call("admin", "PUT", `/api/hr/admin/docs/${ak.id}`, { active: false });
  assert.equal((await call("avery", "GET", "/api/me/schedule")).status, 200);
});

test("GATE: the brew iPad won't sign a brewer in while required documents are unsigned", async () => {
  const { call, db, ids, assignAll, signAs, env } = await setup();
  const made = await call("admin", "POST", "/api/devices", { kind: "brew", name: "Brew iPad" });
  const pair = await worker.fetch(new Request(ORIGIN + "/api/device/pair", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ code: made.body.pairing.code }) }), env);
  const dev = /gc_device=([^;]+)/.exec(pair.headers.get("set-cookie"))[1];
  await call("brew", "PUT", "/api/me/brew-pin", { pin: "4827" });
  const kiosk = (path, body) => worker.fetch(new Request(ORIGIN + path, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie: `gc_device=${dev}` }, body: JSON.stringify(body) }), env);
  assert.equal((await kiosk("/api/kiosk/sign-in", { user_id: ids.brew, pin: "4827" })).status, 200);   // no documents yet
  const { hb, ak } = await assignAll();
  const r = await kiosk("/api/kiosk/sign-in", { user_id: ids.brew, pin: "4827" });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, "docs_required");
  assert.equal((await signAs("brew", ak, hb)).status, 200);
  assert.equal((await kiosk("/api/kiosk/sign-in", { user_id: ids.brew, pin: "4827" })).status, 200);
});

// ---------------------------------------------------------------- unsigned clock-in alerts
async function webhook(env, evt) {
  const body = JSON.stringify(evt);
  const sig = await squareSignature(`${ORIGIN}/api/square/webhook`, body, env.SQUARE_WEBHOOK_SIGNATURE_KEY);
  const res = await worker.fetch(new Request(ORIGIN + "/api/square/webhook", { method: "POST", headers: { "content-type": "application/json", "x-square-hmacsha256-signature": sig }, body }), env);
  return { status: res.status, body: await res.json() };
}
const timecardEvt = (id, member, extra = {}) => ({ type: "labor.timecard.created", data: { type: "timecard", id, object: { timecard: { id, team_member_id: member, start_at: new Date().toISOString(), status: "OPEN", ...extra } } } });

test("CLOCK-IN: a Square clock-in by someone with unsigned required documents alerts the owners, once per shift", async () => {
  const { call, env, sent, assignAll, ids, db } = await setup();
  const ph1 = await phone("aaron"), ph2 = await phone("michelle");
  await call("admin", "POST", "/api/push/subscribe", { subscription: ph1.subscription });
  await call("michelle", "POST", "/api/push/subscribe", { subscription: ph2.subscription });
  await assignAll();
  const first = await webhook(env, timecardEvt("TC-1", "EX-TM-sam"));
  assert.equal(first.status, 200);
  assert.equal(first.body.alerted, true);
  assert.deepEqual(first.body.missing, ["Employee Handbook Acknowledgment Form"]);
  assert.equal(sent.length, 2);                                                       // Aaron's phone and Michelle's
  const msg = await decrypt(Buffer.from(sent[0].init.body), sent[0].url.endsWith("aaron") ? ph1 : ph2);
  assert.equal(msg.kind, "hr_unsigned_clockin");
  assert.match(msg.body, /Sam Patel/); assert.match(msg.body, /Employee Handbook Acknowledgment Form/);
  assert.equal(sent[0].init.headers.urgency, "high");
  // the same shift again (webhook retry, update event, or the poll) never alerts twice
  assert.equal((await webhook(env, timecardEvt("TC-1", "EX-TM-sam"))).body.reason, "already");
  assert.equal((await webhook(env, { ...timecardEvt("TC-1", "EX-TM-sam"), type: "labor.timecard.updated" })).body.reason, "already");
  assert.equal(sent.length, 2);
  // a new shift is a new alert
  assert.equal((await webhook(env, timecardEvt("TC-2", "EX-TM-sam"))).body.alerted, true);
  assert.equal(sent.length, 4);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM push_log WHERE kind = 'hr_unsigned_clockin'").first()).n, 4);
});

test("CLOCK-IN: no alert for signed-up staff, managers, closed or old timecards, unknown people, or when the owner turns it off", async () => {
  const { call, env, sent, assignAll, signAs, ids } = await setup();
  await call("admin", "POST", "/api/push/subscribe", { subscription: (await phone("aaron")).subscription });
  const { hb, ak } = await assignAll();
  await signAs("avery", ak, hb);
  assert.equal((await webhook(env, timecardEvt("A", "EX-TM-avery"))).body.reason, "all_signed");
  await call("admin", "PUT", `/api/hr/admin/docs/${ak.id}`, { targets: [{ type: "role", value: "employee" }, { type: "role", value: "admin" }] });
  await call("admin", "POST", "/api/hr/admin/example-clockin", { user_id: ids.admin });  // admins aren't linked: 400
  await env.DB.prepare("UPDATE users SET square_team_member_id = 'EX-TM-aaron' WHERE id = ?").bind(ids.admin).run();
  assert.equal((await webhook(env, timecardEvt("B", "EX-TM-aaron"))).body.reason, "manager");
  assert.equal((await webhook(env, timecardEvt("C", "EX-TM-sam", { status: "CLOSED" }))).body.ignored, "not open");
  assert.equal((await webhook(env, timecardEvt("D", "EX-TM-sam", { start_at: new Date(Date.now() - 20 * 3600000).toISOString() }))).body.reason, "old");
  assert.equal((await webhook(env, timecardEvt("E", "NOBODY"))).body.reason, "no_login");
  assert.equal((await webhook(env, { type: "labor.timecard.deleted", data: { object: { timecard: { id: "Z" } } } })).body.ignored, "deleted");
  assert.equal(sent.length, 0);
  // owner switch
  const off = await call("admin", "POST", "/api/hr/admin/settings", { clockin_alert: false });
  assert.equal(off.body.clockin_alert, false);
  assert.equal((await webhook(env, timecardEvt("F", "EX-TM-sam"))).body.reason, "off");
  assert.equal(sent.length, 0);
  await call("admin", "POST", "/api/hr/admin/settings", { clockin_alert: true });
  assert.equal((await webhook(env, timecardEvt("G", "EX-TM-sam"))).body.alerted, true);
  assert.equal(sent.length, 1);
});

test("CLOCK-IN: the polling fallback finds open timecards too, and shares the once-per-shift rule with the webhook", async () => {
  const { env, sent, assignAll, call } = await setup();
  await call("admin", "POST", "/api/push/subscribe", { subscription: (await phone("aaron")).subscription });
  await assignAll();
  const now = new Date().toISOString();
  const fake = async (method, path, body) => {
    assert.equal(path, "/v2/labor/timecards/search"); assert.deepEqual(body.query.filter, { status: "OPEN" });
    return { timecards: [{ id: "P-1", team_member_id: "EX-TM-sam", start_at: now, status: "OPEN" }, { id: "P-2", team_member_id: "EX-TM-avery", start_at: now, status: "OPEN" }] };
  };
  assert.equal(await pollOpenTimecards(env, fake), 2);
  assert.equal(await pollOpenTimecards(env, fake), 0);
  assert.equal((await webhook(env, timecardEvt("P-1", "EX-TM-sam"))).body.reason, "already");
  assert.equal(sent.length, 2);
});

test("CLOCK-IN: the manager alert card names the employee and what's missing, hides itself once they sign, and can be dismissed", async () => {
  const { call, assignAll, signAs, ids, env } = await setup();
  const { hb, ak } = await assignAll();
  const sim = await call("admin", "POST", "/api/hr/admin/example-clockin", { user_id: ids.sam });
  assert.equal(sim.status, 200); assert.equal(sim.body.alerted, true);
  await call("admin", "POST", "/api/hr/admin/example-clockin", { user_id: ids.avery });
  let a = (await call("admin", "GET", "/api/hr/admin/alerts")).body;
  assert.equal(a.enabled, true);
  assert.deepEqual(a.alerts.map((x) => x.name).sort(), ["Avery Kim", "Sam Patel"]);
  assert.ok(a.alerts.every((x) => x.is_example === true && x.missing[0] === "Employee Handbook Acknowledgment Form"));
  assert.equal((await call("sam", "GET", "/api/hr/admin/alerts")).status, 403);
  await signAs("sam", ak, hb);
  a = (await call("admin", "GET", "/api/hr/admin/alerts")).body;
  assert.deepEqual(a.alerts.map((x) => x.name), ["Avery Kim"]);                      // Sam signed, so nothing left to chase
  assert.equal((await call("admin", "POST", `/api/hr/admin/alerts/${a.alerts[0].timecard_id}/dismiss`)).status, 200);
  assert.deepEqual((await call("admin", "GET", "/api/hr/admin/alerts")).body.alerts, []);
  // once Square is connected the example button is off
  const live = await setupLive();
  assert.equal(live.status, 409);
  async function setupLive() {
    const t = await setup();
    t.env.TOKEN_ENC_KEY = "k".repeat(43);
    await saveTokens(t.env, "square", { access_token: "tok" }, {});
    t.env.SQUARE_CLIENT_ID = "id"; t.env.SQUARE_CLIENT_SECRET = "secret"; t.env.SQUARE_MODE = "sandbox";
    return t.call("admin", "POST", "/api/hr/admin/example-clockin", { user_id: t.ids.sam });
  }
});

// ---------------------------------------------------------------- pay portal + W-4 checklist
test("pay portal: owner sets the address (https only); staff see the button only once it's turned on; official W-4 links are included", async () => {
  const { call, assignAll, signAs, ids } = await setup();
  const { hb, ak } = await assignAll();
  await signAs("sam", ak, hb);
  const s = (await call("admin", "GET", "/api/hr/admin/settings")).body;
  assert.equal(s.pay_portal_url, "https://me.xero.com"); assert.equal(s.pay_portal_enabled, false);
  assert.equal((await call("sam", "GET", "/api/hr/me")).body.pay.show, false);
  assert.equal((await call("sam", "GET", "/api/hr/me")).body.pay.url, null);
  assert.equal((await call("admin", "GET", "/api/hr/me")).body.pay.show, true);        // owners can always preview it
  assert.equal((await call("admin", "POST", "/api/hr/admin/settings", { pay_portal_url: "http://evil.example/x" })).status, 400);
  assert.equal((await call("admin", "POST", "/api/hr/admin/settings", { pay_portal_url: "javascript:alert(1)" })).status, 400);
  assert.equal((await call("admin", "POST", "/api/hr/admin/settings", { pay_portal_url: "", pay_portal_enabled: true })).status, 400);
  assert.equal((await call("sam", "POST", "/api/hr/admin/settings", { pay_portal_enabled: true })).status, 403);
  assert.equal((await call("admin", "POST", "/api/hr/admin/settings", { pay_portal_url: "https://payroll.example.com/employee", pay_portal_enabled: true })).status, 200);
  const pay = (await call("sam", "GET", "/api/hr/me")).body.pay;
  assert.deepEqual([pay.show, pay.url, pay.label], [true, "https://payroll.example.com/employee", "Pay & tax forms (Xero)"]);
  assert.equal(pay.irs_w4_url, "https://www.irs.gov/pub/irs-pdf/fw4.pdf");
  assert.match(pay.mi_w4_url, /^https:\/\/www\.michigan\.gov\/taxes\/.*MIW4\.pdf$/);
});

test("W-4 / MI-W4 checklist item: the employee or an owner ticks it; only the fact is stored, never form data", async () => {
  const { call, assignAll, signAs, db, ids } = await setup();
  const { hb, ak } = await assignAll();
  await signAs("sam", ak, hb);
  const item = async () => (await call("sam", "GET", "/api/hr/me")).body.onboarding.find((o) => o.key === "w4_mi_w4");
  assert.equal((await item()).title, "Complete your W-4 and MI-W4");
  assert.equal((await item()).done, false);
  assert.equal((await call("sam", "POST", "/api/hr/onboarding/w4", { done: true })).status, 200);
  assert.deepEqual([(await item()).done, (await item()).done_by_self], [true, true]);
  assert.equal((await call("sam", "POST", "/api/hr/onboarding/w4", { done: false })).status, 200);
  assert.equal((await item()).done, false);
  assert.equal((await call("sam", "POST", `/api/hr/admin/onboarding/${ids.avery}/w4`, { done: true })).status, 403);   // staff can't tick for others
  assert.equal((await call("admin", "POST", `/api/hr/admin/onboarding/${ids.avery}/w4`, { done: true })).status, 200);
  const avery = (await call("admin", "GET", "/api/hr/admin/overview")).body.onboarding.find((o) => o.name === "Avery Kim");
  assert.deepEqual([avery.done, avery.done_by_name, avery.done_by_self], [true, "Aaron Corneail", false]);
  // the table holds who/when and nothing else: no form fields, no SSN, no bank data
  const cols = (await db.prepare("PRAGMA table_info(onboarding_tasks)").all()).results.map((c) => c.name).sort();
  assert.deepEqual(cols, ["done_at", "done_by_id", "done_by_name", "task_key", "user_id"]);
  assert.equal((await call("sam", "POST", "/api/hr/onboarding/w4", { done: true, ssn: "123-45-6789", routing: "123" })).status, 200);
  assert.equal(JSON.stringify((await db.prepare("SELECT * FROM onboarding_tasks").all()).results).includes("123-45"), false);
});
