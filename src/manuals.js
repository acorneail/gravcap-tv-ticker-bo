// Role manuals (PDFs). They sit in public/manuals/ as static assets, but the Worker runs first for /manuals/*
// so only signed-in people (or a paired iPad) can open them. The Owners manual is for managers only.
import { HttpError, json } from "./lib/http.js";
import { getSessionUser } from "./lib/auth.js";
import { getDevice } from "./devices.js";
import { groupsOf } from "./recipes.js";

export const MANUALS = {
  owner: { file: "Gravcap-owner.pdf", label: "Owners manual" },
  server: { file: "Gravcap-server.pdf", label: "Server manual" },
  bartender: { file: "Gravcap-bartender.pdf", label: "Bartender manual" },
  brewer: { file: "Gravcap-brewer.pdf", label: "Brewer manual" },
  cook: { file: "Gravcap-cook.pdf", label: "Cook manual" }
};
const DEVICE_MANUAL = { kitchen: "cook", server: "server", brew: "brewer" };
const FILE_TO_KEY = Object.fromEntries(Object.entries(MANUALS).map(([k, m]) => [m.file, k]));
const entry = (k) => ({ key: k, label: MANUALS[k].label, url: `/manuals/${MANUALS[k].file}` });

/** Which manuals this signed-in user may open. Managers: all five. Staff: their own roles. */
export async function manualsFor(db, user) {
  if (!user) return [];
  if (user.role === "admin") return Object.keys(MANUALS).map(entry);
  const g = await groupsOf(db, user.id);
  return Object.keys(MANUALS).filter((k) => k !== "owner" && g.includes(k)).map(entry);
}

/** Serve one manual PDF from the static assets after checking who is asking. */
export async function serveManual(request, env) {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Not found." }, 404);
  const key = FILE_TO_KEY[decodeURIComponent(url.pathname.slice("/manuals/".length))];
  if (!key) return json({ error: "Not found." }, 404);
  let allowed = false, known = false;
  const user = await getSessionUser(env.DB, request);
  if (user) known = true, allowed = (await manualsFor(env.DB, user)).some((m) => m.key === key);
  else {
    const device = await getDevice(env.DB, request);
    known = !!device;
    allowed = !!device && DEVICE_MANUAL[device.kind] === key;
  }
  if (!allowed) return json({ error: known ? "That manual isn't part of your role." : "Please sign in." }, known ? 403 : 401);
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  out.headers.set("cache-control", "private, no-cache");
  out.headers.set("content-disposition", `inline; filename="${MANUALS[key].file}"`);
  return out;
}

export function registerManualRoutes(route) {
  route("GET", "/api/manuals/access", "any", async ({ env, user }) => json({ manuals: await manualsFor(env.DB, user) }));
}
