// Cook recipe book (view, suggest, approve). Same rules as the drink book: cooks read; new recipes and edits wait for a manager.
import { api, esc, toast, signOut } from "./common.js";
import { stamp, pill, typeChip } from "./recipe-view.js";
import { diffHtml } from "./recipe-queue.js";
import { cookBody } from "./cook-view.js";
import { summarizeDiff } from "./shared/cookDiff.js";

const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
document.getElementById("signOutBtn").addEventListener("click", signOut);
let me = null, info = null;
const isAdmin = () => me && me.role === "admin";

async function boot() {
  const r = await api("/api/me");
  if (!r.user) { location.href = "/login.html"; return; }
  me = r.user;
  info = await api("/api/cook-recipes"); // 403 here means "not a cook"
  document.getElementById("adminLink").hidden = !isAdmin();
  document.getElementById("scheduleLink").hidden = isAdmin();
  window.addEventListener("hashchange", route);
  route();
}

function drawTabs(active) {
  const items = [["list", "Recipes"]];
  if (isAdmin()) items.push(["queue", "Approvals", info.pending], ["activity", "Activity"]); else items.push(["mine", "My suggestions"]);
  tabs.innerHTML = items.map(([r, l, n]) => `<a class="rb-tab${active === r ? " active" : ""}" href="#${r}">${esc(l)}${n ? `<span class="nav-badge">${n}</span>` : ""}</a>`).join("");
}

