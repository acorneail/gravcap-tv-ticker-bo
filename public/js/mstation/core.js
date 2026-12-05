// Manager iPad: a dedicated, enrolled iPad. A manager signs in with their name and personal PIN, and it locks
// after 10 minutes without a tap (a 60-second warning first), same as the Brew iPad. When it locks, the screen is
// cleared (HR and schedules are private) and the next person signs in again.
// Screens: schedule, approvals, receiving (a checkmark per line), shelf counts and food labels by barcode, HR.
// No sales, costs, payroll or bank details: the Manager iPad's API (/api/mstation) has none of them.
import { esc, kToast, clockText, CHECK_SVG } from "../kiosk-common.js";
import { openScanner, listenForWedge, SCAN_ICON } from "../shared/scanner.js";

const TZ = "America/Detroit";
const IDLE_MS = 10 * 60 * 1000, WARN_MS = 60 * 1000, PING_MS = 60 * 1000;
const view = document.getElementById("view");
const $ = (id) => document.getElementById(id);
const toast = (m, a) => kToast($("toast"), m, a);
// "6 bottles", "1 case", "2 lb": plural for count words, not for measures
const units = (n, unit) => {
  const u = String(unit || "");
  if (Number(n) === 1 || !u || /s$|^(each|ea|lb|lbs|oz|ml|l|gal|qt|pt|kg|g)$/i.test(u)) return `${qty(n)} ${u}`.trim();
  return `${qty(n)} ${/(x|ch|sh)$/i.test(u) ? u + "es" : u + "s"}`;
};
const S = { manager: null, lastTap: Date.now(), lastPing: 0, managers: [], pickId: null, pin: "", tab: null, locking: false };

