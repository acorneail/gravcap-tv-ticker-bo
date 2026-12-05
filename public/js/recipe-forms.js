// Submit-a-recipe and suggest-an-edit forms (drinks and brewing).
import { api, esc, toast } from "./common.js";
import { ctx, isAdmin } from "./recipe-view.js";
import { drinkToForm, formToDrink, brewingToForm, formToBrewing, DRINK_UNIT_LIST, unitNeedsAmount } from "./shared/recipeForm.js";
import { TARGET_LABELS, TARGET_KEYS } from "./shared/recipeDiff.js";

const DRINK_CATS = ["House drinks", "The Unforgettables", "Contemporary Classics", "New Era Drinks"];
const TECHNIQUES = ["Build", "Stir", "Shake", "Blend", "Muddle & build", "Swizzle"];
const ING_GROUPS = ["Grain", "Hops", "Yeast", "Juice", "Water", "Other"];

function setPath(obj, path, value) {
  const keys = path.split(".");
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]];
  o[keys[keys.length - 1]] = value;
}

const opt = (list, cur) => list.map((x) => `<option${x === cur ? " selected" : ""}>${esc(x)}</option>`).join("");
const field = (label, input, cls = "") => `<label class="filter-field ${cls}"><span>${esc(label)}</span>${input}</label>`;
const inp = (path, val, extra = "") => `<input class="input-control" data-p="${path}" value="${esc(val)}" ${extra} />`;

/**
 * Renders a form into `view`.
 * opts: { mode: 'new'|'edit'|'review', book, recipe?, initial?, back, done(res), onSubmit?(payload, note), submitLabel?, intro? }
 */
