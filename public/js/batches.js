// Batch tracking UI: batch list, New Batch form, and the checklist (built to work on a wall-mounted iPad).
import { api, esc, toast, TZ } from "./common.js";
import { ctx, isAdmin, stamp, utc, stageGroups } from "./recipe-view.js";
import { parseDuration, secondsLeft, timerStart, timerPause, timerResume, clock, timerState } from "./shared/stepTimer.js";
import { keepAwake, retryAwake, allowSleep } from "./wake-lock.js";
import { watchBtn } from "./shared/watch-video.js";

const POLL_MS = 15000;
const VESSELS = [["FV1", "Fermenter 1"], ["FV2", "Fermenter 2"], ["FV3", "Fermenter 3"], ["FV4", "Fermenter 4"], ["FV5", "Fermenter 5"], ["FV6", "Fermenter 6"], ["BT1", "Brite 1"], ["BT2", "Brite 2"], ["BT3", "Brite 3"]];
const NY = "America/New_York";

export const nyToday = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const clockTime = (at) => utc(at).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const dateLabel = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const pctOf = (done, total) => (total ? Math.round((done / total) * 100) : 0);

// ---------- brew iPad mode ----------
// On the brew iPad the same screens run against /api/kiosk/* (the signed-in brewer's own limited access).
// A 401 there means the brewer session ended (idle or reset). brew-kiosk.js locks the checklist in place
// and asks for a PIN on the next tap, instead of jumping back to the name picker.
let KIOSK = false;
let KUSER = null;
let KLOCKED = false;
export function setKiosk(on, user = null) { KIOSK = !!on; KUSER = user; document.body.classList.toggle("kiosk", KIOSK); if (!on) setKioskLocked(false); }
export function setKioskLocked(on) { KLOCKED = !!on; document.body.classList.toggle("kk-locked", KLOCKED); }
export const isKioskLocked = () => KLOCKED;
export const isKiosk = () => KIOSK;
const KIOSK_PATH = [[/^\/api\/recipes\?book=brewing$/, "/api/kiosk/recipes"], [/^\/api\/batch-ids\/next/, null], [/^\/api\/batches/, null]];
function call(path, opts) {
  if (!KIOSK) return api(path, opts);
  const hit = KIOSK_PATH.find(([re]) => re.test(path));
  if (!hit) throw new Error("Not available on the brew iPad.");
  return kioskFetch(hit[1] || path.replace(/^\/api\//, "/api/kiosk/"), opts);
}
export async function kioskFetch(path, { method = "GET", body } = {}) {
  const res = await fetch(path, { method, credentials: "same-origin", headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401) {
    const e = new Error(data.error || "Please sign in."); e.authLost = true;
    if (!KLOCKED) window.dispatchEvent(new CustomEvent("kiosk-auth-lost", { detail: e.message }));
    throw e;
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- cleanup between pages ----------
let live = null;
export function stopLive() {
  if (live) { live.abort.abort(); clearInterval(live.poll); clearInterval(live.tick); live = null; }
  document.body.classList.remove("bt-mode");
  if (!KIOSK) allowSleep();
}
function startLive() { stopLive(); live = { abort: new AbortController(), poll: null, tick: null }; return live; }

// ---------- sheets (confirmations, notes) ----------
function sheet(html) {
  const wrap = document.createElement("div");
  wrap.className = "sheet bt-sheet";
  wrap.innerHTML = `<button class="sheet-backdrop" type="button" aria-label="Close" data-close></button><div class="sheet-panel" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  return { el: wrap, close };
}
function confirmSheet({ title, body, yes, no = "Cancel", danger = false }) {
  return new Promise((resolve) => {
    const s = sheet(`<h2 class="sheet-title">${esc(title)}</h2><p class="bt-sheet-body">${esc(body)}</p>
      <div class="bt-sheet-actions"><button class="btn btn-outline bt-sheet-btn" type="button" data-close>${esc(no)}</button><button class="btn ${danger ? "btn-danger" : "btn-primary"} bt-sheet-btn" type="button" data-yes>${esc(yes)}</button></div>`);
    let answered = false;
    const done = (v) => { if (!answered) { answered = true; resolve(v); } };
    s.el.querySelector("[data-yes]").addEventListener("click", () => { done(true); s.close(); });
    s.el.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) done(false); });
  });
}

// ---------- batch list ----------
let listFilter = "active";
let pinState = null;   // this person's brew iPad PIN status (never the PIN itself)
function pinCard() {
  if (KIOSK || !pinState || !pinState.eligible) return "";
  return `<section class="card bt-pin"><div class="card-header"><div><h2 class="card-title">Your brew iPad PIN</h2><p class="card-subtitle">${pinState.has_pin ? `Your PIN is set (last changed ${esc(stamp(pinState.set_at))}). Use it with your name on the brew iPad.` : "Set a 4 to 6 digit PIN. On the brew iPad you pick your name and type it to start or work a batch."} Only you can set it. Managers can't see it, only reset it.</p></div></div>
    <form class="bt-pin-form" novalidate><label class="filter-field"><span>${pinState.has_pin ? "New PIN" : "PIN"}</span><input class="input-control" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" placeholder="4 to 6 digits" /></label>
      <label class="filter-field"><span>Type it again</span><input class="input-control" name="pin2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" /></label>
      <button class="btn btn-primary" type="submit">${pinState.has_pin ? "Change PIN" : "Save PIN"}</button>${pinState.has_pin ? `<button class="btn btn-outline" type="button" data-pin-remove>Remove my PIN</button>` : ""}</form>
    <p class="error-text" data-pin-error hidden></p></section>`;
}
export async function renderBatchList(view) {
  const l = startLive();
  if (!KIOSK) { try { pinState = await call("/api/me/brew-pin"); } catch { pinState = null; } }
  let current = [];
  const draw = (batches) => {
    current = batches;
    const shown = batches.filter((b) => listFilter === "all" || b.status === listFilter);
    const counts = { active: batches.filter((b) => b.status === "active").length, complete: batches.filter((b) => b.status === "complete").length };
    view.innerHTML = `
      <div class="rb-head"><div><h2 class="rb-title">${KIOSK ? `Hi, ${esc(KUSER ? KUSER.name.split(" ")[0] : "brewer")}` : "Batches"}</h2><p class="rb-lead">${KIOSK ? "Tap a batch to carry on with its checklist, or start a new one." : "Every brew from the first cleaning step to the last. Tap a batch to open its checklist. This list refreshes by itself."}</p></div>
        <a class="btn btn-primary bt-newbtn" href="#newbatch">+ New Batch</a></div>
      <div class="rb-filters"><div class="segmented" role="group" aria-label="Show">${[["active", `In progress (${counts.active})`], ["complete", `Completed (${counts.complete})`], ["all", "All"]].map(([k, t]) => `<button type="button" class="seg-btn${k === listFilter ? " active" : ""}" data-filter="${k}">${t}</button>`).join("")}</div></div>
      <div class="bt-cards">${shown.map(cardHtml).join("") || `<div class="empty-state"><strong>${listFilter === "complete" ? "No finished batches yet" : "No batches in progress"}</strong>Tap <b>New Batch</b> to start one.</div>`}</div>
      ${pinCard()}
      ${KIOSK ? "" : `<details class="rb-equipment bt-ipad"><summary>Set up the brew-system iPad</summary><div class="rb-equip-grid"><div><ul>
        <li>A manager pairs the iPad as a <b>Brew iPad</b> in the back office, then opens the pairing link on the iPad. It lands on a screen with only your name tiles and the checklist.</li>
        <li>Tap Share, then <b>Add to Home Screen</b>. It opens full screen from then on.</li>
        <li>The screen stays on while a checklist is open. In Settings, set Auto-Lock to Never if you want it on all day.</li>
        <li>Turn on Guided Access (Settings, Accessibility) to lock the iPad to this app.</li></ul></div></div></details>`}`;
  };
  let last = "";
  const load = async () => {
    const r = await call("/api/batches");
    if (live !== l) return;   // this list was replaced (for example by a checklist): don't draw over it
    const j = JSON.stringify(r.batches);
    const a = document.activeElement;
    if (j !== last && !(a && a.tagName === "INPUT" && view.contains(a))) { last = j; draw(r.batches); }   // don't rebuild the page while someone types a PIN
  };
  await load();
  if (live !== l) return;   // a second render started while this one was loading: leave no timer behind
  view.addEventListener("click", async (e) => {
    const f = e.target.closest("[data-filter]");
    if (f) { listFilter = f.dataset.filter; last = ""; load(); return; }
    if (e.target.closest("[data-pin-remove]")) {
      if (!(await confirmSheet({ title: "Remove your PIN?", body: "You won't be able to sign in on the brew iPad until you set a new one.", yes: "Remove it", danger: true }))) return;
      try { await call("/api/me/brew-pin", { method: "DELETE" }); pinState = await call("/api/me/brew-pin"); draw(current); toast("PIN removed."); } catch (ex) { toast(ex.message); }
    }
  }, { signal: l.abort.signal });
  view.addEventListener("submit", async (e) => {
    const form = e.target.closest(".bt-pin-form"); if (!form) return;
    e.preventDefault();
    const err = view.querySelector("[data-pin-error]"); err.hidden = true;
    if (form.pin.value !== form.pin2.value) { err.textContent = "The two PINs don't match."; err.hidden = false; return; }
    try { await call("/api/me/brew-pin", { method: "PUT", body: { pin: form.pin.value } }); pinState = await call("/api/me/brew-pin"); draw(current); toast("PIN saved. Use it on the brew iPad."); }
    catch (ex) { err.textContent = ex.message; err.hidden = false; }
  }, { signal: l.abort.signal });
  l.poll = setInterval(() => { load().catch(() => {}); }, POLL_MS);
}

function cardHtml(b) {
  const p = pctOf(b.done, b.total);
  return `<a class="bt-card${b.status === "complete" ? " is-complete" : ""}" href="#batch/${b.id}">
    <div class="bt-card-top"><strong class="bt-code">${esc(b.batch_code)}</strong>${b.status === "complete" ? `<span class="pill pill-ok">Complete</span>` : `<span class="pill pill-warn">In progress</span>`}</div>
    <h3>${esc(b.recipe_title)} <span class="rb-ver">v${b.version}</span></h3>
    <div class="rb-card-meta">${b.vessel ? esc(b.vessel) + " · " : ""}Brewed ${esc(dateLabel(b.brew_date))} · ${esc(b.brewers)}</div>
    <div class="bt-prog-line"><div class="rb-progress-bar"><i style="width:${p}%"></i></div><span>${b.done}/${b.total}</span></div>
    <div class="bt-now">${b.status === "complete" ? `Finished ${esc(stamp(b.completed_at))}` : b.current_step ? `Now: step ${b.current_step.n}, ${esc(b.current_step.title)}` : "All steps ticked. Ready to mark complete."}</div></a>`;
}

// ---------- New Batch form ----------
export async function renderNewBatch(view, preselect) {
  stopLive();
  const startedAt = new Date().toISOString();           // when the form was opened
  const today = nyToday();                              // the Eastern date at that moment
  const { recipes } = await call("/api/recipes?book=brewing");
  const byKind = [["beer", "Beer"], ["wine", "Wine & cider"]];
  const sel = recipes.find((r) => r.id === preselect);
  view.innerHTML = `
    <a class="rb-back" href="#batches">‹ Batches</a>
    <div class="rb-head"><div><h2 class="rb-title">New batch</h2><p class="rb-lead">Fill this in, then you get the step-by-step checklist.</p></div></div>
    <form class="card rb-form bt-form" novalidate>
      <div class="bt-idbox"><span>Batch ID</span><strong id="btNext">…</strong><em>Assigned automatically when you start. One count across every recipe.</em></div>
      <div class="rb-form-grid">
        <label class="filter-field span2"><span>Recipe</span><select class="input-control" name="recipe" required><option value="">Choose a recipe…</option>${byKind.map(([k, t]) => `<optgroup label="${t}">${recipes.filter((r) => r.kind === k).map((r) => `<option value="${r.id}"${sel && sel.id === r.id ? " selected" : ""}>${esc(r.title)} (v${r.version})</option>`).join("")}</optgroup>`).join("")}</select>
          <small class="rb-hint" id="btLock"></small></label>
        <label class="filter-field"><span>Brew date</span><input class="input-control" type="date" name="date" value="${today}" required />
          <small class="rb-hint">Today's date from when you opened this form. Change it if the brew is on another day.</small></label>
        ${KIOSK
          ? `<label class="filter-field"><span>Brewer</span><div class="bt-me">${esc(KUSER ? KUSER.name : "")} <em>(you, signed in)</em></div><input class="input-control" name="brewers" maxlength="100" placeholder="Anyone helping? Names, separated by commas" style="margin-top:8px" /><small class="rb-hint">Your name is recorded on the batch and on every step you check off.</small></label>`
          : `<label class="filter-field"><span>Brewer(s)</span><input class="input-control" name="brewers" maxlength="120" value="${esc(ctx.user ? ctx.user.name : "")}" /><small class="rb-hint">Separate names with commas.</small></label>`}
        <label class="filter-field"><span>Fermenter or tank</span><select class="input-control" name="vessel"><option value="">Not chosen yet</option>${VESSELS.map(([k, t]) => `<option value="${k}">${k} · ${t}</option>`).join("")}<option value="__other">Other…</option></select>
          <input class="input-control" name="vesselOther" maxlength="40" placeholder="Type the tank name" hidden style="margin-top:8px" />
          <small class="rb-hint">FV1 to FV6 and BT1 to BT3 follow the confirmed 12-tank layout. The names are placeholders; use Other for your own.</small></label>
        <label class="filter-field"><span>Notes (optional)</span><textarea class="input-control" name="notes" rows="3" maxlength="1000" placeholder="Anything worth knowing about this batch"></textarea></label>
      </div>
      <p class="error-text" data-error hidden></p>
      <div class="rb-form-actions"><a class="btn btn-outline" href="#batches">Cancel</a><button class="btn btn-primary bt-start" type="submit">Start batch</button></div>
    </form>`;
  const form = view.querySelector("form");
  const refreshId = async () => {
    try { view.querySelector("#btNext").textContent = (await call(`/api/batch-ids/next?brew_date=${encodeURIComponent(form.date.value)}`)).batch_code; } catch { view.querySelector("#btNext").textContent = "—"; }
  };
  const lock = () => {
    const r = recipes.find((x) => String(x.id) === form.recipe.value);
    view.querySelector("#btLock").textContent = r ? `This batch will follow v${r.version} (${r.preview.steps} steps), even if the recipe is edited later.` : "";
  };
  lock(); refreshId();
  form.date.addEventListener("change", refreshId);
  form.recipe.addEventListener("change", lock);
  form.vessel.addEventListener("change", () => { form.vesselOther.hidden = form.vessel.value !== "__other"; if (!form.vesselOther.hidden) form.vesselOther.focus(); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = form.querySelector("[data-error]"); err.hidden = true;
    if (!form.recipe.value) { err.textContent = "Choose a recipe."; err.hidden = false; return; }
    const btn = form.querySelector("[type=submit]"); btn.disabled = true;
    try {
      const vessel = form.vessel.value === "__other" ? form.vesselOther.value : form.vessel.value;
      const r = await call("/api/batches", { method: "POST", body: { recipe_id: +form.recipe.value, brew_date: form.date.value, form_started_at: startedAt, brewers: form.brewers.value, vessel, notes: form.notes.value } });
      toast(`Batch ${r.batch_code} started.`);
      location.hash = `#batch/${r.id}`;
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  });
}

// ---------- timers (stored on this device so a reload doesn't lose them) ----------
const tkey = (batchId, stepId) => `gc.timer.${batchId}.${stepId}`;
const loadTimer = (batchId, stepId) => { try { return JSON.parse(localStorage.getItem(tkey(batchId, stepId))); } catch { return null; } };
const saveTimer = (batchId, stepId, st) => { try { st ? localStorage.setItem(tkey(batchId, stepId), JSON.stringify(st)) : localStorage.removeItem(tkey(batchId, stepId)); } catch { /* private mode */ } };
let audio = null;
function beep() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.4, 0.8].forEach((t) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 880; g.gain.value = 0.3; o.connect(g); g.connect(audio.destination); o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.22); });
  } catch { /* no audio */ }
}

