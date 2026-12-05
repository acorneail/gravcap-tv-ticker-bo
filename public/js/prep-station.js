// Prep Station iPad: today's prep list, step-by-step checklists with an optional how-to video on each step (opens only when tapped, play only),
// cooling log, scale checks, yield, and labels with the batch barcode. Recipes and videos are edited by the owner in the
// back office (Prep Recipes); nothing on this screen changes them.
import { kapi, esc, kToast, startWake, clockText, CHECK_SVG } from "./kiosk-common.js";
import { openVideo, PLAY_ICON } from "./shared/step-video.js";
import { code128Svg } from "./shared/code128.js";
import { openScanner, listenForWedge } from "./shared/scanner.js";

const view = document.getElementById("view");
const toastEl = document.getElementById("toast");
const toast = (m, a) => kToast(toastEl, m, a);
const TZ = "America/Detroit";
const toDate = (iso) => new Date(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(String(iso)) ? String(iso).replace(" ", "T") + "Z" : iso);   // SQLite times are UTC
const fmt = (iso, o) => toDate(iso).toLocaleString("en-US", { timeZone: TZ, ...o });
const dt = (iso) => fmt(iso, { weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
let people = [], who = null, today = null, items = null, batch = null, adhocReasons = {};
const WHO_KEY = "gc_prep_who";
const WHO_MS = 30 * 60 * 1000;   // the picked name is forgotten after 30 idle minutes (shared iPad)
let lastTouch = Date.now();
document.addEventListener("pointerdown", () => { lastTouch = Date.now(); }, { passive: true });
setInterval(() => { if (who && Date.now() - lastTouch > WHO_MS) { setWho(null); showToday(); } }, 30000);
setInterval(() => { document.getElementById("clock").textContent = clockText(); }, 10000);
document.getElementById("clock").textContent = clockText();
startWake(document.getElementById("wakeChip"));

function setWho(p) {
  who = p;
  document.getElementById("whoName").textContent = p ? `${p.name} (${p.initials})` : "tap your name";
  if (p) sessionStorage.setItem(WHO_KEY, JSON.stringify(p)); else sessionStorage.removeItem(WHO_KEY);
}
const whoBody = (extra = {}) => ({ person_id: who.id, initials: who.initials, ...extra });
async function needWho() { if (who) return true; await pickWho(); return !!who; }

function pickWho(refreshHome = false) {
  return new Promise((resolve) => {
    const dlg = document.createElement("div");
    dlg.className = "st-modal";
    dlg.innerHTML = `<div class="st-modal-box"><h2>Who's prepping?</h2><p class="st-dim">Your name and initials go on the labels and the batch record.</p>
      <div class="st-people">${people.map((p) => `<button type="button" class="k-btn" data-p="${p.id}">${esc(p.name)}</button>`).join("") || `<p class="st-dim">No cooks yet. The owner adds people to the Cook group in the back office.</p>`}</div>
      <div class="st-ini" hidden><label>Initials for the label <input class="st-input" maxlength="4" data-ini autocapitalize="characters" /></label><button class="k-btn primary" type="button" data-ok>That's me</button></div>
      <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button></div></div>`;
    document.body.appendChild(dlg);
    let chosen = null;
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.p) { chosen = people.find((p) => p.id === +b.dataset.p); dlg.querySelectorAll("[data-p]").forEach((x) => x.classList.toggle("primary", x === b)); dlg.querySelector(".st-ini").hidden = false; dlg.querySelector("[data-ini]").value = chosen.initials; }
      if (b.hasAttribute("data-ok") && chosen) { const ini = dlg.querySelector("[data-ini]").value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4) || chosen.initials; setWho({ ...chosen, initials: ini }); dlg.remove(); resolve(); if (refreshHome === true && !batch) showToday(); }
      if (b.hasAttribute("data-x")) { dlg.remove(); resolve(); }
    });
  });
}

