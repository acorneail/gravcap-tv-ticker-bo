// The Brew iPad: pick your name, enter your personal PIN, work the batch checklist. Nothing else.
// Everything the brewer can reach is under /api/kiosk. After 10 minutes without a tap the checklist
// stays on screen (timers keep running) and the next button asks for a name and PIN.
import { esc } from "./common.js";
import { setKiosk, setKioskLocked, kioskFetch, stopLive, renderBatchList, renderNewBatch, renderBatch, alarmDueTimers, primeAudio } from "./batches.js";
import { keepAwake, retryAwake } from "./wake-lock.js";

const IDLE_MS = 10 * 60 * 1000, WARN_MS = 60 * 1000, PING_MS = 60 * 1000;
const view = document.getElementById("view"), bar = document.getElementById("kBar");
const S = { brewer: null, lastTap: Date.now(), lastPing: 0, note: "", timerNote: false, pin: "", pickId: null, brewers: [], locked: false, overlay: false, pending: null };

const $ = (id) => document.getElementById(id);
async function plain(path, opts = {}) {   // device-level calls: a 401 here means "this iPad isn't paired", not "signed out"
  const res = await fetch(path, { method: opts.method || "GET", credentials: "same-origin", headers: opts.body !== undefined ? { "content-type": "application/json" } : {}, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  let data = {}; try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

function hideLockChrome() {
  const ov = $("kLockOverlay"), ban = $("kLockBanner");
  if (ov) ov.hidden = true;
  if (ban) ban.hidden = true;
  S.overlay = false; S.pending = null; S.locked = false;
  setKioskLocked(false);
}

// ---------- screens ----------
function unpaired() {
  stopLive(); S.brewer = null; hideLockChrome(); bar.hidden = true; setKiosk(false); document.body.classList.remove("bt-mode");
  view.innerHTML = `<div class="kk-center"><img class="kk-logo" src="/assets/gravcap-logo.png" alt="" width="206" height="240" />
    <h1>This iPad isn't set up yet</h1><p>A manager needs to pair it as a Brew iPad from the back office. Once it's paired, this screen opens straight to the brewer list.</p>
    <button class="btn btn-primary kk-big-btn" type="button" id="kRetry">Try again</button></div>`;
  $("kRetry").addEventListener("click", () => showPicker());
}

function authRoot(overlay) { return overlay ? $("kLockPanel") : view; }

async function fillPicker(root, { message = "", timerNote = false, overlay = false } = {}) {
  const r = await plain("/api/kiosk/brewers");
  if (r.status === 401) { if (!overlay) unpaired(r.data.error); else root.innerHTML = `<div class="kk-pin"><h1>This iPad isn't set up</h1><p class="kk-lead">${esc(r.data.error || "Ask a manager to pair it.")}</p></div>`; return; }
  if (r.status !== 200) {
    root.innerHTML = `<div class="kk-center"><h1>Can't reach the server</h1><p>Check the Wi-Fi. This screen retries by itself.</p></div>`;
    setTimeout(() => { if (overlay ? S.overlay : !S.brewer) fillPicker(root, { message, timerNote, overlay }); }, 5000);
    return;
  }
  S.brewers = r.data.brewers;
  root.innerHTML = `<div class="kk-picker">
    <div class="kk-head"><img class="kk-logo-sm" src="/assets/gravcap-logo.png" alt="" width="206" height="240" /><div><span class="kk-kicker">GRAVCAP BREWING · BREW IPAD</span><h1>${overlay ? "Who's continuing?" : "Who's brewing?"}</h1></div></div>
    ${message ? `<div class="kk-note">${esc(message)}</div>` : ""}
    ${timerNote ? `<div class="kk-note kk-alarm">⏱ A step timer ran out. Sign in and open your batch to see which one.</div>` : ""}
    <div class="kk-names">${S.brewers.map((b) => `<button class="kk-name" type="button" data-id="${b.id}"><span class="kk-avatar" aria-hidden="true">${esc(b.name.trim().charAt(0).toUpperCase())}</span><span class="kk-name-text">${esc(b.name)}${b.has_pin ? "" : `<em>Set your PIN first</em>`}</span></button>`).join("") || `<div class="empty-state"><strong>No brewers yet</strong>A manager adds people to the Brewer group in the back office.</div>`}</div>
    <p class="kk-foot">${overlay ? "Pick your name, then enter your PIN. The person who signs in is recorded on the next step." : "Pick your name, then enter your PIN. Your name goes on every step you check off."}</p>
    ${overlay ? `<button class="btn btn-outline kk-big-btn" type="button" id="kLockCancel">Keep watching · stay locked</button>` : ""}</div>`;
  root.querySelector(".kk-names").addEventListener("click", (e) => { const b = e.target.closest("[data-id]"); if (b) fillPin(root, +b.dataset.id, "", { overlay }); });
  const cancel = root.querySelector("#kLockCancel");
  if (cancel) cancel.addEventListener("click", () => hideOverlayOnly());
}

function fillPin(root, id, err = "", { overlay = false } = {}) {
  const b = S.brewers.find((x) => x.id === id); if (!b) return fillPicker(root, { overlay });
  S.pickId = id; S.pin = "";
  if (!b.has_pin) {
    root.innerHTML = `<div class="kk-pin"><h1>Hi ${esc(b.name.split(" ")[0])}</h1><p class="kk-lead">You haven't set a PIN yet. On your phone or a computer, sign in to the back office, open <b>Recipe Books</b>, then <b>Batches</b>, and use <b>Your brew iPad PIN</b>. It takes a few seconds, and then you can sign in here.</p>
      <button class="btn btn-outline kk-big-btn" type="button" id="kBack">‹ Back to names</button>
      ${overlay ? `<button class="btn btn-outline kk-big-btn" type="button" id="kLockCancel">Keep watching · stay locked</button>` : ""}</div>`;
    $("kBack").addEventListener("click", () => { S.pickId = null; fillPicker(root, { overlay }); });
    const cancel = $("kLockCancel"); if (cancel) cancel.addEventListener("click", () => hideOverlayOnly());
    return;
  }
  root.innerHTML = `<div class="kk-pin">
    <button class="kk-linkback" type="button" id="kBack">‹ Not ${esc(b.name.split(" ")[0])}? Back to names</button>
    <span class="kk-avatar kk-avatar-lg" aria-hidden="true">${esc(b.name.trim().charAt(0).toUpperCase())}</span>
    <h1>${esc(b.name)}</h1><p class="kk-lead">Enter your PIN</p>
    <div class="kk-dots" id="kDots" aria-live="polite" aria-label="PIN digits entered"></div>
    <p class="kk-err" id="kErr" role="alert" ${err ? "" : "hidden"}>${esc(err)}</p>
    <div class="kk-pad" role="group" aria-label="PIN keypad">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" class="kk-key" data-k="${n}">${n}</button>`).join("")}
      <button type="button" class="kk-key kk-key-fn" data-k="back" aria-label="Delete last digit">⌫</button>
      <button type="button" class="kk-key" data-k="0">0</button>
      <button type="button" class="kk-key kk-key-go" data-k="go" id="kGo" disabled>Sign in</button>
    </div>
    ${overlay ? `<button class="btn btn-outline kk-big-btn" type="button" id="kLockCancel">Keep watching · stay locked</button>` : ""}</div>`;
  $("kBack").addEventListener("click", () => { S.pickId = null; fillPicker(root, { overlay }); });
  root.querySelector(".kk-pad").addEventListener("click", (e) => { const k = e.target.closest("[data-k]"); if (k) press(k.dataset.k); });
  const cancel = $("kLockCancel"); if (cancel) cancel.addEventListener("click", () => hideOverlayOnly());
  paintDots();
}

async function showPicker(message = "") {
  stopLive(); S.brewer = null; S.pin = ""; S.pickId = null; hideLockChrome(); setKiosk(false); bar.hidden = true; document.body.classList.remove("bt-mode");
  if (message) S.note = message;
  const note = S.note, timer = S.timerNote; S.note = ""; S.timerNote = false;
  await fillPicker(view, { message: note, timerNote: timer, overlay: false });
}
function showPin(id, err = "") { fillPin(view, id, err, { overlay: false }); }
function paintDots() {
  const d = $("kDots"), go = $("kGo"); if (!d) return;
  d.innerHTML = Array.from({ length: Math.max(4, S.pin.length) }, (_, i) => `<i class="${i < S.pin.length ? "on" : ""}"></i>`).join("");
  if (go) go.disabled = S.pin.length < 4;
}
let signing = false;
function press(k) {
  if (signing || S.pickId === null) return;
  const e = $("kErr"); if (e) e.hidden = true;
  if (k === "back") S.pin = S.pin.slice(0, -1);
  else if (k === "go") { if (S.pin.length >= 4) return submitPin(); }
  else if (/^\d$/.test(k) && S.pin.length < 6) S.pin += k;
  paintDots();
}
document.addEventListener("keydown", (e) => {   // a connected keyboard works too
  if (S.pickId === null) return;
  if (S.brewer && !S.overlay) return;
  if (/^\d$/.test(e.key)) press(e.key); else if (e.key === "Backspace") press("back"); else if (e.key === "Enter") press("go");
});
async function submitPin() {
  signing = true; const id = S.pickId, pin = S.pin, overlay = S.overlay;
  const go = $("kGo"); if (go) { go.disabled = true; go.textContent = "Checking…"; }
  try {
    const r = await plain("/api/kiosk/sign-in", { method: "POST", body: { user_id: id, pin } });
    if (r.status === 200) { if (overlay) unlockAndResume(r.data.brewer); else signedIn(r.data.brewer); return; }
    if (r.status === 401 && /set up as a Brew iPad/.test(r.data.error || "")) return unpaired(r.data.error);
    S.pin = ""; fillPin(authRoot(overlay), id, r.data.error || "That didn't work. Try again.", { overlay });
    const pad = authRoot(overlay).querySelector(".kk-pin"); if (pad) { pad.classList.add("shake"); setTimeout(() => pad.classList.remove("shake"), 500); }
  } finally { signing = false; }
}

// ---------- signed in ----------
function signedIn(brewer) {
  S.brewer = brewer; S.pin = ""; S.pickId = null; S.lastTap = Date.now(); S.lastPing = Date.now(); S.timerNote = false;
  hideLockChrome();
  setKiosk(true, brewer); primeAudio();
  $("kName").textContent = brewer.name; bar.hidden = false;
  if (!/^#(batches|newbatch|batch\/\d+)$/.test(location.hash)) { location.hash = "#batches"; return; }   // the hashchange event draws the page, so don't draw it twice
  route();
}
async function route() {
  if (!S.brewer || S.locked) return;
  const [r, a] = location.hash.replace(/^#/, "").split("/");
  window.scrollTo(0, 0); stopLive();
  document.body.classList.remove("bt-mode");
  view.innerHTML = `<p class="muted kk-loading">Loading…</p>`;
  try {
    if (r === "newbatch") await renderNewBatch(view, +a || null);
    else if (r === "batch" && +a) await renderBatch(view, +a);
    else await renderBatchList(view);
  } catch (e) { if (!e.authLost) view.innerHTML = `<div class="empty-state"><strong>Couldn't load that</strong>${esc(e.message)}<br><a class="btn btn-primary" href="#batches" style="margin-top:12px">Back to batches</a></div>`; }
}
window.addEventListener("hashchange", route);

async function signOut(reason, message) {
  const was = S.brewer; S.brewer = null; hideLockChrome();
  try { await plain("/api/kiosk/sign-out", { method: "POST", body: { reason } }); } catch { /* the server also expires it */ }
  if (was) showPicker(message);
}
window.addEventListener("kiosk-signout", () => signOut("manual", "Signed out. Any batch you started is still in progress."));
window.addEventListener("kiosk-auth-lost", (e) => {
  if (S.locked) return;
  if (S.brewer) { lockScreen(); return; }
  showPicker(e.detail || "Pick your name to sign in.");
});
$("kOut").addEventListener("click", () => { if (S.locked) return; signOut("manual", "Signed out. Any batch you started is still in progress."); });

// ---------- idle lock: keep the checklist up, ask for a PIN on the next tap ----------
function isSignOutControl(el) {
  if (!el || !el.closest) return false;
  return !!(el.id === "kOut" || el.classList.contains("kk-out") || el.classList.contains("bt-out") || (el.dataset && el.dataset.act === "kiosk-out") || el.closest("[data-act=kiosk-out], #kOut, .bt-out, .kk-out"));
}
function lockScreen() {
  if (S.locked || !S.brewer) return;
  S.locked = true; S.overlay = false; S.pending = null;
  setKioskLocked(true);
  $("kIdle").hidden = true;
  const ban = $("kLockBanner"); if (ban) ban.hidden = false;
  plain("/api/kiosk/sign-out", { method: "POST", body: { reason: "idle" } }).catch(() => {});
}
function hideOverlayOnly() {
  const ov = $("kLockOverlay"); if (ov) ov.hidden = true;
  S.overlay = false; S.pending = null; S.pin = ""; S.pickId = null;
}
function showLockOverlay(el) {
  S.overlay = true; S.pending = el ? { el } : null; S.pin = ""; S.pickId = null;
  const ov = $("kLockOverlay"), panel = $("kLockPanel");
  if (!ov || !panel) return;
  ov.hidden = false;
  fillPicker(panel, { overlay: true, message: "Enter your PIN to keep going. The person who signs in is recorded on the next step." });
}
function unlockAndResume(brewer) {
  const pending = S.pending;
  const ov = $("kLockOverlay"), ban = $("kLockBanner");
  if (ov) ov.hidden = true; if (ban) ban.hidden = true;
  S.locked = false; S.overlay = false; S.pending = null; S.pin = ""; S.pickId = null;
  S.brewer = brewer; S.lastTap = Date.now(); S.lastPing = Date.now(); S.timerNote = false;
  setKioskLocked(false); setKiosk(true, brewer); primeAudio();
  $("kName").textContent = brewer.name; bar.hidden = false;
  // Sign out / switch was only a request to unlock as (possibly) a new brewer — stay on this screen.
  if (pending && pending.el && document.body.contains(pending.el) && !isSignOutControl(pending.el)) {
    queueMicrotask(() => pending.el.click());
  }
}

const tap = () => { if (!S.locked) { S.lastTap = Date.now(); if (!$("kIdle").hidden) $("kIdle").hidden = true; } };
["pointerdown", "keydown", "touchstart"].forEach((t) => document.addEventListener(t, tap, { passive: true, capture: true }));
document.addEventListener("pointerdown", () => retryAwake(), { passive: true });
document.addEventListener("click", (e) => {
  if (!S.locked || S.overlay) return;
  if (e.target.closest("#kLockOverlay, #kLockBanner, #kIdle, #toast")) return;
  const act = e.target.closest("button, a[href], input, select, textarea, [data-act], [data-close], [data-yes], [data-save], [data-timer]");
  if (!act) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
  showLockOverlay(act);
}, true);
setInterval(() => {
  if (alarmDueTimers() && !S.brewer && !S.locked) { S.timerNote = true; showPicker(); }
  if (S.locked || !S.brewer) return;
  const idle = Date.now() - S.lastTap;
  if (idle >= IDLE_MS) { $("kIdle").hidden = true; lockScreen(); return; }
  const left = IDLE_MS - idle;
  if (left <= WARN_MS) { $("kIdle").hidden = false; const s = Math.ceil(left / 1000); $("kLeft").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
  if (S.lastTap > S.lastPing && Date.now() - S.lastPing >= PING_MS) { S.lastPing = Date.now(); kioskFetch("/api/kiosk/ping", { method: "POST", body: {} }).catch(() => {}); }
}, 1000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !S.brewer && !S.locked && S.pickId === null) showPicker(); });

// ---------- start ----------
keepAwake(() => {});
(async () => {
  const me = await plain("/api/kiosk/me");
  if (me.status === 401) return unpaired(me.data.error);
  if (me.status === 200 && me.data.brewer) return signedIn(me.data.brewer);   // reloaded while signed in
  showPicker();
})();
