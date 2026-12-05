// Recipe Books: drink book, brewing book, batches. Forms, approvals and batch screens live in sibling modules.
import { api, esc, toast, signOut } from "./common.js";
import { ctx, isAdmin, stamp, drinkBody, brewingBody, equipmentPanel } from "./recipe-view.js";
import { renderBatchList, renderNewBatch, renderBatch, stopLive } from "./batches.js";
import { renderForm } from "./recipe-forms.js";
import { renderQueue, renderReview, renderMine, renderActivity, renderHistory } from "./recipe-queue.js";

const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
document.getElementById("signOutBtn").addEventListener("click", signOut);

const BOOK_NAME = { drink: "Drink Recipes", brewing: "Brewing" };
const BOOK_ROUTE = { drink: "drinks", brewing: "brewing" };

async function boot() {
  const me = await api("/api/me");
  if (!me.user) { location.href = "/login.html"; return; }
  const info = await api("/api/recipes/books");
  Object.assign(ctx, { user: info.user, books: info.books, stages: info.stages, equipment: info.equipment, groups: info.groups, pending: info.pending || 0 });
  document.getElementById("adminLink").hidden = !isAdmin();
  document.getElementById("scheduleLink").hidden = isAdmin();
  window.addEventListener("hashchange", route);
  route();
}

function drawTabs(active) {
  const items = [];
  for (const b of ctx.books) { items.push([BOOK_ROUTE[b], BOOK_NAME[b]]); if (b === "brewing") items.push(["batches", "Batches"]); }
  if (isAdmin()) { items.push(["queue", "Approvals", ctx.pending]); items.push(["activity", "Activity"]); }
  else if (ctx.books.length) items.push(["mine", "My suggestions"]);
  tabs.innerHTML = items.map(([r, label, n]) => `<a class="rb-tab${active === r ? " active" : ""}" href="#${r}">${esc(label)}${n ? `<span class="nav-badge">${n}</span>` : ""}</a>`).join("");
}

async function refreshPending() {
  if (!isAdmin()) return;
  try { ctx.pending = (await api("/api/recipes/books")).pending || 0; } catch { /* keep old count */ }
}

