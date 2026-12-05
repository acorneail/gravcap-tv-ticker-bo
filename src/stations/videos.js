// How-to videos on prep recipe steps.
//   - Every seeded step starts with a verified YouTube video (data/prepSeed.js DEFAULT_VIDEOS).
//   - Only the owner, in the back office (Prep recipes editor, /api/prep/*, role admin), can replace or remove one:
//     with another YouTube link (checked against YouTube's oEmbed) or an uploaded MP4/MOV clip.
//   - The Prep Station only plays them (/api/pstation/videos/:id). It has no route that changes a recipe.
import { HttpError } from "../lib/http.js";
import { cleanStr } from "./core.js";
import { DEFAULT_VIDEOS } from "../data/prepSeed.js";

export const MIMES = { "video/mp4": "mp4", "video/quicktime": "mov" };
export const LIMITS = { r2: 150 * 1024 * 1024, d1: 40 * 1024 * 1024, d1_total: 400 * 1024 * 1024, max_seconds: 180 };
const CHUNK = { r2: 5 * 1024 * 1024, d1: 1024 * 1024 };
const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const DEFAULT_IDS = new Set(Object.values(DEFAULT_VIDEOS).map((v) => v.id));

/** Pull the 11-character id and start time out of any YouTube link form (watch, youtu.be, shorts, embed, nocookie). */
export function parseYouTube(input) {
  const raw = String(input || "").trim();
  if (YT_ID.test(raw)) return { id: raw, start: null };
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  let id = null;
  if (host === "youtu.be") id = u.pathname.split("/")[1];
  else if (["youtube.com", "youtube-nocookie.com"].includes(host)) {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else { const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/); if (m) id = m[1]; }
  }
  if (!id || !YT_ID.test(id)) return null;
  const t = u.searchParams.get("t") || u.searchParams.get("start");
  return { id, start: t ? toSeconds(t) : null };
}
function toSeconds(t) {
  if (/^\d+$/.test(t)) return +t;
  const m = String(t).match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m && (m[1] || m[2] || m[3]) ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
}

/** Ask YouTube whether the video exists and may be embedded. */
export async function verifyYouTube(id, fetcher = fetch) {
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent("https://www.youtube.com/watch?v=" + id)}`;
  let r;
  try { r = await fetcher(url, { headers: { accept: "application/json" } }); } catch { throw new HttpError(502, "Couldn't reach YouTube to check that link. Try again."); }
  if (r.status === 401 || r.status === 403) throw new HttpError(400, "That video's owner doesn't allow it to play inside other apps. Pick another one.");
  if (!r.ok) throw new HttpError(400, "YouTube doesn't have that video (it may be private or removed).");
  const d = await r.json().catch(() => ({}));
  return { title: cleanStr(d.title, 160) || "YouTube video", channel: cleanStr(d.author_name, 80) };
}

export async function youtubeVideo(input, { start, end } = {}, fetcher = fetch) {
  const p = parseYouTube(input);
  if (!p) throw new HttpError(400, "Paste a YouTube link (youtube.com/watch?v=…, youtu.be/…, or a Shorts link).");
  const meta = await verifyYouTube(p.id, fetcher);
  const s = secs(start ?? p.start), e = secs(end);
  if (s !== null && e !== null && e <= s) throw new HttpError(400, "The stop time has to be after the start time.");
  return { kind: "youtube", youtube_id: p.id, url: `https://www.youtube.com/watch?v=${p.id}`, title: meta.title, channel: meta.channel, start: s, end: e, is_default: false };
}
const secs = (v) => (v === null || v === undefined || v === "" ? null : Math.max(0, Math.min(36000, Math.round(+v) || 0)));

/**
 * Clean a step's video as sent by the owner's editor. YouTube ids not already on this recipe (or a default) are
 * re-checked with YouTube; uploads must exist and be finished. Returns null for "no video".
 */
