// Owner preview: every server's "My side work today" card as their phone shows it. Read only (boxes are disabled).
import { esc } from "./common.js";

const time = (iso) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Detroit", hour: "numeric", minute: "2-digit" });
const view = document.getElementById("pvView");

(async () => {
  let d;
  try {
    const r = await fetch("/api/preview/side-work", { credentials: "same-origin" });
    d = await r.json();
    if (!r.ok) throw new Error(d.error || "Couldn't load side work.");
  } catch (e) { view.innerHTML = `<div class="card" style="padding:16px">${esc(e.message)}</div>`; return; }
  if (!d.people.length) { view.innerHTML = `<div class="card" style="padding:16px">Nobody has side work today. Assign it under Stations &amp; tasks, or at the Manager Station.</div>`; return; }
  view.innerHTML = `<div class="pv-phones">${d.people.map((p) => {
    const open = p.tasks.filter((t) => !t.done).length;
    return `<section class="pv-phone"><h2>${esc(p.name)}'s phone</h2><div class="card mytasks"><div class="mytasks-h"><h2>My side work today</h2><span>${open ? `${open} left` : "All done"}</span></div>
      <ul>${p.tasks.map((t) => `<li class="${t.done ? "is-done" : ""}${t.status === "overdue" ? " is-late" : ""}">
        <button type="button" class="mytasks-box" disabled aria-label="${esc(t.title)} (preview)">${t.done ? "✓" : ""}</button>
        <div><b>${esc(t.title)}</b><small>Side work · ${esc(t.shift_label)}${t.detail ? ` · “${esc(t.detail)}”` : ""}${t.status === "overdue" ? " · <em>overdue</em>" : ""}</small>
          ${t.done ? `<small class="mytasks-done">Done by ${esc(t.done_by)} at ${esc(time(t.done_at))}</small>` : ""}</div></li>`).join("")}</ul>
      <p class="muted">From ${esc([...new Set(p.tasks.map((t) => t.assigned_by))].join(", "))}. Your manager sees when each one is checked off.</p></div></section>`;
  }).join("")}</div>`;
})();
