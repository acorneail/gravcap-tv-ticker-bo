// Manager iPad: Tasks. Hand out prep (cooks), side work (servers) and, for the owner, inventory counts (managers or
// themselves). The board shows each person's list for a day with who checked what off and when.
import { SCREENS, S, mapi, post, del, fail, modal, confirmBox, view, toast, esc, dtShort, timeOf, dayLabel, todayIso } from "./core.js";

let day = null, opts = null;
const KIND = { prep: "Prep", side: "Side work", count: "Count" };
const addDaysIso = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

SCREENS.tasks = async () => {
  day = day || todayIso();
  const [board, mine] = await Promise.all([mapi(`/tasks/board?date=${day}`), mapi("/tasks/mine")]);
  draw(board, mine);
};

function status(t) {
  if (t.done) return `<span class="mt-st is-done">✓ ${esc(t.done_by || "")} · ${esc(timeOf(t.done_at))}</span>`;
  if (t.status === "overdue") return `<span class="mt-st is-late">Overdue · was due ${esc(dayLabel(t.due_date).replace(/^\w+, /, ""))}</span>`;
  if (t.kind === "count") return `<span class="mt-st">${t.progress.done} of ${t.progress.total} shelves · due ${esc(dayLabel(t.due_date).replace(/^\w+, /, ""))}</span>`;
  return `<span class="mt-st">Not done yet</span>`;
}

function taskRow(t, { board = true } = {}) {
  return `<li class="mt-task is-${t.status}">
    <span class="mt-kind k-${t.kind}">${KIND[t.kind]}</span>
    <div class="mt-main"><b>${esc(t.title)}</b>
      <span>${esc(t.shift_label)} · ${esc(t.repeat_label)}${t.detail ? ` · “${esc(t.detail)}”` : ""}${t.done && t.how ? ` · ${esc(t.how)}` : ""}</span>
      ${t.kind === "count" ? `<div class="mt-shelves">${t.shelves.map((s) => `<span class="${s.counted ? "is-done" : ""}">${s.counted ? "✓" : "○"} ${esc(s.name)}${s.counted ? ` · ${esc(s.counted_by)} ${esc(timeOf(s.counted_at))}` : ""}</span>`).join("")}</div>` : ""}
      ${status(t)}</div>
    <div class="mt-act">${t.kind === "count" && !t.done && (!board || t.assignee_id === S.manager.id) ? `<a class="k-btn primary" href="#counts/shelf/${esc((t.shelves.find((s) => !s.counted) || {}).code || "")}">Count</a>` : ""}
      ${t.kind !== "count" && !t.done ? `<button class="k-btn" type="button" data-done="${t.id}" data-date="${t.for_date}">Mark done</button>` : ""}
      ${t.kind !== "count" && t.done && board ? `<button class="st-link" type="button" data-undo="${t.id}" data-date="${t.for_date}">Undo</button>` : ""}
      ${board && (t.kind !== "count" || S.manager.owner) ? `<button class="st-link mt-rm" type="button" data-rm="${t.id}" aria-label="Remove">Remove</button>` : ""}</div>
  </li>`;
}