export async function normalizeStepVideo(db, v, knownIds, fetcher = fetch) {
  if (!v || typeof v !== "object") return null;
  if (v.kind === "youtube") {
    const id = String(v.youtube_id || "");
    if (!YT_ID.test(id)) throw new HttpError(400, "One of the step videos isn't a valid YouTube video.");
    let meta = { title: cleanStr(v.title, 160) || "YouTube video", channel: cleanStr(v.channel, 80) };
    if (!knownIds.has(id) && !DEFAULT_IDS.has(id)) meta = await verifyYouTube(id, fetcher);
    const s = secs(v.start), e = secs(v.end);
    const def = Object.values(DEFAULT_VIDEOS).find((d) => d.id === id);
    return { kind: "youtube", youtube_id: id, url: `https://www.youtube.com/watch?v=${id}`, title: meta.title, channel: meta.channel,
      start: s, end: e !== null && (s === null || e > s) ? e : null, is_default: !!(v.is_default && def) };
  }
  if (v.kind === "upload") {
    const row = await db.prepare("SELECT id, title, mime, size, duration_s FROM prep_videos WHERE id = ? AND status = 'ready'").bind(+v.video_id || 0).first();
    if (!row) throw new HttpError(400, "One of the uploaded clips didn't finish uploading. Upload it again.");
    return { kind: "upload", video_id: row.id, title: cleanStr(v.title, 160) || row.title, mime: row.mime, size: row.size, duration_s: row.duration_s };
  }
  return null;
}

export function videoIdsIn(steps) {
  const yt = new Set(), up = new Set();
  for (const s of steps || []) {
    if (s && s.video && s.video.kind === "youtube") yt.add(s.video.youtube_id);
    if (s && s.video && s.video.kind === "upload") up.add(+s.video.video_id);
  }
  return { yt, up };
}