// ---------------- formatting ----------------
// SQLite's datetime('now') has no zone ("2026-11-27 00:37:10"); it is UTC, not iPad-local
const toDate = (iso) => new Date(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(String(iso)) ? String(iso).replace(" ", "T") + "Z" : iso);
const fmt = (iso, o) => toDate(iso).toLocaleString("en-US", { timeZone: TZ, ...o });
const dtShort = (iso) => (iso ? fmt(iso, { weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const timeOf = (iso) => fmt(iso, { hour: "numeric", minute: "2-digit" });
const dayLabel = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" });
const dayShort = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "numeric", day: "numeric" });
const hhmm = (iso) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const qty = (n) => (n === null || n === undefined ? "—" : Number.isInteger(+n) ? String(+n) : (+n).toFixed(Math.abs(+n * 10 - Math.round(+n * 10)) < 1e-9 ? 1 : 2));
const signed = (n) => (n > 0 ? `+${qty(n)}` : qty(n));
const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const initial = (name) => esc(String(name || "?").trim().charAt(0).toUpperCase());

// ---------------- API ----------------
async function raw(path, { method = "GET", body } = {}) {
  const res = await fetch(path, { method, credentials: "same-origin", headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = {}; try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}
async function mapi(path, opts = {}) {
  const r = await raw("/api/mstation" + path, opts);
  if (r.status === 403 && r.data.code === "station_only") { unenrolled(); throw Object.assign(new Error(r.data.error), { quiet: true }); }
  if (r.status === 401) { lock(r.data.code === "idle" ? "Locked after 10 minutes without a tap. Sign in again to keep going." : (r.data.error || "Signed out. Sign in again.")); throw Object.assign(new Error("Signed out"), { quiet: true }); }
  if (r.status >= 400) throw new Error(r.data.error || `That didn't work (${r.status}).`);
  if (opts.method && opts.method !== "GET") S.lastPing = Date.now();
  return r.data;
}
const post = (path, body = {}) => mapi(path, { method: "POST", body });
const put = (path, body = {}) => mapi(path, { method: "PUT", body });
const del = (path) => mapi(path, { method: "DELETE" });
const fail = (e) => { if (!e.quiet) toast(e.message); };

// ---------------- modal, confirm, number pad ----------------
function modal(html, { wide = false, cls = "" } = {}) {
  const el = document.createElement("div");
  el.className = "st-modal ms-modal";
  el.innerHTML = `<div class="st-modal-box ${wide ? "ms-wide" : ""} ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(el);
  el.addEventListener("click", (e) => { if (e.target === el || e.target.closest("[data-x]")) el.remove(); });
  return el;
}
const closeModals = () => document.querySelectorAll(".ms-modal, .sc-sheet").forEach((m) => m.remove());
function confirmBox(title, text, ok = "OK", { danger = false } = {}) {
  return new Promise((resolve) => {
    const m = modal(`<h2>${esc(title)}</h2>${text ? `<p class="st-dim ms-p">${esc(text)}</p>` : ""}<div class="st-modal-foot"><button class="k-btn" type="button" data-no>Cancel</button><button class="k-btn ${danger ? "ms-danger" : "primary"}" type="button" data-yes>${esc(ok)}</button></div>`);
    m.addEventListener("click", (e) => { if (e.target.closest("[data-yes]")) { m.remove(); resolve(true); } else if (e.target.closest("[data-no]") || e.target === m) { m.remove(); resolve(false); } });
  });
}
/** Number pad for counts. Whole numbers, or tenths when `tenths` (open bottles, kegs, partial pans). */
function numberPad({ title, sub = "", value = null, tenths = false, unit = "" }) {
  return new Promise((resolve) => {
    let v = value === null || value === undefined ? "" : String(value);
    const m = modal(`<h2>${esc(title)}</h2>${sub ? `<p class="st-dim ms-p">${sub}</p>` : ""}
      <div class="ms-pad-show"><b data-show></b><span>${esc(unit)}</span></div>
      ${tenths ? `<p class="st-dim ms-p ms-center">Open bottles in tenths: 4.3 means 4 full plus one about 3/10 full.</p>` : ""}
      <div class="ms-pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" class="ms-key" data-k="${n}">${n}</button>`).join("")}
        <button type="button" class="ms-key" data-k="." ${tenths ? "" : "disabled"} aria-label="Decimal point">.</button><button type="button" class="ms-key" data-k="0">0</button><button type="button" class="ms-key ms-key-fn" data-k="back" aria-label="Delete">⌫</button></div>
      <div class="st-modal-foot"><button class="k-btn" type="button" data-clear>Clear</button><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-save>Save</button></div>`, { cls: "ms-padbox" });
    const show = () => { m.querySelector("[data-show]").textContent = v === "" ? "—" : v; };
    show();
    m.addEventListener("click", (e) => {
      const k = e.target.closest("[data-k]");
      if (k) {
        const key = k.dataset.k;
        if (key === "back") v = v.slice(0, -1);
        else if (key === ".") { if (tenths && !v.includes(".")) v = (v || "0") + "."; }
        else if (v.includes(".")) { if (v.split(".")[1].length < 1) v += key; }
        else if (v.length < 5) v = v === "0" ? key : v + key;
        show(); return;
      }
      if (e.target.closest("[data-clear]")) { m.remove(); resolve({ clear: true }); }
      if (e.target.closest("[data-save]")) { m.remove(); const n = v === "" || v === "." ? null : Number(v.replace(/\.$/, "")); resolve(n === null ? { clear: true } : { value: n }); }
      if (e.target.closest("[data-x]")) resolve(null);
    });
  });
}