function draw(board, mine) {
  const byPerson = new Map();
  for (const t of board.tasks) { if (!byPerson.has(t.assignee_name)) byPerson.set(t.assignee_name, []); byPerson.get(t.assignee_name).push(t); }
  const myOpen = mine.tasks.filter((t) => !t.done);
  view.innerHTML = `<div class="ms-head"><h1>Tasks</h1>
      <div class="ms-weeknav"><button class="k-btn" type="button" data-day="-1" aria-label="Previous day">‹</button><b>${esc(day === board.today ? "Today" : dayLabel(day))}</b><button class="k-btn" type="button" data-day="1" aria-label="Next day">›</button>${day !== board.today ? `<button class="k-btn" type="button" data-day="0">Today</button>` : ""}</div>
      <button class="k-btn primary" type="button" data-assign>+ Assign</button></div>
    ${myOpen.length ? `<section class="mt-mine"><h2>Your list${myOpen.some((t) => t.kind === "count") ? " · counts the owner gave you" : ""}</h2><ul class="mt-tasks">${myOpen.map((t) => taskRow(t, { board: false })).join("")}</ul></section>` : ""}
    <p class="st-sum">${board.summary.total ? `${board.summary.done} of ${board.summary.total} done${board.summary.overdue ? ` · <b class="mt-late">${board.summary.overdue} overdue</b>` : ""} · cooks see theirs on the Prep iPad, servers on their phone (My Schedule)` : "Nothing assigned for this day yet."}</p>
    ${board.tasks.length ? [...byPerson.entries()].map(([name, list]) => `<section class="mt-person"><div class="mt-person-h"><b>${esc(name)}</b><span>${list.filter((t) => t.done).length}/${list.length} done</span></div><ul class="mt-tasks">${list.map((t) => taskRow(t)).join("")}</ul></section>`).join("")
      : `<div class="ms-empty"><b>No tasks for ${esc(day === board.today ? "today" : dayLabel(day))}</b><span>Tap + Assign to give a cook prep, a server side work${S.manager.owner ? ", or a manager a count" : ""}.</span></div>`}`;
}

view.addEventListener("click", async (e) => {
  if (S.tab !== "tasks") return;
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.day !== undefined) { day = b.dataset.day === "0" ? todayIso() : addDaysIso(day, +b.dataset.day); return SCREENS.tasks(); }
    if (b.hasAttribute("data-assign")) return assignForm();
    if (b.dataset.done) { await post(`/tasks/${b.dataset.done}/done`, { for_date: b.dataset.date }); toast("Marked done."); return SCREENS.tasks(); }
    if (b.dataset.undo) { await post(`/tasks/${b.dataset.undo}/done`, { for_date: b.dataset.date, undo: true }); return SCREENS.tasks(); }
    if (b.dataset.rm) { if (!(await confirmBox("Remove this task?", "It comes off their list from now on (repeating tasks stop repeating). Past check-offs stay in the record.", "Remove", { danger: true }))) return; await del(`/tasks/${b.dataset.rm}`); toast("Removed."); return SCREENS.tasks(); }
  } catch (err) { fail(err); }
});

