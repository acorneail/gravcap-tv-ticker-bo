// Owner-only station previews: the owner opens any station iPad screen (Kitchen, Server, Brew, Manager Station,
// Prep Station) or a server's side-work list in a normal browser, without an enrolled iPad. Read only.
//
//   /preview            the list of screens (owners only; everyone else gets a 403 page)
//   /preview/<kind>     that screen's real page with an "Owner preview, nothing is saved" banner and /js/preview-mode.js,
//                       which adds the X-GC-Preview header to every API call the page makes.
//
// Server side (previewGate, run by the fetch handler before any API route):
//   - X-GC-Preview present: the caller must be an owner (role admin, a person, 2-step login done) or it's a 403.
//     Any write (POST/PUT/PATCH/DELETE) is a 403 "Owner preview, nothing is saved." before a handler runs, so no task,
//     count, receiving, kitchen bump, label print, Terminal push or anything else can happen from a preview.
//   - Reads are marked on the request; getDevice() then answers with a virtual device of that kind and the Manager
//     Station / Brew iPad treat the owner as the signed-in person. Owners already see everything these screens show,
//     so a preview never shows more than the owner's own back office does.
//   - <video>/<img> loads can't carry a header, so the preview page also gets a short gc_preview cookie scoped to that
//     station's API path; it only ever grants GETs under that path, and only together with an owner session.
import { HttpError, json, parseCookies } from "./lib/http.js";
import { getSessionUser } from "./lib/auth.js";
import { DEFAULT_TZ } from "./lib/time.js";

export const PREVIEW_HEADER = "x-gc-preview";
export const PREVIEW_COOKIE = "gc_preview";
const COOKIE_MAX_AGE = 2 * 3600;

export const PREVIEW_SCREENS = {
  kitchen: { label: "Kitchen iPad", asset: "/kitchen.html", api: "/api/kitchen", blurb: "The cook line's ticket board, oldest first, with cook recipes." },
  server: { label: "Server iPad", asset: "/server.html", api: "/api/server", blurb: "The ready-to-run board servers watch for food." },
  manager: { label: "Manager Station", asset: "/station/manager.html", api: "/api/mstation", blurb: "Schedule, approvals, receiving, counts and task assignment. Shown as you, signed in." },
  prep: { label: "Prep Station", asset: "/station/prep.html", api: "/api/pstation", blurb: "Today's prep, recipes with step videos, labels and food inventory." },
  brew: { label: "Brew iPad", asset: "/brew.html", api: "/api/kiosk", blurb: "Brew-day checklists by batch. Shown as you, signed in." },
  sidework: { label: "Server side work (phone)", asset: "/station-preview/sidework.html", api: "/api/preview/side-work", blurb: "Each server's side work for today (silverware, glasses, restocks) as their phone shows it." }
};
const READ = new Set(["GET", "HEAD"]);
const marks = new WeakMap();

/** The preview this request belongs to ({ kind, owner }), or null. Set only by previewGate for an owner's read. */
export const previewOf = (request) => (request && marks.get(request)) || null;

export const isOwner = (user) => !!user && user.role === "admin" && !user.device && !user.needs_enroll;

/**
 * Run for every /api/ request. Returns the preview context (and marks the request) or null when it isn't a preview.
 * Throws 403 for a non-owner using the preview header, and for any write made from a preview.
 */
export async function previewGate(request, env, url) {
  const header = request.headers.get(PREVIEW_HEADER);
  let kind = null;
  if (header) kind = String(header).toLowerCase();
  else {
    const c = parseCookies(request)[PREVIEW_COOKIE];
    const s = c && PREVIEW_SCREENS[c];
    if (s && READ.has(request.method) && url.pathname.startsWith(s.api + "/")) kind = c;
  }
  if (!kind) return null;
  const user = await getSessionUser(env.DB, request);
  if (!isOwner(user) || !PREVIEW_SCREENS[kind]) {
    if (header) throw new HttpError(403, "Station previews are for owners only.", "preview_owner_only");
    return null; // a stray cookie without an owner session does nothing
  }
  if (!READ.has(request.method)) throw new HttpError(403, "Owner preview, nothing is saved.", "preview_readonly");
  const ctx = { kind, owner: { id: user.id, name: user.name, email: user.email, role: user.role } };
  marks.set(request, ctx);
  return ctx;
}

// ---------------- pages ----------------
export const PREVIEW_PAGE_RE = /^\/preview(?:\/([a-z]+))?\/?$/;
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };

