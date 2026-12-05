// Shared bits for the Kitchen and Server iPad screens: who this iPad is, polling, timers, toast, wake lock.
import { esc } from "./common.js";
import { keepAwake, retryAwake } from "./wake-lock.js";

export { esc };

/** Make sure this browser is the right device (or a manager looking in). Sends everyone else to the pairing page. */
export async function bootDevice(kind) {
  let dev = null;
  try { dev = (await (await fetch("/api/device/me", { credentials: "same-origin" })).json()).device; } catch { /* offline: handled below */ }
  if (dev) {
    if (dev.kind !== kind) { location.replace(dev.screen); return null; }
    return { device: dev, manager: false };
  }
  try {
    const me = await (await fetch("/api/me", { credentials: "same-origin" })).json();
    if (me.user && me.user.role === "admin") return { device: { name: `${me.user.name} (manager)`, kind }, manager: true };
  } catch { /* fall through */ }
  location.replace("/pair.html");
  return null;
}

export async function kapi(path, { method = "GET", body } = {}) {
  const res = await fetch(path, { method, credentials: "same-origin", headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401) { location.replace("/pair.html"); throw new Error("This iPad was signed out."); }
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return data;
}

export const TZ = "America/Detroit";
export const clockText = () => new Date().toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
export function elapsedText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
export const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>`;

let toastTimer;
export function kToast(el, msg, action) {
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button" id="kToastAct">${esc(action.label)}</button>` : ""}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 10000 : 4200);
  if (action) el.querySelector("#kToastAct").addEventListener("click", () => { el.hidden = true; action.run(); });
}

/** Wake lock chip + re-ask on first tap (browsers may only allow it after a touch). */
export function startWake(chip) {
  const paint = (s) => { chip.className = `k-chip${s === "on" ? "" : s === "unsupported" ? " warn" : " off"}`; chip.innerHTML = `<i></i>${s === "on" ? "Screen stays on" : s === "unsupported" ? "Can't keep screen awake" : "Tap to keep screen on"}`; };
  keepAwake(paint);
  document.addEventListener("pointerdown", () => retryAwake(), { passive: true });
}

/** Poll `fn` every `ms`. Pauses while the tab is hidden, runs again when it returns. Never overlaps itself. */
export function poller(fn, ms) {
  let busy = false, stopped = false;
  const tick = async () => { if (busy || stopped || document.visibilityState === "hidden") return; busy = true; try { await fn(); } finally { busy = false; } };
  const id = setInterval(tick, ms);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") tick(); });
  tick();
  return { tick, stop() { stopped = true; clearInterval(id); } };
}
