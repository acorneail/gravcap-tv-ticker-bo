// Manager approvals (queue, review with diff), version history, activity, and "my suggestions".
import { api, esc, toast } from "./common.js";
import { ctx, stamp, pill, typeChip, drinkBody, brewingBody } from "./recipe-view.js";
import { wordDiff, summarizeDiff } from "./shared/recipeDiff.js";
import { renderForm } from "./recipe-forms.js";

const BOOK_LABEL = { drink: "Drink", brewing: "Brewing" };

// Word diff for a sentence. Small unchanged scraps between edits are folded into the change, so a heavy
// rewrite reads as "was / now" instead of a scramble of strike-throughs.
function inlineDiff(before, after) {
  const ops = wordDiff(before, after);
  const words = (t) => t.trim() ? 1 : 0;
  const same = ops.reduce((n, d) => n + (d.op === "same" || d.op === "eq" ? words(d.text) : 0), 0);
  const total = Math.max(String(before).split(/\s+/).length, String(after).split(/\s+/).length);
  if (same / total < 0.5) {
    return `<div class="rb-was"><span>Was</span><del>${esc(before)}</del></div><div class="rb-now"><span>Now</span><ins>${esc(after)}</ins></div>`;
  }
  const isSame = (d) => d.op !== "del" && d.op !== "add";
  // fold short unchanged runs (two words or fewer) that sit between two changes into the change
  const segs = [];
  for (const d of ops) {
    const last = segs[segs.length - 1];
    if (last && last.same === isSame(d)) last.items.push(d); else segs.push({ same: isSame(d), items: [d] });
  }
  segs.forEach((g, i) => {
    if (g.same && i > 0 && i < segs.length - 1 && g.items.reduce((n, d) => n + words(d.text), 0) <= 2) g.same = false;
  });
  let html = "";
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const del = run.filter((d) => d.op !== "add").map((d) => d.text).join("");
    const add = run.filter((d) => d.op !== "del").map((d) => d.text).join("");
    if (del.trim()) html += `<del>${esc(del)}</del> `;
    if (add.trim()) html += `<ins>${esc(add)}</ins> `;
    run = [];
  };
  for (const g of segs) {
    if (g.same) { flush(); html += esc(g.items.map((d) => d.text).join("")); } else run.push(...g.items);
  }
  flush();
  return html;
}

export function diffHtml(changes) {
  if (!changes.length) return `<p class="muted">No differences from the current recipe.</p>`;
  const sections = [];
  for (const c of changes) {
    let s = sections.find((x) => x.name === c.section);
    if (!s) { s = { name: c.section, items: [] }; sections.push(s); }
    s.items.push(c);
  }
  const row = (c) => {
    const mark = { added: "+", removed: "−", changed: "~", moved: "↕" }[c.type];
    const label = `<strong>${esc(c.label)}</strong>${c.stage ? `<span class="rb-chg-stage">${esc(c.stage)}</span>` : ""}`;
    let body;
    if (c.type === "changed") body = `<div class="rb-chg-text">${inlineDiff(c.before, c.after)}</div>`;
    else if (c.type === "added") body = `<div class="rb-chg-text"><ins>${esc(c.after)}</ins></div>`;
    else if (c.type === "removed") body = `<div class="rb-chg-text"><del>${esc(c.before)}</del></div>`;
    else body = `<div class="rb-chg-text">${esc(c.after)}</div>`;
    return `<div class="rb-chg rb-chg-${c.type}"><span class="rb-chg-mark" aria-hidden="true">${mark}</span><div class="rb-chg-main">${label}${body}</div></div>`;
  };
  return `<div class="rb-diff"><div class="rb-legend"><span><ins>added</ins></span><span><del>removed</del></span></div>${sections.map((s) => `<section><h4>${esc(s.name)}</h4>${s.items.map(row).join("")}</section>`).join("")}</div>`;
}

// ---------- queue ----------
export async function renderQueue(view, status) {
  const st = ["pending", "approved", "rejected"].includes(status) ? status : "pending";
  const { submissions } = await api(`/api/recipe-submissions?status=${st}`);
  view.innerHTML = `
    <div class="rb-head"><div><h2 class="rb-title">Approvals</h2><p class="rb-lead">New recipes and suggested edits from your team. Nothing appears in the books until you approve it.</p></div></div>
    <div class="rb-filters"><div class="segmented" role="group" aria-label="Status">${[["pending", "Waiting"], ["approved", "Approved"], ["rejected", "Not approved"]].map(([k, l]) => `<a class="seg-btn${k === st ? " active" : ""}" href="#queue/${k}">${l}</a>`).join("")}</div></div>
    <div class="rb-queue">${submissions.map((s) => `<a class="rb-qcard" href="#review/${s.id}">
        <div class="rb-qtop">${typeChip(s.kind)}<span class="rb-meta">${esc(BOOK_LABEL[s.book])} book</span><span class="rb-meta rb-right">${esc(stamp(s.submitted_at))}</span></div>
        <h3>${esc(s.title)}</h3>
        <div class="rb-card-meta">From ${esc(s.submitted_by_name)}${s.kind === "edit" ? ` · based on v${s.base_version}` : ""}</div>
        ${s.note ? `<p class="rb-quote">“${esc(s.note)}”</p>` : ""}</a>`).join("") || `<div class="empty-state"><strong>${st === "pending" ? "All caught up" : "Nothing here yet"}</strong>${st === "pending" ? "No recipes are waiting for approval." : "Nothing has been " + (st === "approved" ? "approved" : "declined") + " yet."}</div>`}</div>`;
}