async function boot() {
  const me = await kapi("/api/pstation/me");
  people = me.people;
  try { const saved = JSON.parse(sessionStorage.getItem(WHO_KEY) || "null"); if (saved && people.some((p) => p.id === saved.id)) setWho(saved); } catch { /* none */ }
  document.getElementById("whoBtn").addEventListener("click", () => pickWho(true));
  document.getElementById("todayBtn").addEventListener("click", showToday);
  document.getElementById("adhocBtn").addEventListener("click", adhoc);
  document.getElementById("scanBtn").addEventListener("click", () => openScanner({ title: "Scan a food label", hint: "Hold the label's barcode inside the box.", onCode: lookUpLabel }));
  listenForWedge((code) => lookUpLabel(code).catch((e) => toast(e.message)));
  await showToday();
}

// ---------------- today's list ----------------
async function showToday() {
  batch = null;
  let mine = null;
  [today, items, mine] = await Promise.all([kapi("/api/pstation/today"), kapi("/api/pstation/items"), who ? kapi(`/api/pstation/tasks?person_id=${who.id}`).catch(() => null) : null]);
  adhocReasons = items.adhoc_reasons || {};
  const byCat = {};
  for (const it of today.items) (byCat[it.category] ||= []).push(it);
  view.innerHTML = `
    ${tasksPanel(mine)}
    ${today.running.length ? `<section><h2 class="st-h">In progress</h2><div class="st-grid">${today.running.map((b) => `
      <button type="button" class="st-card is-running" data-batch="${b.id}"><b>${esc(b.item_name)}</b><span>Started ${esc(dt(b.started_at))} by ${esc(b.started_by_name || b.started_by)}</span>
      <span class="st-prog">${Object.keys(b.step_checks).length} of ${b.recipe.steps.length} steps</span></button>`).join("")}</div></section>` : ""}
    ${Object.entries(byCat).map(([c, list]) => `<section><h2 class="st-h">${esc(c)}</h2><div class="st-grid">${list.map((it) => `
      <button type="button" class="st-card${it.need > 0 ? " is-need" : ""}" data-item="${it.id}">
        <b>${esc(it.name)}</b>
        <span>On hand ${esc(it.on_hand)} of ${esc(it.par)} ${esc(it.yield_unit || "")}${it.need > 0 ? ` · <em>make ${esc(it.need)}</em>` : " · stocked"}</span>
        <span class="st-tags">${it.step_count} steps${it.expired_batches ? ` · <i class="bad">${it.expired_batches} past use-by</i>` : ""}${it.soon_batches ? ` · <i class="warn">${it.soon_batches} expire soon</i>` : ""}${it.running ? ` · ${it.running} in progress` : ""}</span>
      </button>`).join("")}</div></section>`).join("")}`;
}

// ---------------- the picked cook's assigned tasks (from the owner or a manager) ----------------
const KIND = { prep: "Prep", side: "Side work", count: "Count" };
function tasksPanel(mine) {
  if (!who) return `<section class="pt-tasks pt-none"><b>Assigned tasks</b><span>Tap your name at the top to see what the manager gave you today.</span></section>`;
  if (!mine) return "";
  const list = mine.tasks.filter((t) => t.kind !== "count");
  const open = list.filter((t) => !t.done).length;
  return `<section class="pt-tasks"><div class="pt-tasks-h"><h2 class="st-h">${esc(who.name)}'s tasks today</h2><span>${list.length ? `${list.length - open} of ${list.length} done` : ""}</span></div>
    ${list.length ? `<ul>${list.map((t) => `<li class="pt-task is-${t.status}">
      <span class="pt-kind k-${t.kind}">${KIND[t.kind]}</span>
      <div class="pt-main"><b>${esc(t.title)}</b><span>${esc(t.shift_label)}${t.repeat !== "none" ? ` · ${esc(t.repeat_label)}` : ""}${t.detail ? ` · “${esc(t.detail)}”` : ""} · from ${esc(t.assigned_by)}</span>
        ${t.done ? `<span class="pt-done">✓ ${esc(t.done_by)} · ${esc(fmt(t.done_at, { hour: "numeric", minute: "2-digit" }))}${t.how && /batch/.test(t.how) ? ` · ${esc(t.how)}` : ""}</span>` : t.status === "overdue" ? `<span class="pt-late">Overdue (was due ${esc(t.due_date)})</span>` : ""}</div>
      <div class="pt-act">${t.done ? (/batch/.test(t.how || "") ? "" : `<button type="button" class="k-btn" data-tundo="${t.id}" data-date="${t.for_date}">Undo</button>`)
        : `${t.kind === "prep" && t.prep_item_id ? `<button type="button" class="k-btn" data-item="${t.prep_item_id}">Open recipe</button>` : ""}<button type="button" class="k-btn primary pt-check" data-tdone="${t.id}" data-date="${t.for_date}">✓ Done</button>`}</div>
    </li>`).join("")}</ul>` : `<p class="st-dim">Nothing assigned to you today.</p>`}</section>`;
}

