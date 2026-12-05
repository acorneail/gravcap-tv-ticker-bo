import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./d1-shim.js";
import worker from "../src/index.js";
import { createSession } from "../src/lib/auth.js";
import { PREP_SAMPLES, DEFAULT_VIDEOS } from "../src/data/prepSeed.js";
import { parseYouTube, parseRange } from "../src/stations/videos.js";

const ORIGIN = "https://app.test";
const realFetch = globalThis.fetch;
let ytCalls = [];
// Stand-in for YouTube's oEmbed: "BLOCKEDxxxx" refuses embedding, "GONExxxxxxx" doesn't exist.
globalThis.fetch = async (url) => {
  const u = String(url);
  if (!u.startsWith("https://www.youtube.com/oembed")) return realFetch(url);
  ytCalls.push(u);
  if (u.includes("BLOCKEDxxxx")) return new Response("Unauthorized", { status: 401 });
  if (u.includes("GONExxxxxxx")) return new Response("Not Found", { status: 404 });
  return Response.json({ title: "Knife skills with Chef", author_name: "Good Channel" });
};

async function setup(extraEnv = {}) {
  const db = makeDb();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, APP_BASE_URL: ORIGIN, ...extraEnv };
  const mk = async (email, name, role) => (await db.prepare("INSERT INTO users (email, name, role, password_hash, totp_enrolled_at) VALUES (?, ?, ?, 'x', datetime('now'))").bind(email, name, role).run()).meta.last_row_id;
  const ids = { admin: await mk("a@x.com", "Aaron", "admin"), cook: await mk("cook@x.com", "Cy Cook", "employee") };
  await db.prepare("INSERT INTO user_groups (user_id, group_name) VALUES (?, 'cook')").bind(ids.cook).run();
  const tok = {};
  for (const [k, id] of Object.entries(ids)) tok[k] = await createSession(db, id);
  const raw = async (who, method, path, body, headers = {}) => {
    const cookie = who && typeof who === "object" ? `gc_device=${who.token}` : who ? `gc_session=${tok[who]}` : "";
    return worker.fetch(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers }, body }), env);
  };
  const call = async (who, method, path, payload) => {
    const res = await raw(who, method, path, payload === undefined ? undefined : JSON.stringify(payload), { "content-type": "application/json" });
    let body = null; try { body = await res.json(); } catch { /* none */ }
    return { status: res.status, body, set: res.headers.get("set-cookie") || "" };
  };
  const device = async (kind) => {
    const made = await call("admin", "POST", "/api/devices", { kind, name: `${kind} iPad` });
    const paired = await call(null, "POST", "/api/device/pair", { code: made.body.pairing.code });
    return { token: /gc_device=([^;]+)/.exec(paired.set)[1] };
  };
  return { db, env, call, raw, device };
}

// A tiny but valid-looking MP4 header ('ftyp' box) followed by filler.
function fakeMp4(size) {
  const b = new Uint8Array(size);
  b.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  for (let i = 12; i < size; i++) b[i] = i % 251;
  return b;
}
async function upload(h, who, bytes, mime = "video/mp4") {
  const s = await h.call(who, "POST", "/api/prep/videos", { mime, size: bytes.length, title: "Our burger press", duration_s: 24 });
  if (s.status !== 201) return s;
  for (let i = 0; i < s.body.chunks; i++) {
    const part = bytes.slice(i * s.body.chunk_size, (i + 1) * s.body.chunk_size);
    const r = await h.raw(who, "PUT", `/api/prep/videos/${s.body.id}/chunks/${i}`, part, { "content-type": "application/octet-stream" });
    assert.equal(r.status, 200, await r.clone().text());
  }
  return h.call(who, "POST", `/api/prep/videos/${s.body.id}/finish`);
}

test("every seeded prep step starts with a default YouTube video", async () => {
  const total = PREP_SAMPLES.reduce((a, p) => a + p.steps.length, 0);
  const withVideo = PREP_SAMPLES.reduce((a, p) => a + p.steps.filter((s) => s.video && s.video.kind === "youtube" && s.video.is_default && /^[A-Za-z0-9_-]{11}$/.test(s.video.youtube_id)).length, 0);
  assert.equal(withVideo, total);
  const h = await setup();
  const r = await h.call("admin", "GET", "/api/prep/items");
  assert.equal(r.status, 200);
  const soup = r.body.items.find((i) => i.slug === "tomato-basil-soup");
  assert.equal(soup.steps[0].video.youtube_id, DEFAULT_VIDEOS.wash.id);
  assert.equal(soup.default_videos.length, soup.steps.length);
});