// ---------- review ----------
export async function renderReview(view, id, afterDecision) {
  const s = await api(`/api/recipe-submissions/${id}`);
  const pending = s.status === "pending";
  const changesSummary = s.kind === "edit" ? summarizeDiff(s.diff) : "";
  view.innerHTML = `
    <a class="rb-back" href="#queue">‹ Approvals</a>
    <div class="rb-head"><div><div class="rb-sub">${typeChip(s.kind)}<span class="rb-meta">${esc(BOOK_LABEL[s.book])} book</span>${pill(s.status)}</div>
      <h2 class="rb-title">${esc(s.kind === "edit" ? s.recipe_title : s.title)}</h2>
      <p class="rb-lead">From <strong>${esc(s.submitted_by_name)}</strong> · ${esc(stamp(s.submitted_at))}${s.kind === "edit" ? ` · based on v${s.base_version}, current is v${s.current_version}` : ""}</p></div></div>
    ${s.note ? `<div class="rb-quote-box"><span>Their note</span>“${esc(s.note)}”</div>` : ""}
    ${s.stale ? `<div class="rb-banner rb-banner-warn"><strong>The recipe changed after this was suggested.</strong> It was written against v${s.base_version}, and v${s.current_version} is live now. The changes below are against v${s.current_version}, so you can see exactly what approving does.</div>` : ""}
    ${s.status !== "pending" ? `<div class="rb-banner">${s.status === "approved" ? `Approved by ${esc(s.decided_by_name)} on ${esc(stamp(s.decided_at))}${s.result_version ? ` as v${s.result_version}` : ""}.` : `Not approved by ${esc(s.decided_by_name)} on ${esc(stamp(s.decided_at))}.`}${s.decision_note ? ` Note: “${esc(s.decision_note)}”` : ""}</div>` : ""}
    <div class="card rb-review">
      <div class="card-header"><div><h2 class="card-title">${s.kind === "edit" ? "What would change" : "The recipe"}</h2>${s.kind === "edit" ? `<p class="card-subtitle">${esc(changesSummary)}</p>` : ""}</div></div>
      ${s.kind === "edit" ? diffHtml(s.diff) : `<div class="rb-body">${s.book === "drink" ? drinkBody(s.final) : brewingBody(s.final)}</div>`}
    </div>
    ${pending ? `<div class="rb-decide card">
      <label class="filter-field"><span>Note to ${esc(s.submitted_by_name.split(" ")[0])} (needed if you decline)</span><textarea class="input-control" id="decNote" rows="2" maxlength="600"></textarea></label>
      <p class="error-text" data-error hidden></p>
      <div class="rb-form-actions"><button class="btn btn-danger" id="rejectBtn" type="button">Decline</button><button class="btn btn-outline" id="editBtn" type="button">Edit, then approve</button><button class="btn btn-forest" id="approveBtn" type="button">Approve</button></div></div>` : ""}`;
  if (!pending) return;
  const err = view.querySelector("[data-error]");
  const decide = async (decision, extra = {}) => {
    err.hidden = true;
    view.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      await api(`/api/recipe-submissions/${id}/decide`, { method: "POST", body: { decision, note: view.querySelector("#decNote").value, ...extra } });
      toast(decision === "approve" ? "Approved. It's live in the book." : "Declined. They'll see your note.");
      await afterDecision();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; view.querySelectorAll("button").forEach((b) => { b.disabled = false; }); }
  };
  view.querySelector("#approveBtn").addEventListener("click", () => decide("approve"));
  view.querySelector("#rejectBtn").addEventListener("click", () => decide("reject"));
  view.querySelector("#editBtn").addEventListener("click", async () => {
    const carried = view.querySelector("#decNote").value;
    await renderForm(view, {
      mode: "review", book: s.book, initial: s.final, back: `#review/${id}`, submitLabel: "Approve with my changes",
      onSubmit: async (data, note) => {
        await api(`/api/recipe-submissions/${id}/decide`, { method: "POST", body: { decision: "approve", note: note || carried, data } });
        toast("Approved with your changes."); await afterDecision();
      }
    });
  });
}

