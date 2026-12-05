export const TZ = "America/Detroit";

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && !path.startsWith("/api/auth/")) { location.href = "/login.html"; throw new Error("Please sign in."); }
  // Required documents are unsigned: every screen except the signing screen sends the employee there.
  if (res.status === 403 && data.code === "docs_required" && !/\/documents(\.html)?$/.test(location.pathname)) { location.href = "/documents.html"; throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function esc(v) { return String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]); }

export function money(cents, { whole = false } = {}) {
  const n = (Number(cents) || 0) / 100;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
}
export function num1(n) { return n === null || n === undefined ? "—" : Number(n).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
export function pct(n) { return n === null || n === undefined ? "—" : `${num1(n)}%`; }

export function fmtDate(iso, opts = { weekday: "short", month: "short", day: "numeric" }) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(iso + "T12:00:00Z") : new Date(iso);
  return d.toLocaleDateString("en-US", { timeZone: /^\d{4}-\d{2}-\d{2}$/.test(iso) ? "UTC" : TZ, ...opts });
}
export function fmtTime(iso) { return new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }); }
export function fmtShift(start, end) { return `${fmtTime(start)} – ${fmtTime(end)}`; }
export function localHHMM(iso) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}
export function hours(start, end) { return Math.round(((new Date(end) - new Date(start)) / 3600000) * 10) / 10; }

let toastTimer;
export function toast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 4200);
}

export const REQUEST_LABELS = { day_off: "Day off", different_hours: "Different hours", swap: "Swap with a coworker" };
export const STATUS_PILL = {
  pending: ["pill-warn", "Pending"],
  approved: ["pill-ok", "Approved"],
  approved_update_square: ["pill-forest", "Approved: update in Square"],
  denied: ["pill-alert", "Denied"],
  cancelled: ["pill-neutral", "Cancelled"]
};
export function statusPill(s) { const [c, l] = STATUS_PILL[s] || ["pill-neutral", s]; return `<span class="pill ${c}">${esc(l)}</span>`; }

export function requestSummary(r) {
  if (r.request_type === "day_off") return "Day off";
  if (r.request_type === "different_hours") return `New hours ${fmtShift(r.proposed_start_at, r.proposed_end_at)}`;
  return `Swap with ${r.swap_name || "a coworker"}`;
}

export async function signOut() {
  try { await api("/api/auth/logout", { method: "POST" }); } finally { location.href = "/login.html"; }
}