test("parses YouTube links in their usual forms", () => {
  assert.deepEqual(parseYouTube("https://www.youtube.com/watch?v=dCGS067s0zo&t=1m5s"), { id: "dCGS067s0zo", start: 65 });
  assert.deepEqual(parseYouTube("youtu.be/dCGS067s0zo?t=30"), { id: "dCGS067s0zo", start: 30 });
  assert.equal(parseYouTube("https://youtube.com/shorts/dCGS067s0zo").id, "dCGS067s0zo");
  assert.equal(parseYouTube("https://www.youtube-nocookie.com/embed/dCGS067s0zo").id, "dCGS067s0zo");
  assert.equal(parseYouTube("https://vimeo.com/123"), null);
  assert.equal(parseYouTube("https://evil.example/watch?v=dCGS067s0zo"), null);
});

test("owner replaces a step's video with another YouTube link (checked with YouTube), or removes it", async () => {
  const h = await setup();
  const items = (await h.call("admin", "GET", "/api/prep/items")).body.items;
  const soup = items.find((i) => i.slug === "tomato-basil-soup");
  ytCalls = [];
  const chk = await h.call("admin", "POST", "/api/prep/videos/youtube", { url: "https://youtu.be/AAAAAAAAAAA?t=12" });
  assert.equal(chk.status, 200);
  assert.equal(chk.body.title, "Knife skills with Chef");
  assert.equal(chk.body.start, 12);
  assert.equal(ytCalls.length, 1);
  for (const [url, msg] of [["https://youtu.be/BLOCKEDxxxx", /doesn't allow it to play/], ["https://youtu.be/GONExxxxxxx", /doesn't have that video/], ["not a link", /Paste a YouTube link/]]) {
    const bad = await h.call("admin", "POST", "/api/prep/videos/youtube", { url });
    assert.equal(bad.status, 400); assert.match(bad.body.error, msg);
  }
  const steps = soup.steps.map((s) => ({ ...s }));
  steps[1].video = chk.body;
  steps[2].video = null;   // Remove
  const saved = await h.call("admin", "PUT", `/api/prep/items/${soup.id}`, { ...soup, steps });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.steps[1].video.youtube_id, "AAAAAAAAAAA");
  assert.equal(saved.body.steps[1].video.is_default, false);
  assert.equal(saved.body.steps[2].video, null);
  assert.equal(saved.body.steps[0].video.is_default, true);   // untouched default stays
  // An editor can't sneak in an unchecked id: new ids are re-checked with YouTube on save.
  steps[3].video = { kind: "youtube", youtube_id: "BLOCKEDxxxx", title: "Fine, trust me" };
  const sneak = await h.call("admin", "PUT", `/api/prep/items/${soup.id}`, { ...soup, steps });
  assert.equal(sneak.status, 400);
});

test("only the owner in the back office can change videos; the Prep Station can only play them", async () => {
  const h = await setup();
  const items = (await h.call("admin", "GET", "/api/prep/items")).body.items;
  const soup = items.find((i) => i.slug === "tomato-basil-soup");
  const steps = soup.steps.map((s, i) => (i === 0 ? { ...s, video: null } : s));
  // Staff (even cooks) and station iPads are refused at every edit route.
  const prepIpad = await h.device("prep");
  const mgrIpad = await h.device("manager");
  for (const who of ["cook", prepIpad, mgrIpad, null]) {
    assert.ok([401, 403].includes((await h.call(who, "PUT", `/api/prep/items/${soup.id}`, { ...soup, steps })).status));
    assert.ok([401, 403].includes((await h.call(who, "POST", "/api/prep/videos/youtube", { url: "https://youtu.be/AAAAAAAAAAA" })).status));
    assert.ok([401, 403].includes((await h.call(who, "POST", "/api/prep/videos", { mime: "video/mp4", size: 100 })).status));
  }
  // The Prep Station API has no recipe-editing route at all.
  for (const [m, p] of [["PUT", `/api/pstation/items/${soup.id}`], ["POST", "/api/pstation/items"], ["POST", "/api/pstation/videos"], ["POST", "/api/pstation/videos/youtube"]]) {
    assert.equal((await h.call(prepIpad, m, p, {})).status, 404, `${m} ${p}`);
  }
  // ...but it gets the videos to play.
  const st = await h.call(prepIpad, "GET", "/api/pstation/items");
  assert.equal(st.status, 200);
  const sSoup = st.body.items.find((i) => i.slug === "tomato-basil-soup");
  assert.deepEqual(Object.keys(sSoup.steps[0].video).sort(), ["channel", "end", "is_default", "kind", "start", "title", "youtube_id"]);
});

