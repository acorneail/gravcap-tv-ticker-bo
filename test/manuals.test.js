import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { MANUALS } from "../src/manuals.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async (req) => new Response("%PDF-fake", { headers: { "content-type": "application/pdf" } }) }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), cook: await mk("c@x.com", "Cy", "employee"), bar: await mk("b@x.com", "Bea", "employee"), none: await mk("n@x.com", "Nobody", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'cook')").bind(ids.cook).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'bartender')").bind(ids.bar).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const get = (who, path) => worker.fetch(new Request(ORIGIN + path, { headers: { origin: ORIGIN, ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) } }), env);
  return { db, env, get, tok };
}

test("all five manual PDFs ship as static assets", () => {
  for (const m of Object.values(MANUALS)) {
    const p = new URL(`../public/manuals/${m.file}`, import.meta.url);
    assert.ok(existsSync(p), m.file);
    assert.equal(readFileSync(p).subarray(0, 4).toString(), "%PDF");
  }
});

test("manuals need a sign-in; staff get only their own role; the Owners manual is managers-only", async () => {
  const { get } = await setup();
  assert.equal((await get(null, "/manuals/Gravcap-cook.pdf")).status, 401);
  const ok = await get("cook", "/manuals/Gravcap-cook.pdf");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "application/pdf");
  assert.equal(ok.headers.get("cache-control"), "private, no-cache");
  assert.equal((await get("cook", "/manuals/Gravcap-owner.pdf")).status, 403);
  assert.equal((await get("cook", "/manuals/Gravcap-server.pdf")).status, 403);
  assert.equal((await get("none", "/manuals/Gravcap-cook.pdf")).status, 403);
  assert.equal((await get("bar", "/manuals/Gravcap-bartender.pdf")).status, 200);
  for (const m of Object.values(MANUALS)) assert.equal((await get("admin", `/manuals/${m.file}`)).status, 200);
  assert.equal((await get("admin", "/manuals/nope.pdf")).status, 404);
  assert.equal((await get("admin", "/manuals/x/y.pdf")).status, 404);
});

test("the access list drives the Manual buttons", async () => {
  const { get } = await setup();
  const list = async (who) => (await (await get(who, "/api/manuals/access")).json()).manuals.map((m) => m.key);
  assert.deepEqual(await list("admin"), ["owner", "server", "bartender", "brewer", "cook"]);
  assert.deepEqual(await list("cook"), ["cook"]);
  assert.deepEqual(await list("none"), []);
  assert.equal((await get(null, "/api/manuals/access")).status, 401);
});

test("a paired iPad opens only its own manual", async () => {
  const { get, env, tok } = await setup();
  const call = (method, path, payload, cookie) => worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: payload ? JSON.stringify(payload) : undefined }), env);
  for (const [kind, own, other] of [["server", "server", "cook"], ["kitchen", "cook", "server"], ["brew", "brewer", "cook"]]) {
    const made = await (await call("POST", "/api/devices", { kind, name: kind }, `gc_session=${tok.admin}`)).json();
    const paired = await call("POST", "/api/device/pair", { code: made.pairing.code });
    const cookie = `gc_device=${/gc_device=([^;]+)/.exec(paired.headers.get("set-cookie"))[1]}`;
    const fetchPdf = (key) => worker.fetch(new Request(ORIGIN + `/manuals/${MANUALS[key].file}`, { headers: { cookie } }), env);
    assert.equal((await fetchPdf(own)).status, 200, kind);
    assert.equal((await fetchPdf(other)).status, 403, kind);
    assert.equal((await fetchPdf("owner")).status, 403, kind);
  }
});

test("the Worker runs first for /manuals/* so the PDFs are never public", () => {
  const cfg = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(cfg, /"run_worker_first": \[[^\]]*"\/manuals\/\*"/);
});