const parts = () => { const [r, a] = location.hash.replace(/^#/, "").split("/"); return { r: r || "list", a }; };

async function route() {
  const { r, a } = parts();
  window.scrollTo(0, 0);
  view.innerHTML = `<p class="muted">Loading…</p>`;
  try {
    if (isAdmin()) { try { info.pending = (await api("/api/cook-recipes")).pending; } catch { /* keep */ } }
    if (r === "list") { drawTabs("list"); await listView(); }
    else if (r === "r") { drawTabs("list"); await detailView(+a); }
    else if (r === "new") { drawTabs("list"); await formView({ mode: "new" }); }
    else if (r === "edit") { drawTabs("list"); const rec = await api(`/api/cook-recipes/${+a}`); await formView({ mode: "edit", recipe: rec }); }
    else if (r === "history" && isAdmin()) { drawTabs("list"); await historyView(+a); }
    else if (r === "queue" && isAdmin()) { drawTabs("queue"); await queueView(a); }
    else if (r === "review" && isAdmin()) { drawTabs("queue"); await reviewView(+a); }
    else if (r === "activity" && isAdmin()) { drawTabs("activity"); await activityView(); }
    else if (r === "mine") { drawTabs("mine"); await mineView(); }
    else location.hash = "#list";
  } catch (e) {
    view.innerHTML = `<div class="card"><p class="error-text">${esc(e.message)}</p><p><a class="btn btn-outline btn-sm" href="#list">Back</a></p></div>`;
  }
}

// ---------- list ----------
async function listView() {
  const d = await api("/api/cook-recipes");
  info = d;
  const cats = ["All", ...d.categories.filter((c) => d.recipes.some((r) => r.category === c))];
  let cat = "All", q = "";
  view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Cook Recipes</h2><p class="rb-lead">How we make everything on the kitchen menu. Tap a dish for the full recipe and its food-safety temperatures. <span class="example-badge">Example starters</span></p></div>
      <a class="btn btn-primary" href="#new">${isAdmin() ? "+ Add a recipe" : "+ Suggest a new recipe"}</a></div>
    <div class="rb-filters"><input class="input-control rb-search" id="rbSearch" type="search" placeholder="Search dishes or ingredients" aria-label="Search dishes" />
      <div class="rb-cats" role="group" aria-label="Category">${cats.map((c) => `<button type="button" class="rb-cat${c === "All" ? " active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}</div><span class="muted small" id="rbCount"></span></div>
    <div class="rb-grid" id="rbList"></div>`;
  const draw = () => {
    const list = d.recipes.filter((r) => (cat === "All" || r.category === cat) && (!q || `${r.title} ${r.ingredients.join(" ")}`.toLowerCase().includes(q)));
    view.querySelector("#rbList").innerHTML = list.map((r) => `<a class="rb-card" href="#r/${r.id}"><div class="rb-card-top"><h3>${esc(r.title)}</h3>${r.version > 1 ? `<span class="rb-ver">v${r.version}</span>` : ""}</div><div class="rb-card-meta">${esc(r.category)} · ${esc(r.portion || "")}</div><p>${esc(r.summary || "")}</p></a>`).join("") || `<div class="empty-state"><strong>No dishes match</strong>Try a different word.</div>`;
    view.querySelector("#rbCount").textContent = `${list.length} recipe${list.length === 1 ? "" : "s"}`;
  };
  view.querySelector("#rbSearch").addEventListener("input", (e) => { q = e.target.value.trim().toLowerCase(); draw(); });
  view.querySelector(".rb-cats").addEventListener("click", (e) => { const b = e.target.closest("[data-cat]"); if (!b) return; cat = b.dataset.cat; view.querySelectorAll(".rb-cat").forEach((x) => x.classList.toggle("active", x === b)); draw(); });
  draw();
}

// ---------- detail ----------
async function detailView(id) {
  const r = await api(`/api/cook-recipes/${id}`);
  view.innerHTML = `<a class="rb-back" href="#list">‹ Cook Recipes</a>
    <div class="rb-head"><div><h2 class="rb-title">${esc(r.title)}</h2>
      <div class="rb-sub"><span class="pill pill-forest">${esc(r.category)}</span><span class="rb-ver">v${r.version}</span>${r.is_seed && r.version === 1 ? `<span class="example-badge">Example starter</span>` : ""}${isAdmin() && r.version_count > 1 ? `<a class="rb-link" href="#history/${id}">Version history (${r.version_count})</a>` : ""}</div>
      ${r.data.summary ? `<p class="rb-lead">${esc(r.data.summary)}</p>` : ""}</div>
      <div class="rb-actions"><a class="btn btn-outline" href="#edit/${id}">${isAdmin() ? "Edit" : "Suggest an edit"}</a></div></div>
    <div class="rb-body">${cookBody(r.data)}</div>`;
}

// ---------- form ----------
const toForm = (d = {}) => ({
  title: d.title || "", category: d.category || "Specials", portion: d.portion || "", summary: d.summary || "",
  ingredients: (d.ingredients && d.ingredients.length ? d.ingredients : [{ name: "", amount: "" }, { name: "", amount: "" }]).map((i) => ({ ...i })),
  method: (d.method || []).join("\n"), plating: d.plating || "",
  food_safety: (d.food_safety || []).map((f) => ({ ...f })), allergens: (d.allergens || []).join("\n"), holding: d.holding || "", notes: (d.notes || []).join("\n"), source: d.source || null
});
const fromForm = (st) => ({
  ...st, ingredients: st.ingredients.filter((i) => i.name.trim() || i.amount.trim()), food_safety: st.food_safety.filter((f) => f.item.trim() || f.temp.trim()),
  method: st.method.split("\n").map((x) => x.trim()).filter(Boolean), allergens: st.allergens.split("\n").map((x) => x.trim()).filter(Boolean), notes: st.notes.split("\n").map((x) => x.trim()).filter(Boolean)
});
const CATS = ["Burgers", "Sandwiches", "Sides", "Soups", "Salads", "Appetizers", "Specials"];

/** opts: { mode: new|edit|review, recipe?, initial?, back?, submitLabel?, onSubmit?(data, note) } */
async function formView(opts) {
  const { mode } = opts;
  const st = toForm(mode === "edit" ? opts.recipe.data : mode === "review" ? opts.initial : {});
  let note = "";
  const admin = isAdmin();
  const title = mode === "review" ? "Edit before approving" : mode === "edit" ? (admin ? `Edit ${opts.recipe.title}` : `Suggest an edit: ${opts.recipe.title}`) : (admin ? "Add a recipe" : "Suggest a new recipe");
  const submitLabel = opts.submitLabel || (admin && mode !== "review" ? (mode === "edit" ? "Publish new version" : "Publish recipe") : "Send for approval");
  const back = opts.back || (mode === "edit" ? `#r/${opts.recipe.id}` : "#list");
  const banner = mode === "review" ? `You can change anything below. Approving saves your version, and the original suggestion is kept in the record.`
    : admin ? `As a manager, saving publishes right away${mode === "edit" ? " as a new version. The old version stays in the history" : ""}.`
    : mode === "edit" ? `A manager reviews your suggestion first. Until then everyone keeps using the current version (v${opts.recipe.version}).` : `A manager reviews new recipes before they appear in the book.`;
  const field = (label, input, cls = "") => `<label class="filter-field ${cls}"><span>${esc(label)}</span>${input}</label>`;
  const inp = (p, v, extra = "") => `<input class="input-control" data-p="${p}" value="${esc(v)}" ${extra} />`;
  const draw = () => {
    view.innerHTML = `<a class="rb-back" href="${back}">‹ Back</a>
      <div class="rb-head"><div><h2 class="rb-title">${esc(title)}</h2></div></div>
      <div class="rb-banner">${esc(banner)}</div>
      <form class="card rb-form" id="ckForm" novalidate>
        <div class="rb-form-grid">
          ${field("Dish name", inp("title", st.title, 'maxlength="80" required'), "span2")}
          ${field("Category", `<input class="input-control" data-p="category" list="ckCats" value="${esc(st.category)}" maxlength="40" /><datalist id="ckCats">${CATS.map((c) => `<option value="${c}">`).join("")}</datalist>`)}
          ${field("Portion", inp("portion", st.portion, 'maxlength="80" placeholder="e.g. 1 burger with fries"'))}
          ${field("Short description", inp("summary", st.summary, 'maxlength="300"'), "span2")}
        </div>
        <h3 class="rb-h3">Ingredients <span class="rb-h3-note">per order</span></h3>
        <div class="rb-rows">${st.ingredients.map((i, n) => `<div class="rb-ing-row ck-ing-row">${inp(`ingredients.${n}.name`, i.name, `maxlength="100" placeholder="Ingredient" aria-label="Ingredient ${n + 1}"`)}${inp(`ingredients.${n}.amount`, i.amount, `maxlength="40" placeholder="Amount" aria-label="Amount ${n + 1}"`)}<button class="btn btn-outline btn-sm rb-x" type="button" data-act="del-ing" data-i="${n}" aria-label="Remove ingredient ${n + 1}">✕</button></div>`).join("")}</div>
        <button class="btn btn-outline btn-sm" type="button" data-act="add-ing">+ Add ingredient</button>
        <h3 class="rb-h3">How to make it</h3>
        ${field("One step per line", `<textarea class="input-control" data-p="method" rows="6">${esc(st.method)}</textarea>`)}
        <div class="rb-form-grid">${field("Plating", `<textarea class="input-control" data-p="plating" rows="2" maxlength="400">${esc(st.plating)}</textarea>`)}${field("Holding", `<textarea class="input-control" data-p="holding" rows="2" maxlength="400">${esc(st.holding)}</textarea>`)}</div>
        <h3 class="rb-h3">Food safety <span class="rb-h3-note">temperature and what it applies to</span></h3>
        <div class="rb-rows">${st.food_safety.map((f, n) => `<div class="ck-safety-row">${inp(`food_safety.${n}.item`, f.item, `maxlength="120" placeholder="What (e.g. Chicken)" aria-label="Food-safety item ${n + 1}"`)}${inp(`food_safety.${n}.temp`, f.temp, `maxlength="160" placeholder="Temperature (e.g. 165°F / 74°C)" aria-label="Temperature ${n + 1}"`)}${inp(`food_safety.${n}.note`, f.note, `maxlength="300" placeholder="Where it comes from or how to check (optional)" aria-label="Note ${n + 1}"`)}<button class="btn btn-outline btn-sm rb-x" type="button" data-act="del-fs" data-i="${n}" aria-label="Remove food-safety line ${n + 1}">✕</button></div>`).join("")}</div>
        <button class="btn btn-outline btn-sm" type="button" data-act="add-fs">+ Add a food-safety line</button>
        <div class="rb-form-grid">${field("Allergens (one per line)", `<textarea class="input-control" data-p="allergens" rows="3">${esc(st.allergens)}</textarea>`)}${field("Notes (one per line)", `<textarea class="input-control" data-p="notes" rows="3">${esc(st.notes)}</textarea>`)}</div>
        ${mode === "review" ? "" : field(admin ? "Note for the record (optional)" : "Note to the manager (optional)", `<textarea class="input-control" id="ckNote" rows="2" maxlength="600" placeholder="${mode === "edit" ? "Why this change?" : "Where does this recipe come from?"}">${esc(note)}</textarea>`)}
        <p class="error-text" data-error hidden></p>
        <div class="rb-form-actions"><a class="btn btn-outline" href="${back}">Cancel</a><button class="btn btn-primary" type="submit">${esc(submitLabel)}</button></div>
      </form>`;
    bind();
  };
  const setPath = (path, value) => { const k = path.split("."); let o = st; for (let i = 0; i < k.length - 1; i++) o = o[k[i]]; o[k[k.length - 1]] = value; };
  const bind = () => {
    const form = view.querySelector("#ckForm");
    form.addEventListener("input", (e) => { if (e.target.dataset.p) setPath(e.target.dataset.p, e.target.value); if (e.target.id === "ckNote") note = e.target.value; });
    form.addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      const i = +b.dataset.i;
      if (b.dataset.act === "add-ing") st.ingredients.push({ name: "", amount: "" });
      else if (b.dataset.act === "del-ing") st.ingredients.splice(i, 1);
      else if (b.dataset.act === "add-fs") st.food_safety.push({ item: "", temp: "", note: "" });
      else if (b.dataset.act === "del-fs") st.food_safety.splice(i, 1);
      else return;
      draw();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = form.querySelector("[data-error]"); err.hidden = true;
      const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
      try {
        const data = fromForm(st);
        if (opts.onSubmit) { await opts.onSubmit(data, note); return; }
        const res = await api("/api/cook-submissions", { method: "POST", body: { kind: mode === "edit" ? "edit" : "new", recipe_id: mode === "edit" ? opts.recipe.id : undefined, data, note } });
        if (res.status === "approved") { toast("Saved. It's live in the book."); location.hash = `#r/${res.recipe_id}`; }
        else { toast("Sent for approval. Everyone keeps seeing the current version until a manager approves."); location.hash = "#mine"; }
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; err.scrollIntoView({ block: "center" }); }
    });
  };
  draw();
}

// ---------- approvals ----------
async function queueView(status) {
  const st = ["pending", "approved", "rejected"].includes(status) ? status : "pending";
  const { submissions } = await api(`/api/cook-submissions?status=${st}`);
  view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Approvals</h2><p class="rb-lead">New cook recipes and suggested edits. Nothing changes in the book until you approve it.</p></div></div>
    <div class="rb-filters"><div class="segmented" role="group" aria-label="Status">${[["pending", "Waiting"], ["approved", "Approved"], ["rejected", "Not approved"]].map(([k, l]) => `<a class="seg-btn${k === st ? " active" : ""}" href="#queue/${k}">${l}</a>`).join("")}</div></div>
    <div class="rb-queue">${submissions.map((s) => `<a class="rb-qcard" href="#review/${s.id}"><div class="rb-qtop">${typeChip(s.kind)}<span class="rb-meta">Cook book</span><span class="rb-meta rb-right">${esc(stamp(s.submitted_at))}</span></div><h3>${esc(s.title)}</h3>
      <div class="rb-card-meta">From ${esc(s.submitted_by_name)}${s.kind === "edit" ? ` · based on v${s.base_version}` : ""}</div>${s.note ? `<p class="rb-quote">“${esc(s.note)}”</p>` : ""}</a>`).join("") || `<div class="empty-state"><strong>${st === "pending" ? "All caught up" : "Nothing here yet"}</strong>${st === "pending" ? "No cook recipes are waiting for you." : ""}</div>`}</div>`;
}

async function reviewView(id) {
  const s = await api(`/api/cook-submissions/${id}`);
  const pending = s.status === "pending";
  view.innerHTML = `<a class="rb-back" href="#queue">‹ Approvals</a>
    <div class="rb-head"><div><div class="rb-sub">${typeChip(s.kind)}<span class="rb-meta">Cook book</span>${pill(s.status)}</div><h2 class="rb-title">${esc(s.kind === "edit" ? s.recipe_title : s.title)}</h2>
      <p class="rb-lead">From <strong>${esc(s.submitted_by_name)}</strong> · ${esc(stamp(s.submitted_at))}${s.kind === "edit" ? ` · based on v${s.base_version}, current is v${s.current_version}` : ""}</p></div></div>
    ${s.note ? `<div class="rb-quote-box"><span>Their note</span>“${esc(s.note)}”</div>` : ""}
    ${s.stale ? `<div class="rb-banner rb-banner-warn"><strong>The recipe changed after this was suggested.</strong> The changes below are measured against v${s.current_version}, the live one.</div>` : ""}
    ${!pending ? `<div class="rb-banner">${s.status === "approved" ? `Approved by ${esc(s.decided_by_name)}${s.result_version ? ` as v${s.result_version}` : ""}.` : esc(`${s.status === "rejected" ? "Not approved" : "Withdrawn"}${s.decided_by_name ? ` by ${s.decided_by_name}` : ""}.`)}${s.decision_note ? ` “${esc(s.decision_note)}”` : ""}</div>` : ""}
    <div class="card rb-review"><div class="card-header"><div><h2 class="card-title">${s.kind === "edit" ? "What would change" : "The recipe"}</h2>${s.kind === "edit" ? `<p class="card-subtitle">${esc(summarizeDiff(s.diff))}</p>` : ""}</div></div>
      ${s.kind === "edit" ? diffHtml(s.diff) : `<div class="rb-body">${cookBody(s.final)}</div>`}</div>
    ${pending ? `<div class="rb-decide card"><label class="filter-field"><span>Note to ${esc(s.submitted_by_name.split(" ")[0])} (needed if you decline)</span><textarea class="input-control" id="decNote" rows="2" maxlength="600"></textarea></label>
      <p class="error-text" data-error hidden></p>
      <div class="rb-form-actions"><button class="btn btn-danger" id="rejectBtn" type="button">Decline</button><button class="btn btn-outline" id="editBtn" type="button">Edit, then approve</button><button class="btn btn-forest" id="approveBtn" type="button">Approve</button></div></div>` : ""}`;
  if (!pending) return;
  const err = view.querySelector("[data-error]");
  const decide = async (decision, extra = {}) => {
    err.hidden = true; view.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      await api(`/api/cook-submissions/${id}/decide`, { method: "POST", body: { decision, note: view.querySelector("#decNote").value, ...extra } });
      toast(decision === "approve" ? "Approved. It's live in the book." : "Declined. They'll see your note.");
      location.hash = "#queue";
    } catch (ex) { err.textContent = ex.message; err.hidden = false; view.querySelectorAll("button").forEach((b) => { b.disabled = false; }); }
  };
  view.querySelector("#approveBtn").addEventListener("click", () => decide("approve"));
  view.querySelector("#rejectBtn").addEventListener("click", () => decide("reject"));
  view.querySelector("#editBtn").addEventListener("click", async () => {
    const carried = view.querySelector("#decNote").value;
    await formView({ mode: "review", initial: s.final, back: `#review/${id}`, submitLabel: "Approve with my changes",
      onSubmit: async (data, n) => { await api(`/api/cook-submissions/${id}/decide`, { method: "POST", body: { decision: "approve", note: n || carried, data } }); toast("Approved with your changes."); location.hash = "#queue"; } });
  });
}

