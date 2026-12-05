// Trivia TVs: the bottom ticker (upcoming events + today's food and drink specials) and the GravCap Quickfire breaks
// (owner video commercials alternating with a "Join the GravCap Rewards Club" ad), plus the public Rewards Club sign-up page.
//
// The trivia app (gravcap-trivia) reads GET /api/public/tv-feed (no login, cached a minute on both sides). It only holds
// what the TVs show anyway: event names and times, specials, break settings, video links and the rewards benefits.
// Owners edit everything on the "TV ticker & breaks" page (/tv-ticker.html). All of it lives in the settings table, so no
// migration is needed. Uploaded videos go to R2 when the TV_MEDIA bucket binding exists; otherwise owners paste a link.
//
// Events on the ticker follow the public tickets page: with ticket sales off (EVENT_TICKETS = "0") only free events show,
// and paid events stay hidden unless the owner ticks "Show on TV" for that event or series. Drafts, skipped nights,
// canceled events and sample events (outside sample mode) never show.
import { HttpError, json, readJson } from "./lib/http.js";
import { clientIp, writeAudit } from "./lib/auth.js";
import { dateInTz, utcToLocal, weekday, addDays, DEFAULT_TZ } from "./lib/time.js";
import { eventsMode } from "./events-core.js";
import { ensureAllHorizons } from "./events-series.js";
import { posCall } from "./pos.js";
import { phoneParts, upsert, refreshLoyalty, loyaltyProgram, squareErr, ensureSampleGuests } from "./pos-guests.js";

// ---------------- settings ----------------
const KEYS = { specials: "tv_specials", breaks: "tv_breaks", rewards: "tv_rewards", show: "tv_show_on_tv" };
async function getJson(db, key, fallback) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  if (!r) return fallback;
  try { return JSON.parse(r.value) ?? fallback; } catch { return fallback; }
}
async function putJson(db, key, value) {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, JSON.stringify(value)).run();
}
const line = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
const cleanId = (v) => (/^[a-z0-9]{4,24}$/i.test(String(v || "")) ? String(v) : null);
const clampInt = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
const tzOf = (env) => env.BUSINESS_TZ || DEFAULT_TZ;
const baseUrl = (env) => String(env.APP_BASE_URL || "").replace(/\/$/, "");

// ---------------- specials ----------------
export const MAX_SPECIALS = 30;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const SPECIAL_KINDS = ["drink", "food", "special"];