export async function renderForm(view, opts) {
  const { mode, book } = opts;
  if (!ctx.books.includes(book)) throw new Error("That recipe book isn't part of your role.");
  const admin = isAdmin();
  let st;
  let templates = [];
  if (mode === "edit") st = book === "drink" ? drinkToForm(opts.recipe.data) : brewingToForm(opts.recipe.data);
  else if (mode === "review") st = book === "drink" ? drinkToForm(opts.initial) : brewingToForm(opts.initial);
  else if (book === "drink") st = { title: "", category: "House drinks", glass: "", technique: "Build", ingredients: [{ name: "", amount: "", unit: "oz" }, { name: "", amount: "", unit: "oz" }], method: "", garnish: "", notes: "", source: null };
  else {
    templates = (await api("/api/recipes?book=brewing")).recipes;
    const base = templates.find((t) => t.kind === "beer") || templates[0];
    const full = base ? await api(`/api/recipes/${base.id}`) : null;
    st = full ? { ...brewingToForm(full.data), title: "", style: "", summary: "", targets: {}, assumptions: "" } : brewingToForm({});
    st.templateId = base ? base.id : "";
  }
  let note = "";
  const title = mode === "review" ? "Edit before approving" : mode === "edit" ? (admin ? `Edit ${opts.recipe.title}` : `Suggest an edit: ${opts.recipe.title}`) : (admin ? (book === "drink" ? "Add a drink" : "Add a brewing recipe") : (book === "drink" ? "Suggest a new drink" : "Suggest a new recipe"));
  const submitLabel = opts.submitLabel || (admin && mode !== "review" ? (mode === "edit" ? "Publish new version" : "Publish recipe") : "Send for approval");

  const banner = mode === "review" ? `<div class="rb-banner">You can change anything below. Approving saves your version, and the person's original suggestion is kept in the record.</div>`
    : admin ? `<div class="rb-banner">As a manager, saving publishes right away${mode === "edit" ? " as a new version. The old version stays in the history" : ""}.</div>`
    : mode === "edit" ? `<div class="rb-banner">A manager reviews your suggestion first. Until then everyone keeps using the current version (v${opts.recipe.version}).</div>`
    : `<div class="rb-banner">A manager reviews new recipes before they appear in the book.</div>`;

  const drinkHtml = () => `
    <div class="rb-form-grid">
      ${field("Drink name", inp("title", st.title, 'maxlength="80" required'), "span2")}
      ${field("Category", `<input class="input-control" data-p="category" list="catList" value="${esc(st.category)}" maxlength="60" /><datalist id="catList">${DRINK_CATS.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>`)}
      ${field("Glass", inp("glass", st.glass, 'maxlength="60" placeholder="e.g. Rocks glass"'))}
      ${field("Technique", `<select class="input-control" data-p="technique">${opt([...new Set([...TECHNIQUES, st.technique])], st.technique)}</select>`)}
      ${field("Garnish", inp("garnish", st.garnish, 'maxlength="500" placeholder="e.g. Orange peel"'))}
    </div>
    <h3 class="rb-h3">Ingredients</h3>
    <div class="rb-rows">${st.ingredients.map((i, n) => `<div class="rb-ing-row">
      ${inp(`ingredients.${n}.name`, i.name, `maxlength="80" placeholder="Ingredient" aria-label="Ingredient ${n + 1}"`)}
      <input class="input-control rb-amt-in" data-p="ingredients.${n}.amount" value="${esc(i.amount)}" inputmode="decimal" placeholder="${unitNeedsAmount(i.unit) ? "Amount" : "—"}" ${unitNeedsAmount(i.unit) ? "" : "disabled"} aria-label="Amount ${n + 1}" />
      <select class="input-control rb-unit" data-p="ingredients.${n}.unit" data-reunit="1" aria-label="Unit ${n + 1}">${opt(DRINK_UNIT_LIST, i.unit)}</select>
      <button class="btn btn-outline btn-sm rb-x" type="button" data-act="del-ing" data-i="${n}" aria-label="Remove ingredient ${n + 1}">✕</button></div>`).join("")}</div>
    <button class="btn btn-outline btn-sm" type="button" data-act="add-ing">+ Add ingredient</button>
    <p class="rb-hint">Use oz or ml for liquids. Ounces are saved with the ml too (30 ml = 1 oz).</p>
    <h3 class="rb-h3">How to make it</h3>
    ${field("One step per line", `<textarea class="input-control" data-p="method" rows="5" placeholder="Add all ingredients to a shaker with ice.&#10;Shake and strain into a chilled glass.">${esc(st.method)}</textarea>`)}
    ${field("Notes (optional, one per line)", `<textarea class="input-control" data-p="notes" rows="2">${esc(st.notes)}</textarea>`)}`;

  const stepCard = (s, n) => `<div class="rb-step-edit" data-step-card="${n}">
      <div class="rb-step-edit-head"><span class="rb-step-n">${n + 1}</span>
        <select class="input-control" data-p="steps.${n}.stage" aria-label="Stage for step ${n + 1}">${ctx.stages.map((x) => `<option${x === s.stage ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>
        <span class="rb-step-tools"><button class="btn btn-outline btn-sm" type="button" data-act="up" data-i="${n}" aria-label="Move step ${n + 1} up" ${n === 0 ? "disabled" : ""}>↑</button><button class="btn btn-outline btn-sm" type="button" data-act="down" data-i="${n}" aria-label="Move step ${n + 1} down" ${n === st.steps.length - 1 ? "disabled" : ""}>↓</button><button class="btn btn-outline btn-sm" type="button" data-act="add-below" data-i="${n}" aria-label="Add a step below step ${n + 1}">+</button><button class="btn btn-outline btn-sm" type="button" data-act="del-step" data-i="${n}" aria-label="Remove step ${n + 1}">✕</button></span></div>
      ${inp(`steps.${n}.title`, s.title, `maxlength="100" placeholder="Step title" aria-label="Title of step ${n + 1}"`)}
      <textarea class="input-control" data-p="steps.${n}.detail" rows="3" maxlength="1500" placeholder="Instructions" aria-label="Instructions for step ${n + 1}">${esc(s.detail)}</textarea>
      <div class="rb-two">${inp(`steps.${n}.temp`, s.temp, 'maxlength="40" placeholder="Temperature (optional)"')}${inp(`steps.${n}.time`, s.time, 'maxlength="40" placeholder="Time (optional)"')}</div></div>`;

  const brewHtml = () => `
    ${mode === "new" ? `<div class="rb-template">${field("Start from", `<select class="input-control" id="tplSel">${templates.map((t) => `<option value="${t.id}"${String(t.id) === String(st.templateId) ? " selected" : ""}>${esc(t.title)}</option>`).join("")}</select>`)}<p class="rb-hint">Copies the ingredients and every step, including cleaning, so you only change what's different. Picking another one replaces what you've entered below.</p></div>` : ""}
    <div class="rb-form-grid">
      ${field("Recipe name", inp("title", st.title, 'maxlength="80" required'), "span2")}
      ${field("Type", `<select class="input-control" data-p="kind"><option value="beer"${st.kind === "beer" ? " selected" : ""}>Beer</option><option value="wine"${st.kind === "wine" ? " selected" : ""}>Wine &amp; cider</option></select>`)}
      ${field("Style", inp("style", st.style, 'maxlength="80" placeholder="e.g. American Brown Ale"'))}
      ${field("Summary", inp("summary", st.summary, 'maxlength="300"'), "span2")}
    </div>
    <h3 class="rb-h3">Targets <span class="rb-h3-note">what we're aiming for, not measured results</span></h3>
    <div class="rb-target-in">${TARGET_KEYS.map((k) => field(TARGET_LABELS[k], inp(`targets.${k}`, st.targets[k] || "", 'maxlength="24"'))).join("")}</div>
    <h3 class="rb-h3">Ingredients <span class="rb-h3-note">for 7 bbl (217 gal)</span></h3>
    <div class="rb-rows">${st.ingredients.map((i, n) => `<div class="rb-bing-row">
      <select class="input-control" data-p="ingredients.${n}.group" aria-label="Group ${n + 1}">${opt(ING_GROUPS, i.group)}</select>
      ${inp(`ingredients.${n}.name`, i.name, `maxlength="100" placeholder="Ingredient" aria-label="Ingredient ${n + 1}"`)}
      ${inp(`ingredients.${n}.amount`, i.amount, `maxlength="40" placeholder="Amount" aria-label="Amount ${n + 1}"`)}
      ${inp(`ingredients.${n}.note`, i.note || "", `maxlength="100" placeholder="When or note" aria-label="Note ${n + 1}"`)}
      <button class="btn btn-outline btn-sm rb-x" type="button" data-act="del-ing" data-i="${n}" aria-label="Remove ingredient ${n + 1}">✕</button></div>`).join("")}</div>
    <button class="btn btn-outline btn-sm" type="button" data-act="add-ing">+ Add ingredient</button>
    <h3 class="rb-h3">Steps <span class="rb-h3-note">${st.steps.length} steps. Must include pre-brew cleaning and post-brew CIP.</span></h3>
    <div class="rb-rows">${st.steps.map(stepCard).join("")}</div>
    <button class="btn btn-outline btn-sm" type="button" data-act="add-step">+ Add step</button>
    <h3 class="rb-h3">Notes and assumptions</h3>
    ${field("One per line (optional)", `<textarea class="input-control" data-p="assumptions" rows="3">${esc(st.assumptions)}</textarea>`)}`;

  function draw(scrollY) {
    view.innerHTML = `
      <a class="rb-back" href="${opts.back}">‹ Cancel</a>
      <div class="rb-head"><div><h2 class="rb-title">${esc(title)}</h2></div></div>
      ${banner}
      <form class="rb-form card" novalidate>
        ${book === "drink" ? drinkHtml() : brewHtml()}
        <h3 class="rb-h3">${mode === "review" ? "Note to the person (optional)" : "What are you changing, and why?"}</h3>
        ${field(mode === "review" ? "Shown to them with the decision" : "Helps the manager approve it faster", `<textarea class="input-control" id="rbNote" rows="2" maxlength="600">${esc(note)}</textarea>`)}
        <p class="error-text" data-error hidden></p>
        <div class="rb-form-actions"><a class="btn btn-outline" href="${opts.back}">Cancel</a><button class="btn btn-primary" type="submit">${esc(submitLabel)}</button></div>
      </form>`;
    if (scrollY !== undefined) window.scrollTo(0, scrollY);
  }
  draw();

  const refocus = (sel) => { const el = view.querySelector(sel); if (el) el.focus(); };
  view.onclick = (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act, i = +b.dataset.i, y = window.scrollY;
    if (act === "add-ing") { st.ingredients.push(book === "drink" ? { name: "", amount: "", unit: "oz" } : { group: "Other", name: "", amount: "", note: "" }); draw(y); refocus(`[data-p="ingredients.${st.ingredients.length - 1}.name"]`); }
    else if (act === "del-ing") { st.ingredients.splice(i, 1); draw(y); }
    else if (act === "add-step") { st.steps.push({ id: "", stage: st.steps.length ? st.steps[st.steps.length - 1].stage : ctx.stages[0], title: "", detail: "", temp: "", time: "" }); draw(y); refocus(`[data-p="steps.${st.steps.length - 1}.title"]`); }
    else if (act === "add-below") { st.steps.splice(i + 1, 0, { id: "", stage: st.steps[i].stage, title: "", detail: "", temp: "", time: "" }); draw(y); refocus(`[data-p="steps.${i + 1}.title"]`); }
    else if (act === "del-step") { st.steps.splice(i, 1); draw(y); }
    else if (act === "up" && i > 0) { [st.steps[i - 1], st.steps[i]] = [st.steps[i], st.steps[i - 1]]; draw(y); }
    else if (act === "down" && i < st.steps.length - 1) { [st.steps[i + 1], st.steps[i]] = [st.steps[i], st.steps[i + 1]]; draw(y); }
  };
  view.oninput = (e) => {
    const t = e.target;
    if (t.id === "rbNote") { note = t.value; return; }
    if (t.dataset && t.dataset.p) setPath(st, t.dataset.p, t.value);
  };
  view.onchange = async (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.reunit) { const y = window.scrollY; draw(y); return; }
    if (t.id === "tplSel") {
      if (!confirm("Replace what you've entered with a copy of this recipe?")) { t.value = st.templateId; return; }
      try { const full = await api(`/api/recipes/${t.value}`); const keepTitle = st.title; st = { ...brewingToForm(full.data), title: keepTitle, style: "", summary: "", targets: {}, assumptions: "", templateId: t.value }; draw(window.scrollY); }
      catch (ex) { toast(ex.message); }
    }
  };
  view.onsubmit = async (e) => {
    e.preventDefault();
    const err = view.querySelector("[data-error]");
    err.hidden = true;
    const btn = view.querySelector("[type=submit]"); btn.disabled = true;
    const data = book === "drink" ? formToDrink(st) : formToBrewing(st);
    try {
      if (opts.onSubmit) { await opts.onSubmit(data, note); return; }
      const body = mode === "edit" ? { kind: "edit", recipe_id: opts.recipe.id, data, note } : { kind: "new", book, data, note };
      const res = await api("/api/recipe-submissions", { method: "POST", body });
      view.onclick = view.oninput = view.onchange = view.onsubmit = null;
      await opts.done({ ...res, book });
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; err.scrollIntoView({ block: "center", behavior: "smooth" }); }
  };
}
