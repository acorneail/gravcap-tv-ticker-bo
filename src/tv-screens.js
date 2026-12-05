// Owner-only "Live TV screens": read-only live mirrors of the bar TV and each room TV from the trivia app.
//   /tv-screens   owners only (everyone else gets the same 401/403 page as the station preview).
// Each mirror is the trivia app's own TV page opened with ?spectate=1. That joins the game as a "spectator": it gets the same
// picture the TV shows, it can't answer, pick, claim a code or run anything (the trivia app ignores every message from it),
// it never starts the bar game, and the host PIN is never part of it. No credentials are passed in the link.
import { getSessionUser } from "./lib/auth.js";
import { isOwner, deniedPage } from "./preview.js";

export const TV_SCREENS_RE = /^\/tv-screens\/?$/;
export const DEFAULT_TRIVIA_URL = "https://gravcap-trivia.gravcapbrewing.workers.dev";
// Same ids and names as the trivia app's src/rooms.js (Karaoke Room (20) and Party Room (30) match the Rooms screen).
export const TV_SCREENS = [
  { id: "bar", name: "Main Bar", note: "Both bar TVs show this same game." },
  { id: "karaoke-20", name: "Karaoke Room (20)", note: "Welcome, party code, setup and game for the room's renter." },
  { id: "party-30", name: "Party Room (30)", note: "Welcome, party code, setup and game for the room's renter." }
];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };

/** The trivia app's address: TRIVIA_URL when it's a plain https origin, otherwise the live app. */
export function triviaBase(env) {
  try { const u = new URL(env.TRIVIA_URL || DEFAULT_TRIVIA_URL); if (u.protocol === "https:" && !u.username && !u.password) return u.origin; } catch { /* use the default */ }
  return DEFAULT_TRIVIA_URL;
}
export const tvUrl = (base, id) => `${base}/tv?room=${encodeURIComponent(id)}&spectate=1`;
/** This page's CSP: the normal one, plus permission to show the trivia app's TV page in a frame (and nothing else). */
export const tvScreensCsp = (base) => `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src ${base}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`;

function page(base) {
  const cards = TV_SCREENS.map((s, i) => `<section class="tvs-card${i === 0 ? " main" : ""}" aria-label="${esc(s.name)}">
  <header><div><h2>${esc(s.name)}</h2><p>${esc(s.note)}</p></div><div class="tvs-tools"><span class="tvs-live">Live</span><a class="btn btn-outline btn-sm" href="${esc(tvUrl(base, s.id))}" target="_blank" rel="noopener">Open full screen</a></div></header>
  <div class="tvs-stage"><iframe title="${esc(s.name)} TV, live" src="${esc(tvUrl(base, s.id))}" referrerpolicy="no-referrer"></iframe></div>
</section>`).join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Live TV screens · Gravcap Brewing</title><link rel="icon" href="/assets/gravcap-logo.png"><link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/tv-screens.css"></head>
<body class="tvs-page"><header class="emp-topbar"><div class="emp-topbar-left"><div class="emp-topbar-logo"><img src="/assets/gravcap-logo.png" alt="" width="206" height="240" /></div>
<div><div class="topbar-eyebrow">GRAVCAP BREWING · OWNERS ONLY</div><h1 class="emp-topbar-title">Live TV screens</h1></div></div>
<div class="row-actions"><a class="btn btn-outline btn-sm" href="/preview">Station screens</a><a class="btn btn-outline btn-sm" href="/">Back office</a></div></header>
<div class="tvs-note">Watch only. These are live copies of what the TVs show right now. They can't answer, start or control a game, and no host PIN is involved.</div>
<main class="tvs-main">${cards}</main>
<script type="module" src="/js/tv-screens.js"></script></body></html>`;
}

/** /tv-screens: owner only. */
export async function tvScreensPage(request, env) {
  const user = await getSessionUser(env.DB, request);
  if (!user) return deniedPage(401, "Sign in to the back office as an owner to see the live TV screens.");
  if (!isOwner(user)) return deniedPage(403, "The live TV screens are for owners only.");
  const base = triviaBase(env);
  return new Response(page(base), { headers: { ...HTML, "content-security-policy": tvScreensCsp(base), "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "strict-transport-security": "max-age=31536000; includeSubDomains", "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()", "cross-origin-resource-policy": "same-origin" } });
}