view.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  try {
    if (b.dataset.tdone || b.dataset.tundo) {
      if (!(await needWho())) return;
      await kapi(`/api/pstation/tasks/${b.dataset.tdone || b.dataset.tundo}/done`, { method: "POST", body: { person_id: who.id, for_date: b.dataset.date, undo: !!b.dataset.tundo } });
      if (b.dataset.tdone) toast("Checked off with your name and the time.");
      return showToday();
    }
    if (b.dataset.item) return previewItem(+b.dataset.item);
    if (b.dataset.batch) { batch = await kapi(`/api/pstation/batches/${b.dataset.batch}`); drawBatch(); return window.scrollTo(0, 0); }
    if (b.dataset.video !== undefined) { if (e.isTrusted) playStep(+b.dataset.video); return; }   // videos open only from a real tap, never by themselves
    if (b.hasAttribute("data-start")) { if (!(await needWho())) return; batch = await kapi("/api/pstation/batches", { method: "POST", body: whoBody({ item_id: +b.dataset.start }) }); drawBatch(); return window.scrollTo(0, 0); }
    if (b.hasAttribute("data-back")) return showToday();
    if (!batch) return;
    if (b.dataset.check !== undefined) { if (!(await needWho())) return; return step(+b.dataset.check, {}); }
    if (b.dataset.uncheck !== undefined) { if (!(await needWho())) return; batch = await kapi(`/api/pstation/batches/${batch.id}/steps/${b.dataset.uncheck}`, { method: "POST", body: whoBody({ undo: true }) }); return drawBatch(); }
    if (b.hasAttribute("data-temp")) { if (!(await needWho())) return; const t = view.querySelector("[data-tempin]").value; batch = await kapi(`/api/pstation/batches/${batch.id}/cooling`, { method: "POST", body: whoBody({ temp_f: t }) }); return drawBatch(); }
    if (b.hasAttribute("data-weigh")) { const w = view.querySelector("[data-weighin]").value; batch = await kapi(`/api/pstation/batches/${batch.id}/portions`, { method: "POST", body: { weight: w } }); return drawBatch(); }
    if (b.hasAttribute("data-yield")) { const y = view.querySelector("[data-yieldin]").value; const pc = view.querySelector("[data-countin]"); batch = await kapi(`/api/pstation/batches/${batch.id}/yield`, { method: "POST", body: { yield_qty: y, portion_count: pc ? pc.value : null, location_id: view.querySelector("[data-locin]") ? view.querySelector("[data-locin]").value : null } }); return drawBatch(); }
    if (b.hasAttribute("data-print")) { if (!(await needWho())) return; const copies = +view.querySelector("[data-copies]").value || 1; const r = await kapi(`/api/pstation/batches/${batch.id}/labels`, { method: "POST", body: whoBody({ copies }) }); printLabels(r.label, r.copies); batch = await kapi(`/api/pstation/batches/${batch.id}`); return drawBatch(); }
    if (b.hasAttribute("data-confirmprint")) { if (!(await needWho())) return; return step(+b.dataset.confirmprint, { confirm_printed: true }); }
    if (b.hasAttribute("data-finish")) { if (!(await needWho())) return; batch = await kapi(`/api/pstation/batches/${batch.id}/complete`, { method: "POST", body: whoBody() }); toast(`${batch.item_name} is done and in inventory.`); return showToday(); }
    if (b.hasAttribute("data-abandon")) { if (!(await needWho())) return; const why = prompt("Why are you stopping this batch? (It's recorded as thrown out.)"); if (why === null) return; await kapi(`/api/pstation/batches/${batch.id}/abandon`, { method: "POST", body: whoBody({ reason: why }) }); return showToday(); }
  } catch (err) { toast(err.message); }
});
view.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("[data-tempin]")) view.querySelector("[data-temp]").click(); if (e.key === "Enter" && e.target.matches("[data-weighin]")) view.querySelector("[data-weigh]").click(); });

