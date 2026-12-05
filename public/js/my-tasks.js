// My Schedule: "My side work" — tasks the owner or a manager assigned to me today. Check off records my name and the time.
import { api, esc, toast } from "./common.js";

const KIND = { prep: "Prep", side: "Side work", count: "Count" };
const time = (iso) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Detroit", hour: "numeric", minute: "2-digit" });
const slot = document.getElementById("tasksSlot");

async function draw() {
  let d;
  try { d = await api("/api/tasks/mine"); } catch { return; }
  const list = d.tasks.filter((t) => t.kind !== "count");
  if (!list.length) { slot.hidden = true; return; }
  const open = list.filter((t) => !t.done).length;
  slot.innerHTML = `<section class="card mytasks"><div class="mytasks-h"><h2>My side work today</h2><span>${open ? `${open} left` : "All done"}</span></div>
    <ul>${list.map((t) => `<li class="${t.done ? "is-done" : ""}${t.status === "overdue" ? " is-late" : ""}">
      <button type="button" class="mytasks-box" data-${t.done ? "undo" : "done"}="${t.id}" data-date="${t.for_date}" aria-label="${t.done ? "Undo" : "Check off"} ${esc(t.title)}">${t.done ? "✓" : ""}</button>
      <div><b>${esc(t.title)}</b><small>${esc(KIND[t.kind])} · ${esc(t.shift_label)}${t.detail ? ` · “${esc(t.detail)}”` : ""}${t.status === "overdue" ? ` · <em>overdue</em>` : ""}</small>
        ${t.done ? `<small class="mytasks-done">Done by ${esc(t.done_by)} at ${esc(time(t.done_at))}</small>` : ""}</div></li>`).join("")}</ul>
    <p class="muted">From ${esc([...new Set(list.map((t) => t.assigned_by))].join(", "))}. Your manager sees when each one is checked off.</p></section>`;
  slot.hidden = false;
}
slot.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-done],[data-undo]"); if (!b) return;
  try {
    await api(`/api/tasks/${b.dataset.done || b.dataset.undo}/check`, { method: "POST", body: { for_date: b.dataset.date, undo: !!b.dataset.undo } });
    if (b.dataset.done) toast("Checked off.");
    draw();
  } catch (err) { toast(err.message); }
});
draw();