async function historyView(id) {
  const [r, h] = await Promise.all([api(`/api/cook-recipes/${id}`), api(`/api/cook-recipes/${id}/versions`)]);
  view.innerHTML = `<a class="rb-back" href="#r/${id}">‹ ${esc(r.title)}</a><div class="rb-head"><div><h2 class="rb-title">Version history</h2><p class="rb-lead">Every approved version is kept. Cooks only ever see the current one (v${r.version}).</p></div></div>
    <div class="rb-versions">${h.versions.map((v) => `<div class="rb-version"><div class="rb-version-head"><div><strong>v${v.version}</strong>${v.version === r.version ? ` <span class="pill pill-ok">Current</span>` : ""}${v.admin_edited ? ` <span class="pill pill-forest">Edited by manager</span>` : ""}<div class="rb-meta">${esc(v.author_name || "")} · approved by ${esc(v.approved_by_name || "")} · ${esc(stamp(v.created_at))}</div><div class="rb-meta">${esc(v.change_summary || "")}</div></div>
      ${v.version > 1 ? `<button class="btn btn-outline btn-sm" type="button" data-show="${v.version}">See changes</button>` : ""}</div><div class="rb-version-diff"></div></div>`).join("")}</div>`;
  view.querySelectorAll("[data-show]").forEach((b) => b.addEventListener("click", async () => {
    const box = b.closest(".rb-version").querySelector(".rb-version-diff");
    if (box.innerHTML) { box.innerHTML = ""; b.textContent = "See changes"; return; }
    try { const d = await api(`/api/cook-recipes/${id}/versions/${b.dataset.show}`); box.innerHTML = diffHtml(d.diff); b.textContent = "Hide changes"; } catch (ex) { toast(ex.message); }
  }));
}

