// Manager iPad: everything waiting on a manager. Schedule requests, recipe suggestions (bar and kitchen), and HR
// documents an employee signed that need a manager's countersignature.
import { SCREENS, mapi, post, fail, modal, view, toast, esc, dtShort, timeOf, fmt, S } from "./core.js";

const REQ = { day_off: "Day off", different_hours: "Different hours", swap: "Swap with a coworker" };
let data = null;
const shiftText = (s, e) => `${fmt(s, { weekday: "short", month: "short", day: "numeric" })}, ${timeOf(s)}–${timeOf(e)}`;

SCREENS.approvals = async () => { data = await mapi("/approvals"); draw(); };

function draw() {
  const recipes = [...data.drink_recipes.map((r) => ({ ...r, src: "drink" })), ...data.cook_recipes.map((r) => ({ ...r, src: "cook" }))];
  const none = !data.schedule.length && !recipes.length && !data.countersign.length;
  view.innerHTML = `<div class="ms-head"><h1>Approvals</h1></div>
    ${none ? `<div class="ms-empty"><b>All caught up</b><span>Nothing is waiting on a manager.</span></div>` : ""}
    <h2 class="st-h">Schedule requests (${data.schedule.length})</h2>
    ${data.schedule.length ? `<div class="ms-list">${data.schedule.map((r) => `<div class="ms-row">
      <div class="ms-row-main"><b>${esc(r.employee_name)} · ${esc(REQ[r.request_type] || r.request_type)}</b>
        <span>Shift: ${esc(shiftText(r.shift_start_at, r.shift_end_at))}</span>
        ${r.request_type === "different_hours" && r.proposed_start_at ? `<span>Wants: ${esc(timeOf(r.proposed_start_at))}–${esc(timeOf(r.proposed_end_at))}</span>` : ""}
        ${r.request_type === "swap" && r.swap_name ? `<span>Swap with ${esc(r.swap_name)}</span>` : ""}
        ${r.note ? `<span class="ms-quote">“${esc(r.note)}”</span>` : ""}</div>
      <div class="ms-row-act"><button class="k-btn" type="button" data-req="${r.id}" data-d="deny">Deny</button><button class="k-btn good" type="button" data-req="${r.id}" data-d="approve">Approve</button></div></div>`).join("")}</div>` : `<p class="st-dim">No schedule requests waiting.</p>`}
    <h2 class="st-h">Recipe suggestions (${recipes.length})</h2>
    ${recipes.length ? `<div class="ms-list">${recipes.map((r) => `<div class="ms-row">
      <div class="ms-row-main"><b>${esc(r.title)}</b><span>${r.src === "drink" ? "Bar" : "Kitchen"} · ${r.kind === "edit" ? "change to a recipe" : "new recipe"} · from ${esc(r.submitted_by_name)} ${esc(dtShort(r.submitted_at))}</span>${r.note ? `<span class="ms-quote">“${esc(r.note)}”</span>` : ""}</div>
      <div class="ms-row-act"><button class="k-btn primary" type="button" data-rec="${r.id}" data-src="${r.src}">Review</button></div></div>`).join("")}</div>` : `<p class="st-dim">No recipe suggestions waiting.</p>`}
    <h2 class="st-h">HR documents to countersign (${data.countersign.length})</h2>
    ${data.countersign.length ? `<div class="ms-list">${data.countersign.map((c) => `<div class="ms-row">
      <div class="ms-row-main"><b>${esc(c.doc_title)}</b><span>Signed by ${esc(c.name)} ${esc(dtShort(c.signed_at))}</span></div>
      <div class="ms-row-act"><button class="k-btn primary" type="button" data-sig="${c.signature_id}" ${c.user_id === S.manager.id ? "disabled title=\"Someone else countersigns your own\"" : ""}>Countersign</button></div></div>`).join("")}</div>` : `<p class="st-dim">Nothing to countersign.</p>`}`;
}

