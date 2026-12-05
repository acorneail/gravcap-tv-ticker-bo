import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { triviaBase, tvUrl, tvScreensCsp, TV_SCREENS, DEFAULT_TRIVIA_URL } from "../src/tv-screens.js";

const ORIGIN = "https://app.test";
async function setup(extraEnv = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, HOST_PIN: "123456", ...extraEnv };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee") };
  const tok = {}; for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const get = async (who, path, method = "GET") => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: who ? { cookie: `gc_session=${tok[who]}` } : {} }), env);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  return { get };
}

test("Live TV screens: owners get a mirror of the bar TV and each room TV, as spectators, with a frame-limited CSP", async () => {
  const { get } = await setup();
  const r = await get("admin", "/tv-screens");
  assert.equal(r.status, 200);
  for (const s of TV_SCREENS) assert.ok(r.text.includes(`src="${DEFAULT_TRIVIA_URL}/tv?room=${s.id}&amp;spectate=1"`.replace("&amp;", "&amp;")), s.id);
  assert.equal((r.text.match(/<iframe /g) || []).length, TV_SCREENS.length);
  assert.ok(TV_SCREENS.map((s) => s.id).join() === "bar,karaoke-20,party-30");
  const csp = r.headers.get("content-security-policy");
  assert.ok(csp.includes(`frame-src ${DEFAULT_TRIVIA_URL};`) && csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'"));
  assert.ok(!/<script(?![^>]*\bsrc=)/.test(r.text), "no inline scripts (CSP)");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.ok(!r.text.includes("123456") && !/pin/i.test(r.text.replace(/no host PIN is involved/, "")), "no host PIN anywhere on the page");
  assert.ok(!/token|authorization|bearer/i.test(r.text), "no credentials in the links");
});

test("Live TV screens: staff get 403, signed-out gets 401, and neither sees a frame", async () => {
  const { get } = await setup();
  const staff = await get("sam", "/tv-screens"); assert.equal(staff.status, 403); assert.ok(!staff.text.includes("<iframe"));
  const out = await get(null, "/tv-screens/"); assert.equal(out.status, 401); assert.ok(!out.text.includes("<iframe"));
});

test("TRIVIA_URL: only a plain https origin is accepted, anything else falls back to the live app", () => {
  assert.equal(triviaBase({}), DEFAULT_TRIVIA_URL);
  assert.equal(triviaBase({ TRIVIA_URL: "https://trivia.gravcapbrewing.com/some/path" }), "https://trivia.gravcapbrewing.com");
  for (const bad of ["http://evil.test", "javascript:alert(1)", "https://u:p@evil.test", "not a url", "https://x.test; script-src *"]) assert.equal(triviaBase({ TRIVIA_URL: bad }), DEFAULT_TRIVIA_URL);
  assert.equal(tvUrl("https://t.test", "karaoke-20"), "https://t.test/tv?room=karaoke-20&spectate=1");
  assert.ok(!tvScreensCsp("https://t.test").includes("*"));
});