async function step(i, extra) {
  batch = await kapi(`/api/pstation/batches/${batch.id}/steps/${i}`, { method: "POST", body: whoBody(extra) });
  drawBatch();
}

function previewItem(id) {
  const it = items.items.find((x) => x.id === id);
  const t = today.items.find((x) => x.id === id);
  batch = null;
  view.innerHTML = `
    <div class="st-head"><button class="k-btn" type="button" data-back>← Today's prep</button><h1>${esc(it.name)}</h1></div>
    <div class="st-sum">${esc(t ? `On hand ${t.on_hand} of ${t.par} ${it.yield_unit || ""}` : "")}${it.storage ? ` · ${esc(it.storage)}` : ""}${it.allergens.length ? ` · Allergens: ${esc(it.allergens.join(", "))}` : ""}</div>
    <ol class="st-steps is-preview">${it.steps.map((s, i) => stepRow(s, i, { preview: true })).join("")}</ol>
    <div class="st-actions"><button class="k-btn primary st-big" type="button" data-start="${it.id}">Start a batch</button></div>`;
  view._steps = it.steps;
  window.scrollTo(0, 0);
}

function playStep(i) {
  const steps = batch ? batch.recipe.steps : view._steps;
  const s = steps && steps[i];
  if (!s || !s.video) return;
  openVideo(s.video, { srcFor: (v) => `/api/pstation/videos/${v.video_id}`, stepLabel: `Step ${i + 1}: ${(s.text || "").slice(0, 60)}` });
}

const TYPE_LABEL = { cooling: "Cooling log", portion: "Scale check", label: "Labels" };
function stepRow(s, i, { preview = false, done = null, current = false } = {}) {
  // Optional help only: a small Video button. Nothing plays or opens until someone taps it.
  const vid = s.video ? `<button type="button" class="sv-play sv-play-sm" data-video="${i}" aria-label="Optional how-to video for step ${i + 1}">${PLAY_ICON}<span>Video</span></button>` : "";
  return `<li class="st-step${done ? " is-done" : ""}${current ? " is-current" : ""}">
    <div class="st-step-no">${done ? CHECK_SVG : i + 1}</div>
    <div class="st-step-body">
      ${TYPE_LABEL[s.type] ? `<span class="st-type">${TYPE_LABEL[s.type]}</span>` : ""}${s.timer_min ? `<span class="st-type">${s.timer_min} min</span>` : ""}
      <p>${esc(s.text)}</p>
      ${done ? `<small class="st-by">Done ${esc(fmt(done.at, { hour: "numeric", minute: "2-digit" }))} by ${esc(done.by_name || done.by)}${done.confirmed ? " (labels from another printer)" : ""}</small>` : ""}
      ${current && !preview ? stepTools(s, i) : ""}
    </div>
    <div class="st-step-side">${vid}${!preview && done ? `<button type="button" class="st-undo" data-uncheck="${i}">Undo</button>` : ""}</div>
  </li>`;
}