function timerHtml(S, step, big) {
  const mins = parseDuration(step.time);
  if (!mins) return "";
  const st = loadTimer(S.id, step.id);
  const state = timerState(st);
  const sec = st ? secondsLeft(st) : mins * 60;
  return `<div class="bt-timer${big ? " bt-timer-big" : ""} is-${state}" data-timer="${esc(step.id)}" data-mins="${mins}" data-state="${state}">
    <span class="bt-time">${clock(sec)}</span><span class="bt-timer-label">${state === "due" ? "Time's up" : state === "running" ? "Running" : state === "paused" ? "Paused" : `${mins} min timer`}</span>${timerButtons(state, step.id)}</div>`;
}
function timerButtons(state, id) {
  const b = (act, label, cls = "btn-outline") => `<button class="btn ${cls} bt-tbtn" type="button" data-act="${act}" data-step="${esc(id)}">${label}</button>`;
  if (state === "idle") return b("t-start", "Start timer", "btn-primary");
  if (state === "running") return b("t-pause", "Pause") + b("t-reset", "Reset");
  if (state === "paused") return b("t-resume", "Resume", "btn-primary") + b("t-reset", "Reset");
  return b("t-reset", "Clear", "btn-primary");
}

// ---------- the checklist ----------
export async function renderBatch(view, id) {
  const l = startLive();
  document.body.classList.add("bt-mode");
  const S = { id, b: null, last: "", draft: {}, busy: false, pending: false, wake: "", sync: { ok: true, at: new Date() } };
  S.b = await call(`/api/batches/${id}`);
  if (live !== l) return;   // another page took over while this one was loading
  S.last = JSON.stringify(S.b);

  const typing = () => { const a = document.activeElement; return a && view.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
  const paintChips = () => {
    const w = view.querySelector("#btWake"), s = view.querySelector("#btSync");
    if (w) { w.textContent = S.wake === "on" ? "☀ Screen stays on" : S.wake === "unsupported" ? "Screen may sleep" : "☀ Tap to keep screen on"; w.classList.toggle("is-off", S.wake !== "on"); }
    if (s) { s.textContent = S.sync.ok ? `● Live · ${S.sync.at.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", second: "2-digit" })}` : "○ Offline, retrying…"; s.classList.toggle("is-off", !S.sync.ok); }
  };

  const draw = () => {
    const b = S.b, total = b.total, done = b.done, p = pctOf(done, total);
    const active = b.status === "active";
    const cur = active && b.current_step ? b.steps[b.current_step.n - 1] : null;
    const dr = (cur && S.draft[cur.id]) || { reading: "", note: "" };
    const groups = stageGroups(b.steps);
    const curPanel = cur ? `
      <section class="bt-current" id="btCurrent">
        <div class="bt-cur-kicker">Next step · ${b.current_step.n} of ${total} · <b>${esc(cur.stage)}</b></div>
        <h2 class="bt-cur-title">${esc(cur.title)}</h2>
        ${cur.detail ? `<p class="bt-cur-detail">${esc(cur.detail)}</p>` : ""}
        ${watchBtn(cur.video, cur.title)}
        <div class="rb-chips bt-cur-chips">${cur.temp ? `<span class="rb-chip">${esc(cur.temp)}</span>` : ""}${cur.time ? `<span class="rb-chip">${esc(cur.time)}</span>` : ""}</div>
        ${timerHtml(S, cur, true)}
        <button class="bt-more-toggle" type="button" data-act="more">Note or reading</button>
        <div class="bt-cur-inputs">
          <label><span>Reading (optional)</span><input class="input-control" data-draft="reading" maxlength="40" inputmode="decimal" placeholder="e.g. 1.054 or 152°F" value="${esc(dr.reading)}" autocomplete="off" /></label>
          <label><span>Note (optional)</span><input class="input-control" data-draft="note" maxlength="300" placeholder="Anything to remember" value="${esc(dr.note)}" autocomplete="off" /></label>
        </div>
        <div class="bt-big-wrap"><button class="bt-big" type="button" data-act="tick-current" data-step="${esc(cur.id)}"><span class="bt-big-mark" aria-hidden="true"></span>Check off</button></div>
      </section>`
      : active ? `<section class="bt-current bt-current-done"><div class="bt-cur-kicker">Every step is ticked</div><h2 class="bt-cur-title">Ready to finish ${esc(b.batch_code)}</h2><p class="bt-cur-detail">Make sure the last clean is signed off, then mark the batch complete.</p><button class="bt-big bt-big-green" type="button" data-act="complete">Mark batch complete</button></section>`
      : `<section class="bt-current bt-current-done"><div class="bt-cur-kicker">Batch complete</div><h2 class="bt-cur-title">${esc(b.batch_code)} is finished</h2><p class="bt-cur-detail">Completed by ${esc(b.completed_by_name || "")} · ${esc(stamp(b.completed_at))}</p>${b.is_admin ? `<button class="btn btn-outline bt-reopen" type="button" data-act="reopen">Reopen this batch</button>` : ""}</section>`;

    const rows = groups.map((g, gi) => {
      const gd = g.steps.filter((s) => b.checks[s.id]).length;
      return `<section class="bt-stage"><h3 class="bt-stage-title"><span class="rb-stage-num">${gi + 1}</span>${esc(g.stage)}<span class="rb-stage-count${gd === g.steps.length ? " is-done" : ""}">${gd}/${g.steps.length}</span></h3>
        ${g.steps.map((s) => {
          const c = b.checks[s.id], isCur = cur && cur.id === s.id;
          return `<div class="bt-row${c ? " is-done" : ""}${isCur ? " is-current" : ""}">
            <button class="bt-box" type="button" data-act="row" data-step="${esc(s.id)}" aria-pressed="${!!c}" aria-label="${c ? "Checked" : "Check off"} step ${s.n}: ${esc(s.title)}"><span class="bt-tick"></span></button>
            <div class="bt-row-body"><div class="bt-row-title">${s.n}. ${esc(s.title)}</div>
              ${s.detail ? `<div class="bt-row-detail">${esc(s.detail)}</div>` : ""}
              ${isCur ? "" : watchBtn(s.video, s.title)}
              <div class="rb-chips">${s.temp ? `<span class="rb-chip">${esc(s.temp)}</span>` : ""}${s.time ? `<span class="rb-chip">${esc(s.time)}</span>` : ""}</div>
              ${!isCur && active ? timerHtml(S, s, false) : ""}
              ${c ? `<div class="bt-who">✓ ${esc(c.by)} · ${esc(clockTime(c.at))}${c.reading ? ` · <b>${esc(c.reading)}</b>` : ""}${c.note ? ` · “${esc(c.note)}”` : ""}</div>` : ""}
              ${c && active ? `<button class="bt-link" type="button" data-act="note" data-step="${esc(s.id)}">Edit note or reading</button>` : ""}
            </div></div>`;
        }).join("")}</section>`;
    }).join("");

    const adminLog = b.is_admin ? `
      <section class="card bt-admin"><div class="card-header"><div><h2 class="card-title">Who checked what</h2><p class="card-subtitle">Every tick with the person and time. Updates by itself.</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Time</th><th>Step</th><th>By</th><th>Reading</th><th>Note</th></tr></thead><tbody>
        ${Object.entries(b.checks).sort((a, z) => (a[1].at < z[1].at ? 1 : -1)).map(([sid, c]) => { const n = b.steps.findIndex((x) => x.id === sid); return `<tr><td>${esc(stamp(c.at))}</td><td>${n + 1}. ${esc(b.steps[n] ? b.steps[n].title : sid)}</td><td>${esc(c.by)}</td><td>${esc(c.reading || "")}</td><td>${esc(c.note || "")}</td></tr>`; }).join("") || `<tr><td colspan="5" class="muted">Nothing ticked yet.</td></tr>`}
        </tbody></table></div>
        <details class="bt-log"><summary>Full activity log (${b.log.length})</summary><ul>${b.log.map((x) => `<li><b>${esc(stamp(x.at))}</b> ${esc(x.actor_name || "")}: ${esc(x.action.replace("batch_", "").replace("_", " "))}. ${esc(x.detail || "")}</li>`).join("")}</ul></details>
      </section>` : "";

    view.innerHTML = `
      <header class="bt-bar">
        <a class="bt-back" href="#batches">‹ Batches</a>
        <div class="bt-id"><span class="bt-code">${esc(b.batch_code)}</span><span class="bt-sub">${esc(b.recipe_title)} · v${b.version}${b.vessel ? ` · ${esc(b.vessel)}` : ""} · ${esc(dateLabel(b.brew_date))}</span></div>
        <div class="bt-prog" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"><div class="bt-prog-bar"><i style="width:${p}%"></i></div><span class="bt-prog-text"><b>${done}</b> of ${total} · ${p}%</span></div>
        <div class="bt-status"><button class="bt-chip" id="btWake" type="button" data-act="wake"></button><span class="bt-chip" id="btSync"></span>${KIOSK ? `<button class="bt-chip bt-out" type="button" data-act="kiosk-out">${esc(KUSER ? KUSER.name.split(" ")[0] : "")} · Sign out / switch brewer</button>` : ""}</div>
        <div class="bt-timers" id="btTimers"></div>
      </header>
      ${b.current_version !== b.version ? `<div class="rb-banner">The recipe has a newer version (v${b.current_version}). This batch stays on v${b.version} so the checklist doesn't change under you.</div>` : ""}
      ${b.notes || b.brewers ? `<div class="bt-meta">Brewers: <b>${esc(b.brewers)}</b>${b.notes ? ` · Notes: ${esc(b.notes)}` : ""} · Form started ${esc(stamp(b.form_started_at))}</div>` : ""}
      <div class="bt-grid">${curPanel}<div class="bt-list">${rows}</div></div>
      ${adminLog}`;
    setBarH(); if (l.watchBar) l.watchBar(); paintChips(); paintTimers();
  };

  const setBarH = () => {
    const bar = view.querySelector(".bt-bar"), grid = view.querySelector(".bt-grid");
    if (bar) view.style.setProperty("--bt-bar-h", `${bar.offsetHeight}px`);
    if (grid) view.style.setProperty("--bt-panel-top", `${Math.round(grid.getBoundingClientRect().top + window.scrollY + parseFloat(getComputedStyle(grid).paddingTop))}px`);   // where the panel sits before it sticks, so its button is on screen at the top of the page too
  };
  window.addEventListener("resize", setBarH, { signal: l.abort.signal });
  if (window.ResizeObserver) { const ro = new ResizeObserver(() => setBarH()); const watchBar = () => { const bar = view.querySelector(".bt-bar"); if (bar) ro.observe(bar); }; l.abort.signal.addEventListener("abort", () => ro.disconnect()); l.watchBar = watchBar; }   // timers and chips change the bar's height after the first paint
  window.addEventListener("orientationchange", () => setTimeout(setBarH, 250), { signal: l.abort.signal });

  // ----- ticking -----
  const post = async (stepId, body) => {
    if (S.busy) return;
    S.busy = true;
    try {
      S.b = await call(`/api/batches/${id}/steps/${encodeURIComponent(stepId)}`, { method: "POST", body });
      S.last = JSON.stringify(S.b); delete S.draft[stepId]; draw();
    } catch (ex) { toast(ex.message); await refresh(true); }
    finally { S.busy = false; }
  };
  const stepOf = (sid) => S.b.steps.findIndex((s) => s.id === sid);

  view.addEventListener("input", (e) => {
    const f = e.target.closest("[data-draft]");
    if (!f || !S.b.current_step) return;
    const cur = S.b.steps[S.b.current_step.n - 1];
    S.draft[cur.id] = { ...(S.draft[cur.id] || { reading: "", note: "" }), [f.dataset.draft]: f.value };
  }, { signal: l.abort.signal });

  view.addEventListener("focusout", () => { setTimeout(() => { if (S.pending && !typing()) { S.pending = false; refresh(true); } }, 150); }, { signal: l.abort.signal });

  view.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-act]");
    if (!t) return;
    const act = t.dataset.act, sid = t.dataset.step, b = S.b;
    if (act === "wake") { retryAwake(); return; }
    if (act === "kiosk-out") { window.dispatchEvent(new CustomEvent("kiosk-signout")); return; }
    if (act === "more") { view.querySelector("#btCurrent").classList.toggle("is-open"); return; }
    if (act.startsWith("t-")) { timerAction(act, sid); return; }
    if (act === "tick-current") { const d = S.draft[sid] || {}; await post(sid, { done: true, reading: d.reading || "", note: d.note || "" }); return; }
    if (act === "complete") {
      if (await confirmSheet({ title: `Complete ${b.batch_code}?`, body: "This closes the checklist. A manager can reopen it.", yes: "Mark complete" })) {
        try { S.b = await call(`/api/batches/${id}/complete`, { method: "POST" }); S.last = JSON.stringify(S.b); draw(); toast("Batch complete."); } catch (ex) { toast(ex.message); }
      }
      return;
    }
    if (act === "reopen") { try { S.b = await call(`/api/batches/${id}/reopen`, { method: "POST" }); S.last = JSON.stringify(S.b); draw(); } catch (ex) { toast(ex.message); } return; }
    if (act === "note") { noteSheet(sid); return; }
    if (act === "row") {
      if (b.status !== "active") return;
      const n = stepOf(sid) + 1, step = b.steps[n - 1], c = b.checks[sid];
      if (c) {
        if (!c.can_undo) { toast(`Only ${c.by} or a manager can undo this step.`); return; }
        if (await confirmSheet({ title: `Undo step ${n}?`, body: `"${step.title}" was checked off by ${c.by} at ${clockTime(c.at)}. Undo it?`, yes: "Yes, undo it", no: "Keep it checked", danger: true })) await post(sid, { done: false });
      } else if (b.current_step && b.current_step.n === n) {
        const d = S.draft[sid] || {}; await post(sid, { done: true, reading: d.reading || "", note: d.note || "" });
      } else if (await confirmSheet({ title: `Check off step ${n}?`, body: `"${step.title}" isn't the next step (that's step ${b.current_step ? b.current_step.n : "-"}). Check it off anyway?`, yes: "Check it off" })) await post(sid, { done: true });
    }
  }, { signal: l.abort.signal });

  function noteSheet(sid) {
    const c = S.b.checks[sid], n = stepOf(sid) + 1;
    const s = sheet(`<h2 class="sheet-title">Step ${n}: note or reading</h2>
      <label class="filter-field"><span>Reading</span><input class="input-control" name="reading" maxlength="40" value="${esc(c.reading)}" placeholder="e.g. 1.012 or 66°F" autocomplete="off" /></label>
      <label class="filter-field" style="margin-top:10px"><span>Note</span><input class="input-control" name="note" maxlength="300" value="${esc(c.note)}" autocomplete="off" /></label>
      <div class="bt-sheet-actions"><button class="btn btn-outline bt-sheet-btn" type="button" data-close>Cancel</button><button class="btn btn-primary bt-sheet-btn" type="button" data-save>Save</button></div>`);
    s.el.querySelector("[data-save]").addEventListener("click", async () => {
      const reading = s.el.querySelector("[name=reading]").value, note = s.el.querySelector("[name=note]").value;
      s.close(); await post(sid, { reading, note });
    });
  }

  // ----- timers -----
  function timerAction(act, sid) {
    const step = S.b.steps[stepOf(sid)], mins = parseDuration(step.time), st = loadTimer(id, sid), now = Date.now();
    if (act === "t-start") { audio = audio || new (window.AudioContext || window.webkitAudioContext || function () {})(); if (audio && audio.resume) audio.resume(); saveTimer(id, sid, timerStart(mins * 60, now)); }
    else if (act === "t-pause" && st && st.endAt) saveTimer(id, sid, timerPause(st, now));
    else if (act === "t-resume" && st) saveTimer(id, sid, timerResume(st, now));
    else if (act === "t-reset") saveTimer(id, sid, null);
    paintTimers();
  }
  function paintTimers() {
    const now = Date.now();
    view.querySelectorAll("[data-timer]").forEach((el) => {
      const sid = el.dataset.timer, st = loadTimer(id, sid), state = timerState(st, now), mins = +el.dataset.mins;
      if (st && state === "due" && !st.fired) { saveTimer(id, sid, { ...st, fired: true }); beep(); const s = S.b.steps[stepOf(sid)]; toast(`Timer done: ${s.title}`); }
      el.querySelector(".bt-time").textContent = clock(st ? secondsLeft(st, now) : mins * 60);
      if (el.dataset.state !== state) {
        el.dataset.state = state; el.className = el.className.replace(/\bis-\w+/g, "").trim() + ` is-${state}`;
        el.querySelector(".bt-timer-label").textContent = state === "due" ? "Time's up" : state === "running" ? "Running" : state === "paused" ? "Paused" : `${mins} min timer`;
        el.querySelectorAll(".bt-tbtn").forEach((x) => x.remove());
        el.insertAdjacentHTML("beforeend", timerButtons(state, sid));
      }
    });
    const bar = view.querySelector("#btTimers");
    if (bar) {
      bar.innerHTML = S.b.steps.map((s) => { const st = loadTimer(id, s.id), state = timerState(st, now); return st && (state === "running" || state === "due") ? `<span class="bt-chip bt-chip-timer is-${state}">⏱ ${esc(s.title.length > 26 ? s.title.slice(0, 25) + "…" : s.title)} <b>${clock(secondsLeft(st, now))}</b></span>` : ""; }).join("");
    }
  }

  // ----- live refresh -----
  async function refresh(force = false) {
    try {
      const nb = await call(`/api/batches/${id}`);
      S.sync = { ok: true, at: new Date() };
      const j = JSON.stringify(nb);
      if (j !== S.last) {
        if (!force && typing()) { S.pending = true; } else { S.b = nb; S.last = j; draw(); }
      }
    } catch { S.sync = { ok: false, at: new Date() }; }
    paintChips();
  }
  draw();
  keepAwake((w) => { S.wake = w; paintChips(); });   // (idempotent; on the brew iPad the shell already holds it)
  l.poll = setInterval(() => { if (!S.busy) refresh(); }, POLL_MS);
  l.tick = setInterval(paintTimers, 1000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); }, { signal: l.abort.signal });
}

/** Used by the brew iPad shell while nobody is signed in: sounds the alarm for a step timer that ran out. Returns how many just finished. */
export function alarmDueTimers() {
  let n = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith("gc.timer.")) continue;
      const st = JSON.parse(localStorage.getItem(k));
      if (st && timerState(st) === "due" && !st.fired) { localStorage.setItem(k, JSON.stringify({ ...st, fired: true })); n++; }
    }
  } catch { /* storage unavailable */ }
  if (n) beep();
  return n;
}
export function primeAudio() { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.resume) audio.resume(); } catch { /* none */ } }
