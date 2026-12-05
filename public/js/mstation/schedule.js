// Manager iPad: the week's schedule. Add, change or remove a shift (same rules and Square sync as the back office).
import { SCREENS, mapi, post, put, del, fail, modal, confirmBox, view, toast, esc, dayLabel, timeOf, hhmm, todayIso } from "./core.js";

let wk = null, data = null;
const addDaysIso = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hours = (s, e) => Math.round(((Date.parse(e) - Date.parse(s)) / 3600e3) * 10) / 10;

SCREENS.schedule = async () => {
  data = await mapi(`/schedule${wk ? `?week=${wk}` : ""}`);
  wk = data.week;
  draw();
};

function draw() {
  const name = (id) => (data.team.find((t) => t.id === id) || {}).name || "Someone";
  const total = data.shifts.reduce((a, s) => a + hours(s.start_at, s.end_at), 0);
  view.innerHTML = `
    <div class="ms-head"><h1>Schedule</h1>
      <div class="ms-weeknav"><button class="k-btn" type="button" data-wk="-7" aria-label="Previous week">‹</button><b>Week of ${esc(dayLabel(data.week).replace(/^\w+, /, ""))}</b><button class="k-btn" type="button" data-wk="7" aria-label="Next week">›</button>${data.week !== mondayOfToday() ? `<button class="k-btn" type="button" data-wk="0">This week</button>` : ""}</div>
      <button class="k-btn primary" type="button" data-add>+ Add shift</button></div>
    <p class="st-sum">${data.shifts.length} shifts · ${Math.round(total * 10) / 10} hours scheduled${data.team.some((t) => t.is_example) ? " · example staff shown until Square Team is connected" : ""}</p>
    ${data.pending_square && data.pending_square.length ? `<div class="k-banner">${data.pending_square.length} change${data.pending_square.length === 1 ? "" : "s"} saved here still need to be made in Square Team.</div>` : ""}
    <div class="ms-days">${data.days.map((d) => {
      const list = data.shifts.filter((s) => s.date === d);
      return `<section class="ms-day${d === data.today ? " is-today" : ""}"><div class="ms-day-h"><b>${esc(dayLabel(d))}</b>${d === data.today ? `<span class="ms-pill">Today</span>` : ""}<span class="st-dim">${list.length ? `${list.length} on` : "Nobody scheduled"}</span><button class="st-link" type="button" data-add="${d}">+ Add</button></div>
        <div class="ms-shifts">${list.map((s) => `<button class="ms-shift" type="button" data-shift="${esc(s.id)}"><b>${esc(name(s.team_member_id))}</b><span>${esc(timeOf(s.start_at))}–${esc(timeOf(s.end_at))} · ${hours(s.start_at, s.end_at)} h</span>${s.job_title ? `<em>${esc(s.job_title)}</em>` : ""}${s.pending_square ? `<i class="ms-warn">Update Square</i>` : ""}</button>`).join("")}</div></section>`;
    }).join("")}</div>`;
}
function mondayOfToday() { const t = todayIso(); const d = new Date(t + "T12:00:00Z"); const dow = (d.getUTCDay() + 6) % 7; return addDaysIso(t, -dow); }

function shiftForm(s, date) {
  const team = data.team;
  const m = modal(`<h2>${s ? "Change shift" : "Add a shift"}</h2>
    <label class="st-f">Who<select class="st-input" data-f="team_member_id">${team.map((t) => `<option value="${esc(t.id)}" ${s && s.team_member_id === t.id ? "selected" : ""}>${esc(t.name)}${t.job_title ? ` · ${esc(t.job_title)}` : ""}</option>`).join("")}</select></label>
    <div class="ms-grid3"><label class="st-f">Day<input class="st-input" type="date" data-f="date" value="${esc(s ? s.date : date || data.today)}" /></label>
      <label class="st-f">Start<input class="st-input" type="time" data-f="start" value="${esc(s ? hhmm(s.start_at) : "16:00")}" /></label>
      <label class="st-f">End<input class="st-input" type="time" data-f="end" value="${esc(s ? hhmm(s.end_at) : "22:00")}" /></label></div>
    <label class="st-f">Job (optional)<input class="st-input" data-f="job_title" maxlength="60" value="${esc(s ? s.job_title || "" : "")}" placeholder="Bartender, Server, Line cook…" /></label>
    <label class="st-f">Note (optional)<input class="st-input" data-f="note" maxlength="300" value="${esc(s ? s.note || "" : "")}" /></label>
    <p class="st-err" data-err hidden></p>
    <div class="st-modal-foot">${s ? `<button class="k-btn ms-danger" type="button" data-remove>Remove shift</button><span class="ms-grow"></span>` : ""}<button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-save>${s ? "Save" : "Add shift"}</button></div>`);
  const val = (f) => m.querySelector(`[data-f="${f}"]`).value;
  m.addEventListener("click", async (e) => {
    try {
      if (e.target.closest("[data-save]")) {
        const body = { team_member_id: val("team_member_id"), date: val("date"), start: val("start"), end: val("end"), job_title: val("job_title"), note: val("note") };
        const r = s ? await put(`/shifts/${encodeURIComponent(s.id)}`, body) : await post("/shifts", body);
        m.remove(); toast(r.warning || r.square_result || "Saved."); wk = null; wk = data.week; SCREENS.schedule();
      }
      if (e.target.closest("[data-remove]")) {
        if (!(await confirmBox("Remove this shift?", "It comes off the schedule for everyone.", "Remove", { danger: true }))) return;
        const r = await del(`/shifts/${encodeURIComponent(s.id)}`); m.remove(); toast(r.square_result || "Removed."); SCREENS.schedule();
      }
    } catch (err) { if (!err.quiet) { const x = m.querySelector("[data-err]"); x.hidden = false; x.textContent = err.message; } }
  });
}

view.addEventListener("click", (e) => {
  if (location.hash.split("/")[0] !== "#schedule" || !data) return;
  const b = e.target.closest("[data-wk], [data-add], [data-shift]");
  if (!b) return;
  if (b.dataset.wk !== undefined) { wk = +b.dataset.wk === 0 ? null : addDaysIso(data.week, +b.dataset.wk); SCREENS.schedule().catch(fail); }
  else if (b.hasAttribute("data-add")) shiftForm(null, b.dataset.add || null);
  else if (b.dataset.shift) shiftForm(data.shifts.find((s) => s.id === b.dataset.shift));
});