function stepTools(s, i) {
  const b = batch, r = b.recipe;
  if (s.type === "cooling") {
    const cs = b.cooling_status;
    return `<div class="st-tool">
      <div class="st-cool ${cs ? "is-" + cs.state : ""}"><b>${esc(cs ? cs.message : "")}</b>${cs && cs.deadline ? `<span>Deadline ${esc(fmt(cs.deadline, { hour: "numeric", minute: "2-digit" }))}</span>` : ""}</div>
      <ul class="st-temps">${b.cooling.map((c) => `<li><b>${esc(c.temp_f)}°F</b> ${esc(fmt(c.at, { hour: "numeric", minute: "2-digit" }))} ${esc(c.by)}</li>`).join("")}</ul>
      <div class="st-row"><input class="st-input" type="number" inputmode="decimal" placeholder="°F" data-tempin /><button class="k-btn" type="button" data-temp>Log temperature</button>
      <button class="k-btn good" type="button" data-check="${i}" ${cs && cs.state === "passed" ? "" : "disabled"}>Done</button></div></div>`;
  }
  if (s.type === "portion") {
    const w = b.portion_checks || [], tgt = r.portion_target_oz, tol = r.portion_tolerance_oz || 0;
    const ok = (x) => !tgt || Math.abs(x - tgt) <= tol + 1e-9;
    return `<div class="st-tool"><div class="st-dim">Target ${esc(tgt)} oz ± ${esc(tol)}</div>
      <ul class="st-temps">${w.map((x) => `<li class="${ok(x) ? "" : "bad"}"><b>${esc(x)} oz</b>${ok(x) ? "" : " re-weigh"}</li>`).join("")}</ul>
      <div class="st-row"><input class="st-input" type="number" step="0.1" inputmode="decimal" placeholder="oz" data-weighin /><button class="k-btn" type="button" data-weigh>Add reading</button>
      <button class="k-btn good" type="button" data-check="${i}" ${w.length ? "" : "disabled"}>Done</button></div></div>`;
  }
  if (s.type === "label") {
    const needYield = b.yield_qty === null || b.yield_qty === undefined;
    const locs = items.locations || [];
    return `<div class="st-tool">
      <div class="st-row"><label>Yield <input class="st-input" type="number" step="0.25" inputmode="decimal" data-yieldin value="${esc(b.yield_qty ?? "")}" /> ${esc(r.yield_unit || "")}</label>
      ${r.kind === "portion" ? `<label>Count <input class="st-input" type="number" inputmode="numeric" data-countin value="${esc(b.portion_count ?? "")}" /></label>` : ""}
      <label>Goes to <select class="st-input" data-locin>${locs.map((l) => `<option value="${l.id}"${l.id === b.location_id ? " selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
      <button class="k-btn" type="button" data-yield>${needYield ? "Save yield" : "Update"}</button></div>
      <div class="st-row"><label>Labels <input class="st-input st-narrow" type="number" min="1" max="30" data-copies value="${esc(r.label_copies || 1)}" /></label>
      <button class="k-btn primary" type="button" data-print ${needYield ? "disabled" : ""}>Print labels</button>
      <button class="k-btn good" type="button" data-check="${i}" ${b.labels.some((l) => l.kind === "step") ? "" : "disabled"}>Labels are on</button>
      <button class="st-link" type="button" data-confirmprint="${i}" ${needYield ? "disabled" : ""}>Printed from another screen</button></div></div>`;
  }
  return `<div class="st-tool"><button class="k-btn good st-big" type="button" data-check="${i}">Done</button></div>`;
}

function drawBatch() {
  const b = batch, steps = b.recipe.steps;
  const cur = steps.findIndex((_, i) => !b.step_checks[i]);
  view.innerHTML = `
    <div class="st-head"><button class="k-btn" type="button" data-back>← Today's prep</button><h1>${esc(b.item_name)}</h1><span class="k-chip">Batch ${esc(b.batch_no)}</span></div>
    <div class="st-sum">Started ${esc(dt(b.started_at))} by ${esc(b.started_by_name || b.started_by)}${b.recipe.storage ? ` · ${esc(b.recipe.storage)}` : ""}${b.recipe.allergens.length ? ` · Allergens: ${esc(b.recipe.allergens.join(", "))}` : ""}</div>
    <ol class="st-steps">${steps.map((s, i) => stepRow(s, i, { done: b.step_checks[i], current: i === cur })).join("")}</ol>
    <div class="st-actions">
      <button class="k-btn good st-big" type="button" data-finish ${cur === -1 ? "" : "disabled"}>Finish batch</button>
      <button class="st-link" type="button" data-abandon>Stop and throw out</button>
    </div>`;
}

// ---------------- labels (2.4 in Brother DK-4205 removable, AirPrint) ----------------
function labelHtml(l) {
  return `<div class="st-label">
    <div class="st-l-item">${esc(l.item)}</div>
    <div class="st-l-dates"><div><small>PREP</small><b>${esc(fmt(l.prep_at, { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }))}</b></div>
      <div class="st-l-use"><small>USE BY</small><b>${esc(fmt(l.use_by, { weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }))}</b></div></div>
    <div class="st-l-meta">By ${esc(l.prepped_by)}${l.qty ? ` · ${esc(l.qty)}` : ""}${l.location ? ` · ${esc(l.location)}` : ""}</div>
    ${l.allergens && l.allergens.length ? `<div class="st-l-all">Allergens: ${esc(l.allergens.join(", "))}</div>` : ""}
    <div class="st-l-code">${code128Svg(l.code, { height: 46, module: 2 })}<span>${esc(l.batch_no)}</span></div>
  </div>`;
}
function printLabels(label, copies) {
  const area = document.getElementById("printArea");
  area.innerHTML = Array.from({ length: copies }, () => labelHtml(label)).join("");
  setTimeout(() => { window.print(); }, 50);
}

// ---------------- ad hoc label: one fell off or is missing ----------------
async function adhoc() {
  if (!(await needWho())) return;
  if (!items) items = await kapi("/api/pstation/items");
  const dlg = document.createElement("div");
  dlg.className = "st-modal";
  dlg.innerHTML = `<div class="st-modal-box"><h2>Print a label</h2><p class="st-dim">For a container whose label fell off or is missing. Pick the item; if you know when it was made, pick its batch.</p>
    <label class="st-f">Item <select class="st-input" data-it>${items.items.map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join("")}</select></label>
    <label class="st-f">Batch <select class="st-input" data-bt><option value="">Not sure which batch</option></select></label>
    <div class="st-unknown"><label class="st-f">Prep date (from the old label or the prep log) <input class="st-input" type="date" data-pd /></label>
    <label class="st-f">Time, if you know it <input class="st-input" type="time" data-pt /></label></div>
    <label class="st-f">Why <select class="st-input" data-why>${Object.entries(adhocReasons).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-go>Print</button></div></div>`;
  document.body.appendChild(dlg);
  const loadBatches = async () => {
    const r = await kapi(`/api/pstation/items/${dlg.querySelector("[data-it]").value}/batches`);
    dlg.querySelector("[data-bt]").innerHTML = `<option value="">Not sure which batch</option>` + r.batches.filter((b) => b.status === "active").map((b) => `<option value="${b.id}">${esc(b.batch_no)} · made ${esc(dt(b.started_at))} by ${esc(b.started_by)}</option>`).join("");
  };
  dlg.querySelector("[data-it]").addEventListener("change", loadBatches);
  dlg.querySelector("[data-bt]").addEventListener("change", (e) => { dlg.querySelector(".st-unknown").hidden = !!e.target.value; });
  loadBatches().catch(() => {});
  dlg.addEventListener("click", async (e) => {
    if (e.target.closest("[data-x]") || e.target === dlg) return dlg.remove();
    if (!e.target.closest("[data-go]")) return;
    try {
      const bt = dlg.querySelector("[data-bt]").value;
      const r = await kapi("/api/pstation/adhoc-labels", { method: "POST", body: whoBody({ item_id: +dlg.querySelector("[data-it]").value, batch_id: bt ? +bt : null, reason: dlg.querySelector("[data-why]").value, prep_date: dlg.querySelector("[data-pd]").value, prep_time: dlg.querySelector("[data-pt]").value }) });
      dlg.remove();
      printLabels(r.label, r.copies || 1);
    } catch (err) { toast(err.message); }
  });
}

// ---------------- scan a food label: what it is, who prepped it and when ----------------
const WASTE = { expired: "Past use-by", spoiled: "Spoiled / off", dropped: "Dropped or contaminated", temp: "Temperature abuse", quality: "Quality", overprep: "Over-prepped", other: "Other" };
async function lookUpLabel(code) {
  const r = await kapi(`/api/pstation/scan/${encodeURIComponent(code)}`);
  if (r.type !== "batch") throw new Error("That's a shelf tag. Shelves are counted on the Manager iPad.");
  showBatchInfo(r.batch);
  return true;
}
function showBatchInfo(b) {
  const exp = b.expiry.state === "expired" ? `<b class="st-err">Past use-by: throw it out</b>` : b.expiry.state === "soon" ? `<b class="st-warn">Use first</b>` : "";
  const dlg = document.createElement("div");
  dlg.className = "st-modal";
  dlg.innerHTML = `<div class="st-modal-box"><h2>${esc(b.item_name)} <small class="st-dim">${esc(b.batch_no)}</small></h2>
    <div class="st-facts"><div><small>Prepped by</small><b>${esc(b.started_by_name || b.started_by)}</b><span>${esc(dt(b.started_at))}</span></div>
      <div><small>Use by</small><b>${esc(b.use_by ? dt(b.use_by) : "—")}</b>${exp}</div>
      <div><small>On hand</small><b>${esc(b.qty_remaining ?? "—")} ${esc(b.yield_unit || "")}</b><span>${esc(b.location_name || "")}</span></div></div>
    ${b.status === "active" ? `<div class="st-row"><button class="k-btn" type="button" data-bc>Count what's left</button><button class="k-btn" type="button" data-bu>Used up</button><button class="k-btn" type="button" data-bd>Throw out</button></div>` : `<p class="st-dim">${esc(b.close_reason || b.status)}</p>`}
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Close</button></div></div>`;
  document.body.appendChild(dlg);
  const act = async (action, extra) => { if (!(await needWho())) return; const nb = await kapi(`/api/pstation/inv/${b.id}/${action}`, { method: "POST", body: whoBody(extra) }); dlg.remove(); toast("Saved."); showBatchInfo(nb); };
  dlg.addEventListener("click", async (e) => {
    try {
      if (e.target === dlg || e.target.closest("[data-x]")) return dlg.remove();
      if (e.target.closest("[data-bc]")) { const q = prompt(`How much ${b.item_name} is left (${b.yield_unit || "units"})?`, b.qty_remaining ?? ""); if (q === null) return; await act("count", { qty: q }); }
      if (e.target.closest("[data-bu]")) await act("used", {});
      if (e.target.closest("[data-bd]")) { const keys = Object.keys(WASTE); const pick = prompt(`Why is it thrown out?\n${keys.map((k, i) => `${i + 1}. ${WASTE[k]}`).join("\n")}`, b.expiry.state === "expired" ? "1" : ""); if (pick === null) return; const key = keys[(+pick || 0) - 1]; if (!key) return toast("Pick a number from the list."); await act("discard", { reason: key }); }
    } catch (err) { toast(err.message); }
  });
}

boot().catch((e) => { view.innerHTML = `<p class="st-err">${esc(e.message)}</p>`; });