export function deniedPage(status, msg) {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Owners only · Gravcap Brewing</title><link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/station.css"></head>
<body class="st-blocked"><main class="st-blocked-card"><img src="/assets/gravcap-logo.png" alt="" width="103" height="120">
<span class="st-kicker">GRAVCAP BREWING · STATION PREVIEW</span><h1>Owners only</h1><p>${esc(msg)}</p>
<a class="st-btn st-btn-primary" href="${status === 401 ? "/login.html" : "/"}">${status === 401 ? "Sign in" : "Back"}</a></main></body></html>`, { status, headers: HTML });
}

function hubPage(owner) {
  const cards = Object.entries(PREVIEW_SCREENS).map(([k, s]) => `<a class="pv-card" href="/preview/${k}"><b>${esc(s.label)}</b><span>${esc(s.blurb)}</span><em>Open preview →</em></a>`).join("");
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Preview station screens · Gravcap Brewing</title><link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/preview.css"></head>
<body class="pv-hub"><div class="gc-preview-banner" role="status"><b>Owner preview, nothing is saved</b><span>Read-only look at the station screens</span><a href="/">Back office</a></div>
<main class="pv-main"><div class="pv-head"><img src="/assets/gravcap-logo.png" alt="" width="52" height="60"><div><small>GRAVCAP BREWING · OWNERS ONLY</small><h1>Preview station screens</h1>
<p>See exactly what each iPad shows, in this browser, without being on the iPad. It's read-only: taps that would save something (checking off tasks, counts, receiving, kitchen bumps, label prints, Terminal pushes) are blocked and nothing is recorded. Signed in as ${esc(owner.name)}.</p></div></div>
<div class="pv-grid">${cards}</div>
<p class="pv-note">Tip: the station screens are laid out for an iPad. Make this window narrower (about 820 pixels) to see them at iPad size.</p></main></body></html>`, { headers: HTML });
}

/** /preview and /preview/<kind>: owner only. Everyone else gets a 401/403 page and no station page. */
export async function previewPage(request, env) {
  const kind = PREVIEW_PAGE_RE.exec(new URL(request.url).pathname)[1] || null;
  const user = await getSessionUser(env.DB, request);
  if (!user) return deniedPage(401, "Sign in to the back office as an owner to preview the station screens.");
  if (!isOwner(user)) return deniedPage(403, "Previewing the station iPads in a browser is for owners only.");
  if (!kind) return hubPage(user);
  const s = PREVIEW_SCREENS[kind];
  if (!s) return deniedPage(404, "There's no station screen by that name.");
  let res = await env.ASSETS.fetch(new Request(new URL(s.asset, request.url), { headers: { accept: "text/html" } }));
  // Static assets may answer /x.html with a redirect to /x; follow it once (same origin only).
  if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
    const to = new URL(res.headers.get("location"), request.url);
    if (to.origin === new URL(request.url).origin) res = await env.ASSETS.fetch(new Request(to, { headers: { accept: "text/html" } }));
  }
  if (!res.ok) return deniedPage(404, "That station screen couldn't be loaded.");
  let html = await res.text();
  const inject = `<link rel="stylesheet" href="/css/preview.css" /><script src="/js/preview-mode.js" data-kind="${esc(kind)}"></script>`;
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}\n  ${inject}`) : inject + html;
  const banner = `<div class="gc-preview-banner" role="status"><b>Owner preview, nothing is saved</b><span>${esc(s.label)}</span><a href="/preview">All screens</a><a href="/">Back office</a></div>`;
  html = /<body[^>]*>/i.test(html) ? html.replace(/<body([^>]*)>/i, (m, a) => `<body${a.replace(/class="/, 'class="gc-preview ')}${/class="/.test(a) ? "" : ' class="gc-preview"'}>\n${banner}`) : banner + html;
  const headers = new Headers(res.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.delete("content-length");
  headers.delete("etag");
  headers.append("set-cookie", `${PREVIEW_COOKIE}=${kind}; Path=${s.api}; HttpOnly; Secure; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE}`);
  return new Response(html, { status: 200, headers });
}

// ---------------- server side work (phone) preview data ----------------
export function registerPreviewRoutes(route) {
  route("GET", "/api/preview/side-work", "admin", async ({ env, user }) => {
    if (!isOwner(user)) throw new HttpError(403, "Station previews are for owners only.");
    const { taskList } = await import("./stations/tasks.js");
    const d = await taskList(env.DB, { tz: env.BUSINESS_TZ || DEFAULT_TZ });
    const people = new Map();
    for (const t of d.tasks.filter((x) => x.kind === "side")) {
      if (!people.has(t.assignee_id)) people.set(t.assignee_id, { id: t.assignee_id, name: t.assignee_name, tasks: [] });
      people.get(t.assignee_id).tasks.push({ id: t.id, title: t.title, detail: t.detail, shift_label: t.shift_label, for_date: t.for_date, status: t.status, done: t.done, done_by: t.done_by, done_at: t.done_at, assigned_by: t.assigned_by });
    }
    return json({ date: d.date, people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)) });
  });
}