// ---------------- signed out: names + PIN ----------------
function chrome(on) {
  $("msTools").hidden = !on; $("msTabs").hidden = !on;
  document.body.classList.toggle("ms-signed-in", on);
}
function unenrolled() {
  S.manager = null; chrome(false); closeModals();
  view.innerHTML = `<div class="ms-center"><h1>This iPad isn't set up as the Manager iPad</h1><p class="st-dim">The owner enrolls it from the back office under <b>Stations</b> with a one-time code or QR code.</p><a class="k-btn primary st-big" href="/pair.html">Enter a set-up code</a></div>`;
}
async function showPicker(message = "") {
  S.manager = null; S.pickId = null; S.pin = ""; chrome(false); closeModals(); hideIdle();
  const r = await raw("/api/mstation/managers");
  if (r.status === 403) return unenrolled();
  if (r.status !== 200) {
    view.innerHTML = `<div class="ms-center"><h1>Can't reach the server</h1><p class="st-dim">Check the Wi-Fi. This screen tries again by itself.</p></div>`;
    setTimeout(() => { if (!S.manager) showPicker(message); }, 5000); return;
  }
  S.managers = r.data.managers || [];
  view.innerHTML = `<div class="ms-picker">
    <h1>Who's managing?</h1>
    ${message ? `<div class="k-banner ms-note">${esc(message)}</div>` : ""}
    <div class="ms-names">${S.managers.map((m) => `<button class="ms-name" type="button" data-pick="${m.id}"><span class="ms-avatar">${initial(m.name)}</span><span>${esc(m.name)}${m.has_pin ? "" : "<em>Set your PIN first</em>"}</span></button>`).join("") || `<p class="st-dim">Nobody has Manager iPad access yet. The owner turns it on for managers in the back office under Stations.</p>`}</div>
    <p class="st-dim ms-foot">Pick your name, then enter your PIN. This iPad locks after 10 minutes without a tap.</p></div>`;
}
function showPin(id, err = "") {
  const m = S.managers.find((x) => x.id === id); if (!m) return showPicker();
  S.pickId = id; S.pin = "";
  if (!m.has_pin) {
    view.innerHTML = `<div class="ms-center"><h1>Hi ${esc(m.name.split(" ")[0])}</h1><p class="st-dim ms-lead">You haven't set a PIN yet. On your phone or a computer, sign in to the back office, open <b>Stations</b>, and use <b>Your iPad PIN</b>. Then come back and sign in here.</p><button class="k-btn st-big" type="button" data-back>‹ Back to names</button></div>`;
    return;
  }
  view.innerHTML = `<div class="ms-pinwrap">
    <button class="st-link" type="button" data-back>‹ Not ${esc(m.name.split(" ")[0])}? Back to names</button>
    <span class="ms-avatar ms-avatar-lg">${initial(m.name)}</span><h1>${esc(m.name)}</h1><p class="st-dim">Enter your PIN</p>
    <div class="ms-dots" id="dots" aria-live="polite"></div>
    <p class="st-err" id="pinErr" role="alert" ${err ? "" : "hidden"}>${esc(err)}</p>
    <div class="ms-pad ms-pinpad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" class="ms-key" data-pin="${n}">${n}</button>`).join("")}
      <button type="button" class="ms-key ms-key-fn" data-pin="back" aria-label="Delete last digit">⌫</button><button type="button" class="ms-key" data-pin="0">0</button><button type="button" class="ms-key ms-key-go" data-pin="go" id="pinGo" disabled>Sign in</button></div></div>`;
  dots();
}
function dots() {
  const d = $("dots"); if (!d) return;
  d.innerHTML = Array.from({ length: Math.max(4, S.pin.length) }, (_, i) => `<i class="${i < S.pin.length ? "on" : ""}"></i>`).join("");
  $("pinGo").disabled = S.pin.length < 4;
}
let signing = false;
async function pinKey(k) {
  if (signing || S.pickId === null) return;
  const e = $("pinErr"); if (e) e.hidden = true;
  if (k === "back") S.pin = S.pin.slice(0, -1);
  else if (k === "go") { if (S.pin.length >= 4) return submitPin(); }
  else if (/^\d$/.test(k) && S.pin.length < 6) S.pin += k;
  dots();
}
async function submitPin() {
  signing = true; const id = S.pickId;
  $("pinGo").textContent = "Checking…"; $("pinGo").disabled = true;
  try {
    const r = await raw("/api/mstation/sign-in", { method: "POST", body: { user_id: id, pin: S.pin } });
    if (r.status === 200) return signedIn(r.data.manager);
    if (r.status === 403) return unenrolled();
    showPin(id, r.data.error || "That PIN didn't work.");
    const w = view.querySelector(".ms-pinwrap"); if (w) { w.classList.add("shake"); setTimeout(() => w.classList.remove("shake"), 500); }
  } finally { signing = false; }
}
document.addEventListener("keydown", (e) => {
  if (S.manager || S.pickId === null || document.querySelector(".ms-modal")) return;
  if (/^\d$/.test(e.key)) pinKey(e.key); else if (e.key === "Backspace") pinKey("back"); else if (e.key === "Enter") pinKey("go");
});

// ---------------- signed in ----------------
function signedIn(m) {
  S.manager = m; S.pickId = null; S.pin = ""; S.lastTap = Date.now(); S.lastPing = Date.now();
  $("whoChip").innerHTML = `<span class="ms-avatar ms-avatar-sm">${initial(m.name)}</span><span class="ms-whoname">${esc(m.name)}</span>`;
  chrome(true);
  if (!/^#(schedule|approvals|receiving|counts|hr)/.test(location.hash)) { location.hash = "#schedule"; return; }
  route();
}
async function lock(message) {
  if (!S.manager || S.locking) return;
  S.locking = true;
  try {
    S.manager = null; closeModals(); hideIdle();
    view.innerHTML = "";   // nothing private stays on screen
    raw("/api/mstation/sign-out", { method: "POST", body: { reason: "idle" } }).catch(() => {});
    await showPicker(message);
  } finally { S.locking = false; }
}
async function signOut() {
  S.manager = null; closeModals(); view.innerHTML = "";
  await raw("/api/mstation/sign-out", { method: "POST", body: { reason: "manual" } }).catch(() => {});
  showPicker("Signed out.");
}
$("outBtn").addEventListener("click", signOut);

// idle: taps count, background refreshes don't
function tapped() {
  if (!S.manager) return;
  S.lastTap = Date.now();
  hideIdle();
  if (Date.now() - S.lastPing > PING_MS) { S.lastPing = Date.now(); raw("/api/mstation/ping", { method: "POST", body: {} }).then((r) => { if (r.status === 401) lock("Locked after 10 minutes without a tap. Sign in again to keep going."); }); }
}
document.addEventListener("pointerdown", tapped, { passive: true, capture: true });
document.addEventListener("keydown", tapped, { capture: true });
function hideIdle() { $("idleWarn").hidden = true; }
$("idleStay").addEventListener("click", () => { S.lastPing = 0; tapped(); });
setInterval(() => {
  $("clock").textContent = clockText();
  if (!S.manager) return;
  const idle = Date.now() - S.lastTap;
  if (idle >= IDLE_MS) { lock("Locked after 10 minutes without a tap. Sign in again to keep going."); return; }
  if (idle >= IDLE_MS - WARN_MS) { $("idleWarn").hidden = false; $("idleSecs").textContent = Math.max(0, Math.ceil((IDLE_MS - idle) / 1000)); }
}, 1000);
$("clock").textContent = clockText();

// ---------------- router ----------------
const SCREENS = {};
async function route() {
  if (!S.manager) return;
  const [tab, ...rest] = location.hash.replace(/^#/, "").split("/");
  const t = SCREENS[tab] ? tab : "schedule";
  if (S.tab && S.tab !== t) $("toast").hidden = true;   // a note from the last screen doesn't follow you to the next
  S.tab = t;
  document.querySelectorAll("#msTabs [data-tab]").forEach((a) => a.classList.toggle("is-on", a.dataset.tab === t));
  view.innerHTML = `<p class="st-dim">Loading…</p>`;
  try { await SCREENS[t](rest); } catch (e) { if (!e.quiet) view.innerHTML = `<div class="ms-center"><h2>Couldn't load that</h2><p class="st-err">${esc(e.message)}</p></div>`; }
  refreshBadges();
}
window.addEventListener("hashchange", route);
async function refreshBadges() {
  if (!S.manager) return;
  try {
    const [a, r, t] = await Promise.all([mapi("/approvals"), mapi("/receiving"), mapi("/tasks/mine")]);
    const mine = t.tasks.filter((x) => !x.done).length;
    $("badgeTasks").hidden = !mine; $("badgeTasks").textContent = mine;
    const n = a.counts.schedule + a.counts.recipes + a.counts.countersign;
    $("badgeApprovals").hidden = !n; $("badgeApprovals").textContent = n;
    $("badgeReceiving").hidden = !r.open.length; $("badgeReceiving").textContent = r.open.length;
  } catch { /* fine */ }
}
setInterval(() => { if (S.manager && document.visibilityState === "visible") refreshBadges(); }, 60000);

view.addEventListener("click", (e) => {
  const b = e.target.closest("[data-pick], [data-back], [data-pin]");
  if (!b) return;
  if (b.dataset.pick) showPin(+b.dataset.pick);
  else if (b.hasAttribute("data-back") && !S.manager) showPicker();
  else if (b.dataset.pin) pinKey(b.dataset.pin);
});

export { openScanner, listenForWedge, SCAN_ICON, signedIn, showPicker, raw as raw0 };
export { toDate, units, S, mapi, post, put, del, fail, modal, confirmBox, numberPad, SCREENS, route, view, toast, fmt, dtShort, timeOf, dayLabel, dayShort, hhmm, qty, signed, todayIso, initial, TZ, CHECK_SVG, esc };