function parts() { const [r, a, b] = location.hash.replace(/^#/, "").split("/"); return { r: r || "", a, b }; }

async function route() {
  const { r, a, b } = parts();
  const first = ctx.books[0] ? BOOK_ROUTE[ctx.books[0]] : isAdmin() ? "queue" : "";
  const name = r || first;
  window.scrollTo(0, 0);
  stopLive();
  const done = (tab) => { drawTabs(tab); };
  try {
    if (!ctx.books.length && !isAdmin()) {
      drawTabs(""); view.innerHTML = `<div class="empty-state"><strong>No recipe book for you yet</strong>A manager adds you to a group (bartender or brewer) and the matching book shows up here.</div>`; return;
    }
    view.innerHTML = `<p class="muted">Loading…</p>`;
    if (name === "drinks") { done("drinks"); await listView("drink"); }
    else if (name === "brewing") { done("brewing"); await listView("brewing"); }
    else if (name === "drink" || name === "brew") { done(name === "drink" ? "drinks" : "brewing"); await detailView(+a); }
    else if (name === "batches") { done("batches"); await renderBatchList(view); }
    else if (name === "newbatch") { done("batches"); await renderNewBatch(view, +a || null); }
    else if (name === "batch") { done("batches"); await renderBatch(view, +a); }
    else if (name === "new") { done(BOOK_ROUTE[a] || ""); await renderForm(view, { mode: "new", book: a, back: `#${BOOK_ROUTE[a]}`, done: afterSubmit }); }
    else if (name === "edit") { done(""); await editView(+a); }
    else if (name === "history") { done(""); await renderHistory(view, +a); }
    else if (name === "queue" && isAdmin()) { await refreshPending(); done("queue"); await renderQueue(view, a); }
    else if (name === "review" && isAdmin()) { done("queue"); await renderReview(view, +a, afterDecision); }
    else if (name === "activity" && isAdmin()) { done("activity"); await renderActivity(view); }
    else if (name === "mine") { done("mine"); await renderMine(view); }
    else { location.hash = "#" + first; }
  } catch (e) {
    view.innerHTML = `<div class="card"><p class="error-text">${esc(e.message)}</p><p><a class="btn btn-outline btn-sm" href="#${first}">Back</a></p></div>`;
  }
}

async function afterSubmit(res) {
  await refreshPending();
  if (res.status === "approved") { toast("Saved. It's live in the book."); location.hash = res.recipe_id ? `#${res.book === "brewing" ? "brew" : "drink"}/${res.recipe_id}` : "#"; }
  else { toast("Sent for approval. Everyone keeps seeing the current version until a manager approves."); location.hash = "#mine"; }
}
async function afterDecision() { await refreshPending(); location.hash = "#queue"; }

// ---------- lists ----------
async function listView(book) {
  const { recipes } = await api(`/api/recipes?book=${book}`);
  const addLabel = isAdmin() ? (book === "drink" ? "+ Add a drink" : "+ Add a recipe") : (book === "drink" ? "+ Suggest a new drink" : "+ Suggest a new recipe");
  if (book === "drink") {
    const cats = ["All", ...new Set(recipes.map((r) => r.category))];
    let cat = "All", q = "";
    const draw = () => {
      const list = recipes.filter((r) => (cat === "All" || r.category === cat) && (!q || (r.title + " " + r.preview.line).toLowerCase().includes(q)));
      view.querySelector("#rbList").innerHTML = list.map((r) => `<a class="rb-card" href="#drink/${r.id}"><div class="rb-card-top"><h3>${esc(r.title)}</h3>${r.version > 1 ? `<span class="rb-ver">v${r.version}</span>` : ""}</div><div class="rb-card-meta">${esc(r.category)} · ${esc(r.preview.glass)}</div><p>${esc(r.preview.line)}</p></a>`).join("") || `<div class="empty-state"><strong>No drinks match</strong>Try a different word.</div>`;
      view.querySelector("#rbCount").textContent = `${list.length} drink${list.length === 1 ? "" : "s"}`;
    };
    view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Drink Recipes</h2><p class="rb-lead">The IBA official cocktail list, plus our house drinks. Tap a drink for the full spec.</p></div><a class="btn btn-primary" href="#new/drink">${addLabel}</a></div>
      <div class="rb-filters"><input class="input-control rb-search" id="rbSearch" type="search" placeholder="Search drinks or ingredients" aria-label="Search drinks" />
        <div class="rb-cats" role="group" aria-label="Category">${cats.map((c) => `<button type="button" class="rb-cat${c === "All" ? " active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}</div><span class="muted small" id="rbCount"></span></div>
      <div class="rb-grid" id="rbList"></div>`;
    view.querySelector("#rbSearch").addEventListener("input", (e) => { q = e.target.value.trim().toLowerCase(); draw(); });
    view.querySelector(".rb-cats").addEventListener("click", (e) => { const b = e.target.closest("[data-cat]"); if (!b) return; cat = b.dataset.cat; view.querySelectorAll(".rb-cat").forEach((x) => x.classList.toggle("active", x === b)); draw(); });
    draw();
    return;
  }
  let kind = "all";
  const draw = () => {
    const list = recipes.filter((r) => kind === "all" || r.kind === kind);
    view.querySelector("#rbList").innerHTML = list.map((r) => { const t = r.preview.targets || {}; return `<a class="rb-card" href="#brew/${r.id}"><div class="rb-card-top"><h3>${esc(r.title)}</h3><span class="rb-ver">v${r.version}</span></div><div class="rb-card-meta">${esc(r.preview.style || "")}</div>
      <div class="rb-mini-targets">${["og", "fg", "abv", "ibu"].filter((k) => t[k]).map((k) => `<span><i>${k.toUpperCase()}</i>${esc(t[k])}</span>`).join("")}</div><p>${r.preview.steps} steps · ${r.kind === "beer" ? "Beer" : "Wine & cider"}</p></a>`; }).join("") || `<div class="empty-state"><strong>Nothing here</strong>No recipes in this group yet.</div>`;
  };
  view.innerHTML = `<div class="rb-head"><div><h2 class="rb-title">Brewing</h2><p class="rb-lead">One master recipe for everyone, scaled to our 7 bbl system. Open a recipe to read it, or tap New Batch to brew one.</p></div><div class="rb-actions"><a class="btn btn-primary bt-newbtn" href="#newbatch">+ New Batch</a><a class="btn btn-outline" href="#new/brewing">${addLabel}</a></div></div>
    ${equipmentPanel(ctx.equipment)}
    <div class="rb-filters"><div class="segmented" role="group" aria-label="Type">${[["all", "All"], ["beer", "Beer"], ["wine", "Wine & cider"]].map(([k, l]) => `<button type="button" class="seg-btn${k === "all" ? " active" : ""}" data-kind="${k}">${l}</button>`).join("")}</div></div>
    <div class="rb-grid" id="rbList"></div>`;
  view.querySelector(".segmented").addEventListener("click", (e) => { const b = e.target.closest("[data-kind]"); if (!b) return; kind = b.dataset.kind; view.querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b)); draw(); });
  draw();
}

// ---------- detail ----------
async function detailView(id) {
  const r = await api(`/api/recipes/${id}`);
  const book = r.book, d = r.data;
  const admin = isAdmin();
  const back = `#${BOOK_ROUTE[book]}`;
  const editLabel = admin ? "Edit" : "Suggest an edit";
  const open = book === "brewing" ? (await api(`/api/batches?status=active&recipe_id=${id}`)).batches : [];
  view.innerHTML = `
    <a class="rb-back" href="${back}">‹ ${esc(BOOK_NAME[book])}</a>
    <div class="rb-head"><div>
      <h2 class="rb-title">${esc(r.title)}</h2>
      <div class="rb-sub"><span class="pill pill-forest">${esc(r.category)}</span>${book === "brewing" ? `<span class="rb-meta">${esc(d.style || "")}</span><span class="rb-meta">7 bbl · 217 gal</span>` : ""}<span class="rb-ver">v${r.version}</span>${admin && r.version_count > 1 ? `<a class="rb-link" href="#history/${id}">Version history (${r.version_count})</a>` : ""}</div>
      ${d.summary ? `<p class="rb-lead">${esc(d.summary)}</p>` : ""}
    </div>
    <div class="rb-actions">${book === "brewing" ? `<a class="btn btn-primary bt-newbtn" href="#newbatch/${id}">+ New Batch</a>` : ""}<a class="btn btn-outline" href="#edit/${id}">${editLabel}</a></div></div>
    ${open.length ? `<div class="rb-open-days"><strong>Batches in progress</strong>${open.map((x) => `<a class="rb-open-day" href="#batch/${x.id}"><span>${esc(x.batch_code)} · ${esc(x.vessel || "no tank")} · ${esc(x.brewers)}</span><span class="pill pill-warn">${x.done}/${x.total} done${x.version !== r.version ? ` · v${x.version}` : ""}</span></a>`).join("")}</div>` : ""}
    <div class="rb-body">${book === "drink" ? drinkBody(d) : brewingBody(d, { videoEdit: admin })}</div>
    ${book === "brewing" ? equipmentPanel(r.equipment) : ""}`;
  // Owners: a "Watch video" link per brewing step (shows on the Brew iPad checklist). Blank removes it.
  view.querySelectorAll("[data-stepvideo]").forEach((b) => b.addEventListener("click", async () => {
    const url = prompt("Video link for this step (YouTube works best; unlisted is fine). Leave blank to remove it.", b.dataset.current || "");
    if (url === null) return;
    try { const res = await api(`/api/recipes/${id}/step-videos/${encodeURIComponent(b.dataset.stepvideo)}`, { method: "PUT", body: { video_url: url } }); toast(res.video_url ? "Video saved." : "Video removed."); await detailView(id); }
    catch (e) { toast(e.message); }
  }));
}

async function editView(id) {
  const r = await api(`/api/recipes/${id}`);
  await renderForm(view, { mode: "edit", book: r.book, recipe: r, back: `#${r.book === "brewing" ? "brew" : "drink"}/${id}`, done: afterSubmit });
}

boot().catch((e) => { view.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; });