async function mineView() {
  const { submissions } = await api("/api/cook-submissions/mine");
  view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">My suggestions</h2><p class="rb-lead">New recipes and edits you've sent. A manager approves or declines each one.</p></div></div>
    <div class="rb-queue">${submissions.map((s) => `<div class="rb-qcard"><div class="rb-qtop">${typeChip(s.kind)}${pill(s.status)}<span class="rb-meta rb-right">${esc(stamp(s.submitted_at))}</span></div><h3>${esc(s.title)}</h3>
      ${s.note ? `<p class="rb-quote">“${esc(s.note)}”</p>` : ""}${s.decision_note ? `<div class="rb-quote-box"><span>${esc(s.decided_by_name || "A manager")} says</span>“${esc(s.decision_note)}”</div>` : ""}
      ${s.status === "pending" ? `<button class="btn btn-outline btn-sm" type="button" data-withdraw="${s.id}">Withdraw</button>` : ""}${s.status === "approved" && s.recipe_id ? `<a class="btn btn-outline btn-sm" href="#r/${s.recipe_id}">Open recipe</a>` : ""}</div>`).join("") || `<div class="empty-state"><strong>Nothing sent yet</strong>Open a recipe and tap “Suggest an edit”, or suggest a new dish.</div>`}</div>`;
  view.querySelectorAll("[data-withdraw]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Withdraw this suggestion?")) return;
    try { await api(`/api/cook-submissions/${b.dataset.withdraw}/withdraw`, { method: "POST" }); toast("Withdrawn."); await mineView(); } catch (ex) { toast(ex.message); }
  }));
}

const ACTION = { seed: "Starter recipes loaded", submit_new: "Sent a new recipe", submit_edit: "Suggested an edit", withdraw: "Withdrew a suggestion", approve: "Approved", approve_edited: "Approved with changes", reject: "Declined", admin_create: "Added a recipe", admin_edit: "Edited a recipe" };
async function activityView() {
  const { audit } = await api("/api/cook-audit");
  view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Activity</h2><p class="rb-lead">Everything that changes in the cook book: who, what, when.</p></div></div>
    <div class="card"><div class="table-wrap"><table class="rb-audit"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead><tbody>${audit.map((a) => `<tr><td>${esc(stamp(a.at))}</td><td>${esc(a.actor_name || "System")}</td><td>${esc(ACTION[a.action] || a.action)}</td><td>${esc(a.detail || a.recipe_title || "")}</td></tr>`).join("")}</tbody></table></div></div>`;
}

boot().catch((e) => { view.innerHTML = `<div class="empty-state"><strong>No cook recipe book for you yet</strong>${esc(e.message)} A manager adds you to the Cook group and it shows up here.</div>`; });