// ---------- history ----------
export async function renderHistory(view, id) {
  const [r, h] = await Promise.all([api(`/api/recipes/${id}`), api(`/api/recipes/${id}/versions`)]);
  view.innerHTML = `
    <a class="rb-back" href="#${r.book === "brewing" ? "brew" : "drink"}/${id}">‹ ${esc(r.title)}</a>
    <div class="rb-head"><div><h2 class="rb-title">Version history</h2><p class="rb-lead">Every approved version is kept. Everyone else only ever sees the current one (v${r.version}).</p></div></div>
    <div class="rb-versions">${h.versions.map((v) => `<div class="rb-version" data-v="${v.version}">
      <div class="rb-version-head"><div><strong>v${v.version}</strong>${v.version === r.version ? ` <span class="pill pill-ok">Current</span>` : ""}${v.admin_edited ? ` <span class="pill pill-forest">Edited by manager</span>` : ""}<div class="rb-card-meta">${esc(stamp(v.created_at))} · by ${esc(v.author_name || "—")} · approved by ${esc(v.approved_by_name || "—")}</div>${v.change_summary ? `<p class="rb-quote">${esc(v.change_summary)}</p>` : ""}</div>
      ${v.version > 1 ? `<button class="btn btn-outline btn-sm" type="button" data-show="${v.version}">See changes</button>` : ""}</div><div class="rb-version-diff"></div></div>`).join("")}</div>`;
  view.querySelectorAll("[data-show]").forEach((b) => b.addEventListener("click", async () => {
    const box = b.closest(".rb-version").querySelector(".rb-version-diff");
    if (box.innerHTML) { box.innerHTML = ""; b.textContent = "See changes"; return; }
    try { const d = await api(`/api/recipes/${id}/versions/${b.dataset.show}`); box.innerHTML = diffHtml(d.diff); b.textContent = "Hide changes"; } catch (ex) { toast(ex.message); }
  }));
}

// ---------- mine ----------
export async function renderMine(view) {
  const { submissions } = await api("/api/recipe-submissions/mine");
  view.innerHTML = `
    <div class="rb-head"><div><h2 class="rb-title">My suggestions</h2><p class="rb-lead">New recipes and edits you've sent. A manager approves or declines each one.</p></div></div>
    <div class="rb-queue">${submissions.map((s) => `<div class="rb-qcard">
      <div class="rb-qtop">${typeChip(s.kind)}${pill(s.status)}<span class="rb-meta rb-right">${esc(stamp(s.submitted_at))}</span></div>
      <h3>${esc(s.title)}</h3>
      ${s.note ? `<p class="rb-quote">“${esc(s.note)}”</p>` : ""}
      ${s.decision_note ? `<div class="rb-quote-box"><span>${esc(s.decided_by_name || "A manager")} says</span>“${esc(s.decision_note)}”</div>` : ""}
      ${s.status === "pending" ? `<button class="btn btn-outline btn-sm" type="button" data-withdraw="${s.id}">Withdraw</button>` : ""}
      ${s.status === "approved" && s.recipe_id ? `<a class="btn btn-outline btn-sm" href="#${s.book === "brewing" ? "brew" : "drink"}/${s.recipe_id}">Open recipe</a>` : ""}</div>`).join("") || `<div class="empty-state"><strong>Nothing sent yet</strong>Open any recipe and tap "Suggest an edit", or add a new one from the book.</div>`}</div>`;
  view.querySelectorAll("[data-withdraw]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Withdraw this suggestion?")) return;
    try { await api(`/api/recipe-submissions/${b.dataset.withdraw}/withdraw`, { method: "POST" }); toast("Withdrawn."); await renderMine(view); } catch (ex) { toast(ex.message); }
  }));
}

// ---------- activity ----------
const ACTION = {
  seed: "Starter recipes loaded", submit_new: "Sent a new recipe", submit_edit: "Suggested an edit", withdraw: "Withdrew a suggestion",
  approve: "Approved", approve_edited: "Approved with changes", reject: "Declined", admin_create: "Added a recipe", admin_edit: "Edited a recipe",
  groups_changed: "Changed groups", batch_create: "Started a batch", batch_check: "Checked off a step", batch_uncheck: "Undid a step", batch_note: "Edited a step note", batch_complete: "Completed a batch", batch_reopen: "Reopened a batch", brew_pin_set: "Set a brew iPad PIN", brew_pin_cleared: "Cleared a brew iPad PIN", kiosk_signin: "Signed in on the brew iPad", kiosk_signout: "Signed out of the brew iPad", kiosk_idle_signout: "Signed out of the brew iPad (idle)", kiosk_signin_failed: "Wrong PIN on the brew iPad", kiosk_locked: "Brew iPad PIN locked for 5 minutes"
};
export async function renderActivity(view) {
  const { audit } = await api("/api/recipe-audit");
  view.innerHTML = `
    <div class="rb-head"><div><h2 class="rb-title">Activity</h2><p class="rb-lead">Everything that changes in the recipe books is recorded here: who, what, when.</p></div></div>
    <div class="card"><div class="table-wrap"><table class="rb-audit"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead><tbody>
    ${audit.map((a) => `<tr><td>${esc(stamp(a.at))}</td><td>${esc(a.actor_name || "System")}</td><td>${esc(ACTION[a.action] || a.action)}</td><td>${esc(a.detail || a.recipe_title || "")}</td></tr>`).join("")}
    </tbody></table></div></div>`;
}
