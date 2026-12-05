// "Watch video" links: menu items (POS item sheet, Kitchen iPad) and brewing steps (Brew iPad, recipe book).
// Only the owner sets them (back office). Nothing shows until a link is set: no placeholder, no "coming soon".
// Videos never play by themselves; the screens open them only when someone taps "Watch video" (same sheet as the
// Prep Station's step videos). YouTube links (unlisted is fine) play inside the app; any other https link opens in a
// new tab.
import { HttpError, json, readJson } from "./lib/http.js";
import { parseYouTube } from "./stations/videos.js";

export const MAX_URL = 500;

/** "" / null -> null (remove). Otherwise a clean https URL or a 400. */
export function cleanVideoUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (s.length > MAX_URL) throw new HttpError(400, "That link is too long.");
  const yt = parseYouTube(s);
  if (yt) return `https://www.youtube.com/watch?v=${yt.id}${yt.start ? `&t=${yt.start}` : ""}`;
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s); } catch { throw new HttpError(400, "Paste a full video link, like https://youtu.be/…"); }
  if (u.protocol !== "https:" || !u.hostname.includes(".") || u.username || u.password) throw new HttpError(400, "Use an https:// video link (YouTube works best).");
  return u.toString();
}

/** What a screen needs to show the button and open the video. */
export function videoView(url) {
  if (!url) return null;
  const yt = parseYouTube(url);
  return yt ? { url, kind: "youtube", youtube_id: yt.id, start: yt.start || null } : { url, kind: "link" };
}

// ---------------- menu items ----------------
export async function menuVideoMaps(db) {
  const rows = (await db.prepare("SELECT item_id, item_name, video_url FROM menu_item_videos").all()).results;
  const byId = new Map(), byName = new Map();
  for (const r of rows) { const v = videoView(r.video_url); byId.set(r.item_id, v); byName.set(r.item_name.trim().toLowerCase(), v); }
  return { byId, byName };
}

/** Add `video` to menu items that have one (others are left exactly as they were). */
export async function withMenuVideos(db, items) {
  const { byId } = await menuVideoMaps(db);
  if (!byId.size) return items;
  return items.map((i) => (byId.has(i.id) ? { ...i, video: byId.get(i.id) } : i));
}

/** Kitchen tickets keep only the item name, so match by name. */
export async function withTicketVideos(db, tickets) {
  const { byName } = await menuVideoMaps(db);
  if (!byName.size) return tickets;
  return tickets.map((t) => ({ ...t, items: t.items.map((i) => { const v = byName.get(String(i.name || "").trim().toLowerCase()); return v ? { ...i, video: v } : i; }) }));
}

// ---------------- brewing steps ----------------
export async function brewStepVideos(db, recipeId) {
  const rows = (await db.prepare("SELECT step_id, video_url FROM brew_step_videos WHERE recipe_id = ?").bind(recipeId).all()).results;
  return new Map(rows.map((r) => [r.step_id, videoView(r.video_url)]));
}
export async function withStepVideos(db, recipeId, steps) {
  const m = await brewStepVideos(db, recipeId);
  if (!m.size) return steps;
  return (steps || []).map((s) => (m.has(s.id) ? { ...s, video: m.get(s.id) } : s));
}

// ---------------- routes (owner) ----------------
export function registerWatchVideoRoutes(route) {
  // Menu items with their links, for the owner's list in POS Tools.
  route("GET", "/api/menu-videos", "admin", async ({ env }) => {
    const { getMenu } = await import("./pos.js");
    const menu = await getMenu(env);
    const rows = (await env.DB.prepare("SELECT item_id, item_name, video_url, updated_by_name, updated_at FROM menu_item_videos").all()).results;
    const set = new Map(rows.map((r) => [r.item_id, r]));
    const items = menu.items.map((i) => ({ id: i.id, name: i.name, category: i.category, video_url: set.get(i.id)?.video_url || "", updated_by: set.get(i.id)?.updated_by_name || null }));
    return json({ example: !!menu.example, items });
  });
  route("PUT", "/api/menu-videos/:id", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request);
    const id = String(params.id || "").slice(0, 100);
    if (!id) throw new HttpError(400, "Pick a menu item.");
    const url = cleanVideoUrl(b.video_url);
    if (!url) { await env.DB.prepare("DELETE FROM menu_item_videos WHERE item_id = ?").bind(id).run(); return json({ id, video_url: "", video: null }); }
    const { getMenu } = await import("./pos.js");
    const item = (await getMenu(env)).items.find((i) => i.id === id);
    if (!item) throw new HttpError(404, "That item isn't on the menu.");
    await env.DB.prepare(`INSERT INTO menu_item_videos (item_id, item_name, video_url, updated_by_name, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(item_id) DO UPDATE SET item_name = excluded.item_name, video_url = excluded.video_url, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`)
      .bind(id, item.name, url, user.name).run();
    return json({ id, video_url: url, video: videoView(url) });
  });
  // A brewing step's link (applies to every batch of that recipe, including ones in progress).
  route("PUT", "/api/recipes/:id/step-videos/:stepId", "admin", async ({ env, user, params, request }) => {
    const b = await readJson(request);
    const r = await env.DB.prepare("SELECT id, book, current_version FROM recipes WHERE id = ?").bind(+params.id).first();
    if (!r || r.book !== "brewing") throw new HttpError(404, "That brewing recipe doesn't exist.");
    const v = await env.DB.prepare("SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?").bind(r.id, r.current_version).first();
    const stepId = String(params.stepId || "");
    if (!(JSON.parse(v.data).steps || []).some((s) => s.id === stepId)) throw new HttpError(404, "That step isn't in this recipe.");
    const url = cleanVideoUrl(b.video_url);
    if (!url) await env.DB.prepare("DELETE FROM brew_step_videos WHERE recipe_id = ? AND step_id = ?").bind(r.id, stepId).run();
    else await env.DB.prepare(`INSERT INTO brew_step_videos (recipe_id, step_id, video_url, updated_by_name, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(recipe_id, step_id) DO UPDATE SET video_url = excluded.video_url, updated_by_name = excluded.updated_by_name, updated_at = excluded.updated_at`).bind(r.id, stepId, url, user.name).run();
    return json({ step_id: stepId, video_url: url || "", video: videoView(url) });
  });
}
