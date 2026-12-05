import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { cleanVideoUrl, videoView } from "../src/watch-videos.js";

const ORIGIN = "https://app.test";

async function setup() {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), sam: await mk("sam@x.com", "Sam Server", "employee"), bob: await mk("bob@x.com", "Bob Brewer", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'server')").bind(ids.sam).run();
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'brewer')").bind(ids.bob).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const call = async (who, method, path, payload) => {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `gc_session=${tok[who]}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) }), env);
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body };
  };
  await call("admin", "PUT", "/api/pos/config", { enabled: true });
  return { db, env, ids, call };
}

test("video links: YouTube links are normalized, other https links kept, everything else refused", () => {
  assert.equal(cleanVideoUrl(""), null);
  assert.equal(cleanVideoUrl("   "), null);
  assert.equal(cleanVideoUrl("https://youtu.be/dCGS067s0zo?t=30"), "https://www.youtube.com/watch?v=dCGS067s0zo&t=30");
  assert.equal(cleanVideoUrl("youtube.com/shorts/dCGS067s0zo"), "https://www.youtube.com/watch?v=dCGS067s0zo");
  assert.equal(cleanVideoUrl("https://vimeo.com/123456"), "https://vimeo.com/123456");
  assert.throws(() => cleanVideoUrl("http://example.com/a.mp4"), /https/);
  assert.throws(() => cleanVideoUrl("javascript:alert(1)"), /https/);
  assert.throws(() => cleanVideoUrl("https://" + "a".repeat(600) + ".com"), /too long/);
  assert.deepEqual(videoView("https://www.youtube.com/watch?v=dCGS067s0zo&t=30"), { url: "https://www.youtube.com/watch?v=dCGS067s0zo&t=30", kind: "youtube", youtube_id: "dCGS067s0zo", start: 30 });
  assert.equal(videoView("https://vimeo.com/123456").kind, "link");
  assert.equal(videoView(null), null);
});

test("menu item videos: owner sets one; the POS item and the Kitchen iPad ticket line get it; other items get nothing", async () => {
  const h = await setup();
  const list = await h.call("admin", "GET", "/api/menu-videos");
  assert.equal(list.status, 200);
  assert.ok(list.body.items.length > 3);
  assert.ok(list.body.items.every((i) => i.video_url === ""));
  let menu = (await h.call("sam", "GET", "/api/pos/menu")).body;
  assert.ok(menu.items.every((i) => !("video" in i)), "no video key at all until a link is set");
  const club = list.body.items.find((i) => /club/i.test(i.name)) || list.body.items[0];
  const put = await h.call("admin", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "https://youtu.be/dCGS067s0zo" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.video.youtube_id, "dCGS067s0zo");
  menu = (await h.call("sam", "GET", "/api/pos/menu")).body;
  const withVid = menu.items.filter((i) => i.video);
  assert.deepEqual(withVid.map((i) => i.id), [club.id]);
  assert.equal(withVid[0].video.kind, "youtube");
  // the kitchen board matches ticket lines by item name
  const board = (await h.call("admin", "GET", "/api/kitchen/board")).body;
  const lines = board.tickets.flatMap((t) => t.items);
  const named = lines.filter((i) => i.name.toLowerCase() === club.name.toLowerCase());
  for (const i of named) assert.equal(i.video.youtube_id, "dCGS067s0zo");
  assert.ok(lines.filter((i) => i.name.toLowerCase() !== club.name.toLowerCase()).every((i) => !i.video));
  // blank removes it
  assert.equal((await h.call("admin", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "" })).body.video, null);
  assert.ok((await h.call("sam", "GET", "/api/pos/menu")).body.items.every((i) => !i.video));
  // bad link, unknown item, and non-owners
  assert.equal((await h.call("admin", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "ftp://x.y/z" })).status, 400);
  assert.equal((await h.call("admin", "PUT", "/api/menu-videos/NOPE", { video_url: "https://youtu.be/dCGS067s0zo" })).status, 404);
  assert.equal((await h.call("sam", "PUT", `/api/menu-videos/${encodeURIComponent(club.id)}`, { video_url: "https://youtu.be/dCGS067s0zo" })).status, 403);
  assert.equal((await h.call("sam", "GET", "/api/menu-videos")).status, 403);
});

test("brewing step videos: owner sets one; recipe and every batch checklist (Brew iPad too) show it; brewers can't set them", async () => {
  const h = await setup();
  const recs = (await h.call("admin", "GET", "/api/recipes?book=brewing")).body;
  const rec = (recs.recipes || recs).find((r) => r.book === "brewing" || r.kind === "beer");
  const r = (await h.call("admin", "GET", `/api/recipes/${rec.id}`)).body;
  assert.ok(r.data.steps.every((s) => !("video" in s)));
  const step = r.data.steps[2];
  const put = await h.call("admin", "PUT", `/api/recipes/${rec.id}/step-videos/${step.id}`, { video_url: "https://youtu.be/dCGS067s0zo?t=5" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const r2 = (await h.call("bob", "GET", `/api/recipes/${rec.id}`)).body;
  assert.equal(r2.data.steps[2].video.youtube_id, "dCGS067s0zo");
  assert.equal(r2.data.steps.filter((s) => s.video).length, 1);
  const b = await h.call("bob", "POST", "/api/batches", { recipe_id: rec.id, brew_date: new Date().toISOString().slice(0, 10), vessel: "FV1", brewers: "Bob" });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  const bv = (await h.call("bob", "GET", `/api/batches/${b.body.id}`)).body;
  assert.equal(bv.steps.find((s) => s.id === step.id).video.start, 5);
  // a tick returns the batch with its videos still there
  const tick = await h.call("bob", "POST", `/api/batches/${b.body.id}/steps/${bv.steps[0].id}`, { done: true });
  assert.equal(tick.status, 200, JSON.stringify(tick.body));
  assert.ok(tick.body.steps.find((s) => s.id === step.id).video);
  assert.equal((await h.call("bob", "PUT", `/api/recipes/${rec.id}/step-videos/${step.id}`, { video_url: "https://youtu.be/dCGS067s0zo" })).status, 403);
  assert.equal((await h.call("admin", "PUT", `/api/recipes/${rec.id}/step-videos/zzz-not-a-step`, { video_url: "https://youtu.be/dCGS067s0zo" })).status, 404);
  assert.equal((await h.call("admin", "PUT", `/api/recipes/${rec.id}/step-videos/${step.id}`, { video_url: "" })).body.video, null);
  assert.ok(!(await h.call("bob", "GET", `/api/batches/${b.body.id}`)).body.steps.some((s) => s.video));
});