// ---------------- uploads (owner only) ----------------
export async function startUpload(env, admin, body) {
  const db = env.DB;
  const mime = String(body.mime || "").toLowerCase();
  if (!MIMES[mime]) throw new HttpError(400, "Upload an MP4 or MOV video (what an iPhone or Android phone records).");
  const size = Math.round(+body.size || 0);
  const storage = env.PREP_VIDEOS ? "r2" : "d1";
  const limit = LIMITS[storage];
  if (size <= 0) throw new HttpError(400, "That file is empty.");
  if (size > limit) throw new HttpError(413, `Keep clips under ${Math.round(limit / 1048576)} MB. Trim it to 20 to 60 seconds, or record at 1080p instead of 4K.`);
  const dur = body.duration_s === undefined || body.duration_s === null ? null : +body.duration_s;
  if (dur !== null && dur > LIMITS.max_seconds) throw new HttpError(400, `Keep clips under ${LIMITS.max_seconds / 60} minutes. A 20 to 60 second clip is plenty for one step.`);
  if (storage === "d1") {
    const used = (await db.prepare("SELECT COALESCE(SUM(size), 0) AS s FROM prep_videos").first()).s;
    if (used + size > LIMITS.d1_total) throw new HttpError(413, "Video storage is full. Remove clips you no longer use, or turn on R2 video storage (see SETUP.md).");
  }
  await sweepStale(env);
  const chunk = CHUNK[storage];
  const chunks = Math.ceil(size / chunk);
  const title = cleanStr(body.title, 160) || cleanStr(body.name, 160) || "Kitchen clip";
  const r = await db.prepare(
    "INSERT INTO prep_videos (title, mime, size, duration_s, chunk_size, chunks, storage, uploaded_by_id, uploaded_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(title, mime, size, dur, chunk, chunks, storage, admin.id || null, admin.name || null).run();
  const id = r.meta.last_row_id;
  if (storage === "r2") {
    const key = `prep-videos/${id}-${crypto.randomUUID()}.${MIMES[mime]}`;
    const mp = await env.PREP_VIDEOS.createMultipartUpload(key, { httpMetadata: { contentType: mime } });
    await db.prepare("UPDATE prep_videos SET r2_key = ?, r2_upload_id = ? WHERE id = ?").bind(key, mp.uploadId, id).run();
  }
  return { id, chunk_size: chunk, chunks, storage };
}

async function uploading(db, id) {
  const v = await db.prepare("SELECT * FROM prep_videos WHERE id = ?").bind(+id).first();
  if (!v) throw new HttpError(404, "That upload isn't here. Start it again.");
  if (v.status !== "uploading") throw new HttpError(409, "That clip is already uploaded.");
  return v;
}

export async function putChunk(env, id, idx, request) {
  const v = await uploading(env.DB, id);
  const i = +idx;
  if (!Number.isInteger(i) || i < 0 || i >= v.chunks) throw new HttpError(400, "That piece of the file doesn't belong to this upload.");
  const expect = i === v.chunks - 1 ? v.size - v.chunk_size * (v.chunks - 1) : v.chunk_size;
  const len = Number(request.headers.get("content-length") || 0);
  if (len && len !== expect) throw new HttpError(400, "That piece of the file is the wrong size. Start the upload again.");
  const buf = await request.arrayBuffer();
  if (buf.byteLength !== expect) throw new HttpError(400, "That piece of the file is the wrong size. Start the upload again.");
  if (i === 0) sniff(new Uint8Array(buf, 0, Math.min(16, buf.byteLength)));
  if (v.storage === "r2") {
    const part = await env.PREP_VIDEOS.resumeMultipartUpload(v.r2_key, v.r2_upload_id).uploadPart(i + 1, buf);
    await env.DB.prepare("INSERT OR REPLACE INTO prep_video_chunks (video_id, idx, etag, size) VALUES (?, ?, ?, ?)").bind(v.id, i, part.etag, buf.byteLength).run();
  } else {
    await env.DB.prepare("INSERT OR REPLACE INTO prep_video_chunks (video_id, idx, data, size) VALUES (?, ?, ?, ?)").bind(v.id, i, buf, buf.byteLength).run();
  }
  return { ok: true, idx: i };
}

/** MP4 and MOV both carry an ISO base media 'ftyp' (or an old QuickTime 'moov'/'mdat'/'wide') box near the start. */
function sniff(b) {
  const tag = String.fromCharCode(...b.slice(4, 8));
  if (!["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(tag)) throw new HttpError(400, "That file isn't an MP4 or MOV video.");
}

export async function finishUpload(env, id) {
  const v = await uploading(env.DB, id);
  const got = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS s FROM prep_video_chunks WHERE video_id = ?").bind(v.id).first();
  if (got.n !== v.chunks || got.s !== v.size) throw new HttpError(400, `The upload is missing pieces (${got.n} of ${v.chunks}). Try again.`);
  if (v.storage === "r2") {
    const parts = (await env.DB.prepare("SELECT idx, etag FROM prep_video_chunks WHERE video_id = ? ORDER BY idx").bind(v.id).all()).results
      .map((p) => ({ partNumber: p.idx + 1, etag: p.etag }));
    await env.PREP_VIDEOS.resumeMultipartUpload(v.r2_key, v.r2_upload_id).complete(parts);
    await env.DB.prepare("DELETE FROM prep_video_chunks WHERE video_id = ?").bind(v.id).run();
  }
  await env.DB.prepare("UPDATE prep_videos SET status = 'ready', ready_at = datetime('now'), r2_upload_id = NULL WHERE id = ?").bind(v.id).run();
  return { kind: "upload", video_id: v.id, title: v.title, mime: v.mime, size: v.size, duration_s: v.duration_s };
}

/** Uploads abandoned for a day, and finished clips no recipe or open batch uses any more, are deleted. */
export async function sweepStale(env) {
  const db = env.DB;
  const used = new Set();
  for (const r of (await db.prepare("SELECT steps FROM prep_items").all()).results) for (const id of videoIdsIn(safe(r.steps)).up) used.add(id);
  for (const r of (await db.prepare("SELECT recipe_snapshot FROM prep_batches WHERE status = 'running'").all()).results) for (const id of videoIdsIn((safe(r.recipe_snapshot) || {}).steps).up) used.add(id);
  const rows = (await db.prepare(
    "SELECT id, storage, r2_key, r2_upload_id, status FROM prep_videos WHERE (status = 'uploading' AND created_at < datetime('now', '-1 day')) OR (status = 'ready' AND ready_at < datetime('now', '-1 day'))"
  ).all()).results.filter((r) => r.status === "uploading" || !used.has(r.id));
  for (const r of rows) {
    if (r.storage === "r2" && env.PREP_VIDEOS) {
      if (r.status === "uploading" && r.r2_upload_id) await env.PREP_VIDEOS.resumeMultipartUpload(r.r2_key, r.r2_upload_id).abort().catch(() => {});
      else if (r.r2_key) await env.PREP_VIDEOS.delete(r.r2_key).catch(() => {});
    }
    await db.prepare("DELETE FROM prep_video_chunks WHERE video_id = ?").bind(r.id).run();
    await db.prepare("DELETE FROM prep_videos WHERE id = ?").bind(r.id).run();
  }
  return rows.length;
}
const safe = (s) => { try { return JSON.parse(s); } catch { return null; } };

// ---------------- playback (owner and Prep Station) ----------------
/** Streams a clip with HTTP Range support (iPad Safari won't play a video without it). */
export async function streamVideo(env, id, request) {
  const v = await env.DB.prepare("SELECT * FROM prep_videos WHERE id = ? AND status = 'ready'").bind(+id).first();
  if (!v) return new Response("Not found", { status: 404 });
  const range = parseRange(request.headers.get("range"), v.size);
  if (range === "bad") return new Response(null, { status: 416, headers: { "content-range": `bytes */${v.size}` } });
  const [start, end] = range || [0, v.size - 1];
  const headers = { "content-type": v.mime, "accept-ranges": "bytes", "content-length": String(end - start + 1), "cache-control": "private, max-age=3600" };
  if (range) headers["content-range"] = `bytes ${start}-${end}/${v.size}`;
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  if (v.storage === "r2") {
    if (!env.PREP_VIDEOS) return new Response("Video storage isn't connected.", { status: 503 });
    const obj = await env.PREP_VIDEOS.get(v.r2_key, { range: { offset: start, length: end - start + 1 } });
    if (!obj) return new Response("Not found", { status: 404 });
    return new Response(obj.body, { status, headers });
  }
  const first = Math.floor(start / v.chunk_size), last = Math.floor(end / v.chunk_size);
  const db = env.DB;
  const stream = new ReadableStream({
    async start(ctrl) {
      try {
        for (let i = first; i <= last; i++) {
          const c = await db.prepare("SELECT data FROM prep_video_chunks WHERE video_id = ? AND idx = ?").bind(v.id, i).first();
          if (!c) throw new Error("missing chunk");
          const d = c.data;
          const bytes = d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : Uint8Array.from(d);
          const base = i * v.chunk_size;
          const a = Math.max(start, base) - base, b = Math.min(end, base + bytes.byteLength - 1) - base;
          ctrl.enqueue(bytes.slice(a, b + 1));
        }
        ctrl.close();
      } catch (e) { ctrl.error(e); }
    }
  });
  return new Response(stream, { status, headers });
}

export function parseRange(h, size) {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h).trim());
  if (!m || (m[1] === "" && m[2] === "")) return "bad";
  let start, end;
  if (m[1] === "") { const n = +m[2]; if (!n) return "bad"; start = Math.max(0, size - n); end = size - 1; }
  else { start = +m[1]; end = m[2] === "" ? size - 1 : Math.min(+m[2], size - 1); }
  if (start >= size || start > end) return "bad";
  return [start, end];
}

/** Station view of a step video: what the player needs, nothing editable. */
export function playable(v) {
  if (!v) return null;
  if (v.kind === "youtube") return { kind: "youtube", youtube_id: v.youtube_id, title: v.title, channel: v.channel, start: v.start ?? null, end: v.end ?? null, is_default: !!v.is_default };
  if (v.kind === "upload") return { kind: "upload", video_id: v.video_id, title: v.title, mime: v.mime, duration_s: v.duration_s ?? null };
  return null;
}