const line = (x) => esc(typeof x === "string" ? x : [x.amount ?? x.qty ?? "", x.unit || "", x.name || x.text || x.title || ""].join(" ").replace(/\s+/g, " ").trim());
async function review(id, src) {
  const d = await mapi(`/${src === "drink" ? "recipe" : "cook"}-submissions/${id}`);
  const p = d.final || d.proposed || {};
  const body = d.kind === "edit"
    ? `<p class="st-dim ms-p">Changes to <b>${esc(d.recipe_title || d.title)}</b>${d.stale ? " · the recipe changed since this was suggested" : ""}</p>
       <ul class="ms-diff">${(d.diff || []).map((c) => `<li class="is-${esc(c.type)}"><small>${esc(c.section)} · ${esc(c.label)}</small>${c.before ? `<del>${esc(c.before)}</del>` : ""}${c.after ? `<ins>${esc(c.after)}</ins>` : ""}</li>`).join("") || "<li>No changes</li>"}</ul>`
    : `<p class="st-dim ms-p">New ${src === "drink" ? "bar" : "kitchen"} recipe</p>
       ${(p.ingredients || []).length ? `<h3 class="ms-h3">Ingredients</h3><ul class="ms-plain">${p.ingredients.map((i) => `<li>${line(i)}</li>`).join("")}</ul>` : ""}
       ${(p.method || p.steps || []).length ? `<h3 class="ms-h3">Method</h3><ol class="ms-plain">${(p.method || p.steps).map((s) => `<li>${line(s)}</li>`).join("")}</ol>` : ""}`;
  const m = modal(`<h2>${esc(d.title)}</h2><p class="st-dim ms-p">From ${esc(d.submitted_by_name)} · ${esc(dtShort(d.submitted_at))}</p>${d.note ? `<p class="ms-quote">“${esc(d.note)}”</p>` : ""}${body}
    <label class="st-f">Note back to ${esc(String(d.submitted_by_name || "them").split(" ")[0])} (optional)<input class="st-input" data-note maxlength="600" /></label>
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Close</button><button class="k-btn ms-danger" type="button" data-dec="reject">Reject</button><button class="k-btn good" type="button" data-dec="approve">Approve</button></div>`, { wide: true });
  m.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-dec]"); if (!b) return;
    try { await post(`/${src === "drink" ? "recipe" : "cook"}-submissions/${id}/decide`, { decision: b.dataset.dec, note: m.querySelector("[data-note]").value }); m.remove(); toast(b.dataset.dec === "approve" ? "Approved. The recipe book is updated." : "Rejected."); SCREENS.approvals(); }
    catch (err) { fail(err); }
  });
}

function countersign(sigId) {
  const c = data.countersign.find((x) => x.signature_id === sigId);
  const m = modal(`<h2>Countersign: ${esc(c.doc_title)}</h2><p class="st-dim ms-p">${esc(c.name)} signed this ${esc(dtShort(c.signed_at))}. Type your full name to countersign as ${esc(S.manager.name)}.</p>
    <label class="st-f">Your full name<input class="st-input" data-typed autocomplete="off" maxlength="80" /></label>
    <label class="ms-checkline"><input type="checkbox" data-agree /> I agree to sign this electronically.</label>
    <div class="st-modal-foot"><button class="k-btn" type="button" data-x>Cancel</button><button class="k-btn primary" type="button" data-go>Countersign</button></div>`);
  m.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-go]")) return;
    try { await post(`/hr/signatures/${sigId}/countersign`, { typed_name: m.querySelector("[data-typed]").value, esign: m.querySelector("[data-agree]").checked }); m.remove(); toast("Countersigned."); SCREENS.approvals(); }
    catch (err) { fail(err); }
  });
}

view.addEventListener("click", async (e) => {
  if (location.hash.split("/")[0] !== "#approvals" || !data) return;
  const b = e.target.closest("[data-req], [data-rec], [data-sig]");
  if (!b) return;
  try {
    if (b.dataset.req) { b.disabled = true; const r = await post(`/requests/${b.dataset.req}/decide`, { decision: b.dataset.d }); toast(r.square_result || (b.dataset.d === "approve" ? "Approved." : "Denied.")); SCREENS.approvals(); }
    else if (b.dataset.rec) await review(+b.dataset.rec, b.dataset.src);
    else if (b.dataset.sig) countersign(+b.dataset.sig);
  } catch (err) { b.disabled = false; fail(err); }
});