/** One owner-entered special: name, optional price, optional days (0 = Sunday) and time window, on/off. */
export function cleanSpecial(s, i = 0) {
  const title = line(s?.title, 60);
  if (!title) throw new HttpError(400, `Special ${i + 1}: give it a name.`);
  const start = line(s.start, 5), end = line(s.end, 5);
  if ((start && !HHMM.test(start)) || (end && !HHMM.test(end))) throw new HttpError(400, `“${title}”: times look like 16:00.`);
  if (!!start !== !!end) throw new HttpError(400, `“${title}”: give both a start and an end time, or leave both empty.`);
  if (start && start === end) throw new HttpError(400, `“${title}”: the end time has to be different from the start time.`);
  const days = [...new Set((Array.isArray(s.days) ? s.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
  return { id: cleanId(s.id) || rid(), title, price: line(s.price, 24), kind: SPECIAL_KINDS.includes(s.kind) ? s.kind : "special", days: days.length === 7 ? [] : days, start, end, active: s.active !== false && s.active !== 0 };
}
export function cleanSpecials(list) {
  if (!Array.isArray(list)) throw new HttpError(400, "Send a list of specials.");
  if (list.length > MAX_SPECIALS) throw new HttpError(400, `Up to ${MAX_SPECIALS} specials.`);
  return list.map(cleanSpecial);
}

/** Is this special on the ticker right now? Today is one of its days and its time window (if any) hasn't ended yet.
 *  A window that crosses midnight (21:00 to 01:00) belongs to the day it started. */
export function specialShowing(sp, { date, hhmm }) {
  if (!sp.active) return false;
  const dayOk = (d) => !sp.days.length || sp.days.includes(weekday(d));
  if (!sp.start) return dayOk(date);
  if (sp.end < sp.start) return hhmm < sp.end ? dayOk(addDays(date, -1)) : dayOk(date);
  return dayOk(date) && hhmm < sp.end;
}
export function clock(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h >= 12 ? "PM" : "AM"}`;
}
function specialWhen(sp, hhmm) {
  if (!sp.start) return "Today";
  const inWindow = sp.end < sp.start ? hhmm >= sp.start || hhmm < sp.end : hhmm >= sp.start && hhmm < sp.end;
  return inWindow ? `Now until ${clock(sp.end)}` : `${clock(sp.start)} to ${clock(sp.end)}`;
}

// ---------------- breaks (GravCap Quickfire) ----------------
export const BREAK_DEFAULTS = { enabled: false, every_mode: "questions", every: 10, secs: 30, videos: [] };
export const MAX_VIDEOS = 12;
export const MEDIA_PREFIX = "/api/public/tv-media/";

/** A video link the TVs can play in a <video> tag: https, and not a YouTube/Vimeo page (those can't autoplay on a TV page). */
export function cleanVideoLink(raw, env) {
  let s = String(raw ?? "").trim();
  if (!s) throw new HttpError(400, "Paste the video's link or upload a video file.");
  if (s.length > 500) throw new HttpError(400, "That link is too long.");
  if (s.startsWith(MEDIA_PREFIX)) s = baseUrl(env) + s;
  let u; try { u = new URL(s); } catch { throw new HttpError(400, "Paste a full https:// link to a video file (for example an .mp4)."); }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) throw new HttpError(400, "Use an https:// link to a video file (for example an .mp4).");
  if (/(^|\.)(youtube\.com|youtu\.be|vimeo\.com|facebook\.com|instagram\.com|tiktok\.com)$/i.test(u.hostname)) throw new HttpError(400, "YouTube, Vimeo and social media pages can't play on the TVs. Upload the video file, or paste a direct link to an .mp4 file.");
  return u.toString();
}
export function cleanBreaks(b, env = {}) {
  const mode = b?.every_mode === "minutes" ? "minutes" : "questions";
  const videos = (Array.isArray(b?.videos) ? b.videos : []).slice(0, MAX_VIDEOS + 1);
  if (videos.length > MAX_VIDEOS) throw new HttpError(400, `Up to ${MAX_VIDEOS} videos.`);
  return {
    enabled: !!b?.enabled,
    every_mode: mode,
    every: mode === "minutes" ? clampInt(b?.every, 3, 60, 15) : clampInt(b?.every, 3, 50, 10),
    secs: clampInt(b?.secs, 10, 120, 30),
    videos: videos.map((v, i) => {
      const url = cleanVideoLink(v?.url, env);
      const key = typeof v?.key === "string" && /^tvmedia\/[a-z0-9]{12}\.(mp4|webm|mov|m4v)$/.test(v.key) && url.endsWith(MEDIA_PREFIX + v.key) ? v.key : null;
      const secs = Number(v?.secs) ? clampInt(v.secs, 5, 180, 30) : 0; // 0 = use the break length
      return { id: cleanId(v?.id) || rid(), title: line(v?.title, 60) || `Video ${i + 1}`, url, key, secs, sound: !!v?.sound, active: v?.active !== false && v?.active !== 0 };
    })
  };
}

// ---------------- rewards ad ----------------
// No amounts here: the owner types the real ones, and live Square Loyalty reward tiers are added automatically.
export const DEFAULT_BENEFITS = ["Earn points on every visit that add up to discounts on your tab", "A birthday coupon to celebrate with us", "Free to join with just your phone number"];
export function cleanRewards(r) {
  const join = String(r?.join_url ?? "").trim();
  let join_url = "";
  if (join) { try { const u = new URL(join); if (u.protocol !== "https:" || u.username || u.password) throw 0; join_url = u.toString(); } catch { throw new HttpError(400, "The join link has to be a full https:// link, or leave it empty to use the GravCap Rewards page."); } }
  const benefits = (Array.isArray(r?.benefits) ? r.benefits : []).map((x) => line(x, 90)).filter(Boolean);
  if (benefits.length > 6) throw new HttpError(400, "Up to 6 benefit lines.");
  return { headline: line(r?.headline, 60), join_url, benefits };
}
const REWARDS_DEFAULTS = { headline: "", join_url: "", benefits: DEFAULT_BENEFITS };

/** Live Square Loyalty reward tiers ("$5 off at 100 Points"), only when Square is really connected. Sample tiers are never shown. */
async function liveTiers(env) {
  try {
    const { call, live } = await posCall(env);
    if (!live) return { live: false, tiers: [] };
    const p = await loyaltyProgram(env, call);
    if (!p.id) return { live: true, tiers: [] };
    return { live: true, tiers: p.tiers.slice().sort((a, b) => a.points - b.points).slice(0, 3).map((t) => `${t.name} at ${t.points} ${String(p.points || "points").toLowerCase()}`) };
  } catch (e) { console.error("tv feed: loyalty tiers", e && e.message); return { live: false, tiers: [] }; }
}
export async function rewardsView(env) {
  const r = { ...REWARDS_DEFAULTS, ...(await getJson(env.DB, KEYS.rewards, {})) };
  const { tiers } = await liveTiers(env);
  return { headline: r.headline || "Join the GravCap Rewards Club", join_url: r.join_url || `${baseUrl(env)}/rewards`, benefits: [...tiers, ...r.benefits].slice(0, 6) };
}

// ---------------- events on the ticker ----------------
export const TICKER_EVENT_DAYS = 30, TICKER_EVENT_MAX = 8;
function eventWhen(local, today) {
  const [d, t] = String(local).split("T");
  const time = t ? clock(t.slice(0, 5)) : "";
  if (d === today) return `Tonight ${time}`.trim();
  if (d === addDays(today, 1)) return `Tomorrow ${time}`.trim();
  const [y, m, dd] = d.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, dd, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  return `${day} · ${time}`;
}
export async function tickerEvents(env, show, now = new Date()) {
  const mode = eventsMode(env);
  await ensureAllHorizons(env).catch((e) => console.error("tv feed: horizons", e && e.message));
  const rows = (await env.DB.prepare(
    `SELECT id, title, starts_local, starts_at, ends_at, is_free, series_id FROM events
     WHERE status = 'published' AND series_edit != 'skipped' AND COALESCE(ends_at, starts_at) > ? AND starts_at < ? ${mode === "sample" ? "" : "AND is_sample = 0"}
     ORDER BY starts_at LIMIT 100`
  ).bind(now.toISOString(), new Date(now.getTime() + TICKER_EVENT_DAYS * 86400000).toISOString()).all()).results;
  const evs = new Set((show.events || []).map(Number)), ser = new Set((show.series || []).map(Number));
  const today = dateInTz(now, tzOf(env));
  return rows
    .filter((e) => mode !== "off" || e.is_free || evs.has(e.id) || (e.series_id && ser.has(e.series_id)))
    .slice(0, TICKER_EVENT_MAX)
    .map((e) => ({ kind: "event", title: e.title, when: eventWhen(e.starts_local, today), tag: e.is_free ? "Free" : "" }));
}

/** Paid events the public page hides while ticket sales are off: the owner can still put them on the TVs. */
async function hiddenEvents(env, now = new Date()) {
  if (eventsMode(env) !== "off") return [];
  await ensureAllHorizons(env).catch(() => {});
  const rows = (await env.DB.prepare(
    `SELECT e.id, e.title, e.starts_local, e.series_id, s.title AS series_title FROM events e LEFT JOIN event_series s ON s.id = e.series_id
     WHERE e.status = 'published' AND e.series_edit != 'skipped' AND e.is_free = 0 AND e.is_sample = 0 AND COALESCE(e.ends_at, e.starts_at) > ? AND e.starts_at < ?
     ORDER BY e.starts_at LIMIT 60`
  ).bind(now.toISOString(), new Date(now.getTime() + 60 * 86400000).toISOString()).all()).results;
  return rows;
}

// ---------------- the feed ----------------
export async function buildFeed(env, { now = new Date() } = {}) {
  const db = env.DB;
  const tz = tzOf(env);
  const local = utcToLocal(now.toISOString(), tz);
  const at = { date: local.slice(0, 10), hhmm: local.slice(11, 16) };
  const specials = await getJson(db, KEYS.specials, []);
  const show = await getJson(db, KEYS.show, { events: [], series: [] });
  const breaks = { ...BREAK_DEFAULTS, ...(await getJson(db, KEYS.breaks, {})) };
  const specialItems = specials.filter((s) => specialShowing(s, at)).map((s) => ({ kind: s.kind, title: s.title, price: s.price || "", when: specialWhen(s, at.hhmm) }));
  const eventItems = await tickerEvents(env, show, now);
  return {
    v: 1,
    generated_at: now.toISOString(),
    ticker: { items: [...specialItems, ...eventItems] },
    breaks: {
      enabled: !!breaks.enabled, every_mode: breaks.every_mode, every: breaks.every, secs: breaks.secs,
      videos: (breaks.videos || []).filter((v) => v.active).map((v) => ({ id: v.id, title: v.title, url: v.url, secs: v.secs || 0, sound: !!v.sound }))
    },
    rewards: await rewardsView(env)
  };
}

// ---------------- Rewards Club sign-up (public) ----------------
async function rateHit(env, bucket, limit, minutes) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM event_rate WHERE bucket = ? AND at > datetime('now', ?)").bind(bucket, `-${minutes} minutes`).first();
  if ((r?.n || 0) >= limit) throw new HttpError(429, "Too many sign-ups from this connection. Please ask your server to add you.");
  await env.DB.prepare("INSERT INTO event_rate (bucket) VALUES (?)").bind(bucket).run();
}
export function birthdayMMDD(month, day) {
  if (!month && !day) return null;
  const m = Number(month), d = Number(day);
  const max = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  if (!Number.isInteger(m) || !Number.isInteger(d) || !max || d < 1 || d > max) throw new HttpError(400, "Pick your birthday month and day, or leave both empty.");
  return `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
/** A guest joins from their phone (QR on the TV ad): a Square customer (or the one already on that phone, with the birthday
 *  added if it had none) plus a Square Loyalty account. Before Square is connected it runs against the sample stand-in. */
export async function joinRewards(env, request, b) {
  if (b.website) return { ok: true, already: false, sample: false }; // honeypot field a person never fills
  const given = line(b.first_name, 40), family = line(b.last_name, 40);
  const { e164, digits } = phoneParts(b.phone);
  if (!given) throw new HttpError(400, "Enter your first name.");
  if (!e164) throw new HttpError(400, "Enter a 10-digit phone number.");
  if (!b.agree) throw new HttpError(400, "Tick the box to join the Rewards Club.");
  const bday = birthdayMMDD(b.birthday_month, b.birthday_day);
  await rateHit(env, `rw:${clientIp(request)}`, 5, 60);
  const { call, live } = await posCall(env);
  if (!live) await ensureSampleGuests(env);
  let cust, already = false, program = false;
  try {
    const found = (await call("POST", "/v2/customers/search", { limit: 1, query: { filter: { phone_number: { exact: e164 } } } })).customers || [];
    cust = found[0];
    if (!cust) cust = (await call("POST", "/v2/customers", { idempotency_key: `rw-${digits}`.slice(0, 45), given_name: given, family_name: family || undefined, phone_number: e164, birthday: bday || undefined })).customer;
    else if (bday && !cust.birthday && live) { try { await call("PUT", `/v2/customers/${encodeURIComponent(cust.id)}`, { birthday: bday, version: cust.version }); } catch (e) { console.error("rewards: birthday update", e && e.message); } }
    await upsert(env.DB, cust, { example: !live });
    const prog = await loyaltyProgram(env, call);
    program = !!prog.id;
    if (prog.id) {
      const have = (await call("POST", "/v2/loyalty/accounts/search", { query: { customer_ids: [cust.id] }, limit: 1 })).loyalty_accounts || [];
      if (have.length) already = true;
      else await call("POST", "/v2/loyalty/accounts", { idempotency_key: `loy-${cust.id}`.slice(0, 45), loyalty_account: { program_id: prog.id, mapping: { phone_number: e164 }, customer_id: cust.id } });
    }
    await refreshLoyalty(env, call, [cust.id]);
  } catch (e) { if (e instanceof HttpError) throw e; console.error("rewards join failed", e && e.message); throw squareErr(e, "sign-up"); }
  await writeAudit(env.DB, { actor: null, action: "rewards_joined", detail: `Rewards Club sign-up from the TV ad (…${digits.slice(-4)})${already ? ", already a member" : ""}${live ? "" : " (sample)"}`, ip: clientIp(request) }).catch(() => {});
  return { ok: true, already, sample: !live, program };
}

// ---------------- uploaded videos (R2, optional) ----------------
const VIDEO_TYPES = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-m4v": "m4v" };
export const MAX_UPLOAD = 95 * 1024 * 1024;
async function uploadVideo(env, request) {
  if (!env.TV_MEDIA) throw new HttpError(409, "Video uploads need Cloudflare R2, which isn't turned on for this account yet. Paste a link to the video file instead.");
  const type = String(request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const ext = VIDEO_TYPES[type];
  if (!ext) throw new HttpError(415, "Upload an .mp4, .webm or .mov video.");
  const len = Number(request.headers.get("content-length") || 0);
  if (!len) throw new HttpError(411, "The upload was empty.");
  if (len > MAX_UPLOAD) throw new HttpError(413, "That video is over 95 MB. Export a shorter or smaller version (1080p, under a minute works well).");
  const key = `tvmedia/${rid()}.${ext}`;
  await env.TV_MEDIA.put(key, request.body, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
  return { key, url: `${baseUrl(env)}${MEDIA_PREFIX}${key}` };
}
async function serveMedia(env, request, key) {
  if (!env.TV_MEDIA || !/^tvmedia\/[a-z0-9]{12}\.(mp4|webm|mov|m4v)$/.test(key)) throw new HttpError(404, "Not found.");
  const range = request.headers.get("range");
  const obj = await env.TV_MEDIA.get(key, range ? { range: request.headers } : {});
  if (!obj) throw new HttpError(404, "Not found.");
  const h = new Headers({ "content-type": obj.httpMetadata?.contentType || "video/mp4", "cache-control": "public, max-age=31536000, immutable", "accept-ranges": "bytes", "x-gc-corp": "cross-origin", etag: obj.httpEtag });
  if (range && obj.range) {
    const off = obj.range.offset ?? 0, len = obj.range.length ?? obj.size - off;
    h.set("content-range", `bytes ${off}-${off + len - 1}/${obj.size}`); h.set("content-length", String(len));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set("content-length", String(obj.size));
  return new Response(obj.body, { status: 200, headers: h });
}

// ---------------- routes ----------------
export function registerTvFeedRoutes(route) {
  // public (the trivia TVs and guests' phones)
  route("GET", "/api/public/tv-feed", null, async ({ env }) => json(await buildFeed(env), 200, { "cache-control": "public, max-age=60" }));
  route("GET", "/api/public/rewards", null, async ({ env }) => {
    const r = await rewardsView(env); const { live } = await liveTiers(env);
    return json({ headline: r.headline, benefits: r.benefits, sample: !live });
  });
  route("POST", "/api/public/rewards/join", null, async ({ env, request }) => json(await joinRewards(env, request, await readJson(request, 4000))));
  route("GET", "/api/public/tv-media/tvmedia/:file", null, async ({ env, request, params }) => serveMedia(env, request, `tvmedia/${params.file}`));

  // owners and managers
  route("GET", "/api/tv/settings", "admin", async ({ env }) => {
    const db = env.DB;
    return json({
      specials: await getJson(db, KEYS.specials, []),
      breaks: { ...BREAK_DEFAULTS, ...(await getJson(db, KEYS.breaks, {})) },
      rewards: { ...REWARDS_DEFAULTS, ...(await getJson(db, KEYS.rewards, {})) },
      show_on_tv: await getJson(db, KEYS.show, { events: [], series: [] }),
      hidden_events: await hiddenEvents(env),
      events_mode: eventsMode(env),
      uploads: !!env.TV_MEDIA,
      join_default: `${baseUrl(env)}/rewards`,
      default_benefits: DEFAULT_BENEFITS,
      preview: await buildFeed(env)
    });
  });
  route("PUT", "/api/tv/specials", "admin", async ({ env, request, user }) => {
    const list = cleanSpecials((await readJson(request, 60_000)).specials);
    await putJson(env.DB, KEYS.specials, list);
    await writeAudit(env.DB, { actor: user, action: "tv_specials_saved", detail: `${list.length} special${list.length === 1 ? "" : "s"}`, ip: clientIp(request) }).catch(() => {});
    return json({ specials: list });
  });
  route("PUT", "/api/tv/breaks", "admin", async ({ env, request, user }) => {
    const next = cleanBreaks((await readJson(request, 60_000)).breaks, env);
    const prev = await getJson(env.DB, KEYS.breaks, {});
    await putJson(env.DB, KEYS.breaks, next);
    // A removed uploaded video is deleted from the bucket too.
    const keep = new Set(next.videos.map((v) => v.key).filter(Boolean));
    for (const v of prev.videos || []) if (v.key && !keep.has(v.key) && env.TV_MEDIA) await env.TV_MEDIA.delete(v.key).catch(() => {});
    await writeAudit(env.DB, { actor: user, action: "tv_breaks_saved", detail: `${next.enabled ? "On" : "Off"}, every ${next.every} ${next.every_mode}, ${next.secs}s, ${next.videos.length} video(s)`, ip: clientIp(request) }).catch(() => {});
    return json({ breaks: next });
  });
  route("PUT", "/api/tv/rewards", "admin", async ({ env, request }) => {
    const r = cleanRewards((await readJson(request, 20_000)).rewards);
    await putJson(env.DB, KEYS.rewards, r);
    return json({ rewards: r, view: await rewardsView(env) });
  });
  route("PUT", "/api/tv/show-on-tv", "admin", async ({ env, request }) => {
    const b = await readJson(request, 20_000);
    const ids = (a) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
    const v = { events: ids(b.events), series: ids(b.series) };
    await putJson(env.DB, KEYS.show, v);
    return json({ show_on_tv: v });
  });
  route("POST", "/api/tv/videos/upload", "admin", async ({ env, request }) => json(await uploadVideo(env, request), 201));
}