test("owner uploads a phone clip, puts it on a step; it streams with Range to the Prep Station only", async () => {
  const h = await setup();
  const bytes = fakeMp4(2.5 * 1024 * 1024 + 123);   // 3 chunks in D1
  const fin = await upload(h, "admin", bytes);
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  assert.equal(fin.body.kind, "upload");
  const items = (await h.call("admin", "GET", "/api/prep/items")).body.items;
  const burger = items.find((i) => i.slug === "burger-patties");
  const steps = burger.steps.map((s, i) => (i === 3 ? { ...s, video: fin.body } : s));
  const saved = await h.call("admin", "PUT", `/api/prep/items/${burger.id}`, { ...burger, steps });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.steps[3].video.video_id, fin.body.video_id);

  const prepIpad = await h.device("prep");
  const id = fin.body.video_id;
  const whole = await h.raw(prepIpad, "GET", `/api/pstation/videos/${id}`);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), bytes);
  // A range across a chunk boundary (what iPad Safari asks for).
  const a = 1024 * 1024 - 10, b = 1024 * 1024 + 9;
  const part = await h.raw(prepIpad, "GET", `/api/pstation/videos/${id}`, undefined, { range: `bytes=${a}-${b}` });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes ${a}-${b}/${bytes.length}`);
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()), bytes.slice(a, b + 1));
  assert.equal((await h.raw(prepIpad, "GET", `/api/pstation/videos/${id}`, undefined, { range: "bytes=0-1" })).status, 206);
  // A phone, a signed-out browser or a staff login can't pull it.
  assert.equal((await h.raw(null, "GET", `/api/pstation/videos/${id}`)).status, 403);
  assert.equal((await h.raw("cook", "GET", `/api/pstation/videos/${id}`)).status, 403);
  assert.equal((await h.raw("cook", "GET", `/api/prep/videos/${id}`)).status, 403);
  assert.equal((await h.raw("admin", "GET", `/api/prep/videos/${id}`, undefined, { range: "bytes=5-9" })).status, 206);   // owner preview

  // The station's batch shows the clip too.
  const people = (await h.call(prepIpad, "GET", "/api/pstation/me")).body.people;
  const batch = await h.call(prepIpad, "POST", "/api/pstation/batches", { item_id: burger.id, person_id: people[0].id, initials: people[0].initials });
  assert.equal(batch.status, 201, JSON.stringify(batch.body));
  assert.equal(batch.body.recipe.steps[3].video.kind, "upload");
  assert.equal(batch.body.recipe.steps[3].video.video_id, id);
});

test("uploads: MP4/MOV only, size-limited, and the bytes must look like a video", async () => {
  const h = await setup();
  assert.equal((await h.call("admin", "POST", "/api/prep/videos", { mime: "video/webm", size: 1000 })).status, 400);
  assert.equal((await h.call("admin", "POST", "/api/prep/videos", { mime: "video/mp4", size: 41 * 1024 * 1024 })).status, 413);
  assert.equal((await h.call("admin", "POST", "/api/prep/videos", { mime: "video/mp4", size: 1000, duration_s: 600 })).status, 400);
  const s = await h.call("admin", "POST", "/api/prep/videos", { mime: "video/mp4", size: 64 });
  const notVideo = new TextEncoder().encode("<html><script>alert(1)</script></html>".padEnd(64, " "));
  const r = await h.raw("admin", "PUT", `/api/prep/videos/${s.body.id}/chunks/0`, notVideo, { "content-type": "application/octet-stream" });
  assert.equal(r.status, 400);
  // Not finished: can't be put on a step.
  const items = (await h.call("admin", "GET", "/api/prep/items")).body.items;
  const it = items[0];
  const steps = it.steps.map((x, i) => (i === 0 ? { ...x, video: { kind: "upload", video_id: s.body.id } } : x));
  assert.equal((await h.call("admin", "PUT", `/api/prep/items/${it.id}`, { ...it, steps })).status, 400);
});

test("a clip no recipe uses any more is cleaned up after a day", async () => {
  const h = await setup();
  const fin = await upload(h, "admin", fakeMp4(5000));
  const items = (await h.call("admin", "GET", "/api/prep/items")).body.items;
  const it = items[0];
  await h.call("admin", "PUT", `/api/prep/items/${it.id}`, { ...it, steps: it.steps.map((x, i) => (i === 0 ? { ...x, video: fin.body } : x)) });
  await h.call("admin", "PUT", `/api/prep/items/${it.id}`, { ...it, steps: it.steps.map((x, i) => (i === 0 ? { ...x, video: null } : x)) });
  assert.ok(await h.db.prepare("SELECT 1 FROM prep_videos WHERE id = ?").bind(fin.body.video_id).first());   // kept for a day (undo)
  await h.db.prepare("UPDATE prep_videos SET ready_at = datetime('now', '-2 days')").run();
  await h.call("admin", "PUT", `/api/prep/items/${it.id}`, { ...it, steps: it.steps });
  assert.equal(await h.db.prepare("SELECT 1 FROM prep_videos WHERE id = ?").bind(fin.body.video_id).first(), null);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM prep_video_chunks").first()).n, 0);
});

test("Range header parsing", () => {
  assert.deepEqual(parseRange("bytes=0-1", 10), [0, 1]);
  assert.deepEqual(parseRange("bytes=5-", 10), [5, 9]);
  assert.deepEqual(parseRange("bytes=-3", 10), [7, 9]);
  assert.deepEqual(parseRange("bytes=8-100", 10), [8, 9]);
  assert.equal(parseRange("bytes=10-", 10), "bad");
  assert.equal(parseRange("items=1-2", 10), "bad");
  assert.equal(parseRange(null, 10), null);
});