async function assignForm() {
  opts = await mapi("/tasks/options");
  let kind = "prep", repeat = "none", part = "any";
  const days = new Set([new Date(day + "T12:00:00Z").getUTCDay()]);
  const m = modal(`<h2>Assign a task</h2>
    <div class="ms-seg" data-kinds>${["prep", "side", ...(opts.can_assign_counts ? ["count"] : [])].map((k) => `<button type="button" class="ms-segb${k === kind ? " is-on" : ""}" data-kind="${k}">${{ prep: "Prep · cook", side: "Side work · server", count: "Inventory count" }[k]}</button>`).join("")}</div>
    <div data-body></div>
    <p class="st-err" data-err hidden></p>
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-save>Assign</button></div>`, { wide: true });
  const body = m.querySelector("[data-body]");
  const sel = (f, list, label) => `<label class="st-f">${label}<select class="st-input" data-f="${f}">${list}</select></label>`;
  const render = () => {
    const who = kind === "prep" ? opts.cooks : kind === "side" ? opts.servers : opts.managers;
    body.innerHTML = `
      ${sel("assignee_id", who.map((p) => `<option value="${p.id}">${esc(p.name)}${p.id === S.manager.id ? " (you)" : ""}${p.groups && p.groups.length ? ` · ${esc(p.groups.join(", "))}` : ""}</option>`).join("") || `<option value="">Nobody yet</option>`, kind === "count" ? "Who counts (a manager, or you)" : kind === "prep" ? "Cook" : "Server")}
      ${kind === "prep" ? sel("prep_item_id", opts.prep_items.map((i) => `<option value="${i.id}">${esc(i.category ? `${i.category}: ` : "")}${esc(i.name)}</option>`).join(""), "Prep recipe") : ""}
      ${kind === "side" ? sel("side_work_id", opts.side_work.map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join("") + `<option value="">Something else (type it)…</option>`, "Side work") + `<label class="st-f" data-other hidden>Side work<input class="st-input" data-f="title" maxlength="80" placeholder="Wipe high chairs" /></label>` : ""}
      ${kind === "count" ? sel("area", opts.areas.map((a, i) => `<option value="${i}">${esc(a.label)}</option>`).join(""), "What to count") : ""}
      <div class="ms-grid3"><label class="st-f">${kind === "count" ? "Due" : repeat === "none" ? "Day" : "Starting"}<input class="st-input" type="date" data-f="start_date" value="${esc(day)}" /></label>
        ${repeat !== "none" ? `<label class="st-f">Until (optional)<input class="st-input" type="date" data-f="end_date" /></label>` : ""}</div>
      ${kind !== "count" ? `<div class="st-f">Part of the shift<div class="ms-seg">${Object.entries(opts.parts).map(([k, l]) => `<button type="button" class="ms-segb${k === part ? " is-on" : ""}" data-part="${k}">${esc(l)}</button>`).join("")}</div></div>` : ""}
      <div class="st-f">Repeat<div class="ms-seg">${[["none", "One time"], ...(kind === "count" ? [] : [["daily", "Every day"]]), ["weekly", "Weekly"]].map(([k, l]) => `<button type="button" class="ms-segb${k === repeat ? " is-on" : ""}" data-rep="${k}">${l}</button>`).join("")}</div></div>
      ${repeat === "weekly" ? `<div class="ms-seg mt-dow">${DOW.map((d, i) => `<button type="button" class="ms-segb${days.has(i) ? " is-on" : ""}" data-dow="${i}">${d}</button>`).join("")}</div>` : ""}
      <label class="st-f">Note (optional)<input class="st-input" data-f="detail" maxlength="240" placeholder="${kind === "prep" ? "Make 4 qt" : kind === "count" ? "Before Friday's order" : "Before doors open"}" /></label>`;
  };
  render();
  m.addEventListener("change", (e) => { if (e.target.dataset.f === "side_work_id") m.querySelector("[data-other]").hidden = !!e.target.value; });
  m.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const keep = () => Object.fromEntries([...m.querySelectorAll("[data-f]")].map((x) => [x.dataset.f, x.value]));
    if (b.dataset.kind) { kind = b.dataset.kind; if (kind === "count" && repeat === "daily") repeat = "none"; m.querySelectorAll("[data-kind]").forEach((x) => x.classList.toggle("is-on", x === b)); render(); return; }
    if (b.dataset.part) { part = b.dataset.part; m.querySelectorAll("[data-part]").forEach((x) => x.classList.toggle("is-on", x === b)); return; }
    if (b.dataset.rep) { const v = keep(); repeat = b.dataset.rep; render(); for (const [k, val] of Object.entries(v)) { const el = m.querySelector(`[data-f="${k}"]`); if (el && val) el.value = val; } return; }
    if (b.dataset.dow !== undefined) { const i = +b.dataset.dow; if (days.has(i) && days.size > 1) days.delete(i); else days.add(i); b.classList.toggle("is-on", days.has(i)); return; }
    if (!b.hasAttribute("data-save")) return;
    const v = keep();
    const payload = { kind, assignee_id: +v.assignee_id, start_date: v.start_date, end_date: v.end_date || null, shift_part: part, repeat, repeat_days: [...days], detail: v.detail };
    if (kind === "prep") payload.prep_item_id = +v.prep_item_id;
    if (kind === "side") { payload.side_work_id = v.side_work_id ? +v.side_work_id : null; payload.title = v.title; }
    if (kind === "count") payload.location_ids = opts.areas[+v.area].ids;
    try { await post("/tasks", payload); m.remove(); toast("Assigned."); day = v.start_date || day; SCREENS.tasks(); }
    catch (err) { const el = m.querySelector("[data-err]"); el.textContent = err.message; el.hidden = false; }
  });
}
