// Shared rendering for recipe pages: drink cards, brewing steps, targets.
import { esc, TZ } from "./common.js";
import { TARGET_LABELS, TARGET_KEYS } from "./shared/recipeDiff.js";
import { watchBtn } from "./shared/watch-video.js";

export const ctx = { books: [], user: null, stages: [], equipment: null, groups: [], pending: 0 };

export const utc = (v) => new Date(String(v).replace(" ", "T") + (String(v).endsWith("Z") ? "" : "Z"));
export const stamp = (v) => utc(v).toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const day = (v) => utc(v).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
export const isAdmin = () => ctx.user && ctx.user.role === "admin";

export function amountHtml(i) {
  if (i.ml) return `<span class="rb-amt">${esc(i.oz || "")}</span><span class="rb-ml">${esc(i.ml)} ml</span>`;
  return `<span class="rb-amt">${esc(i.measure || "")}</span><span class="rb-ml"></span>`;
}

export function drinkBody(d) {
  const notes = (d.notes || []).map((n) => `<p class="rb-note">${esc(n)}</p>`).join("");
  return `
    <div class="rb-spec">
      <div><span>Glass</span><strong>${esc(d.glass || "—")}</strong></div>
      <div><span>Technique</span><strong>${esc(d.technique || "—")}</strong></div>
      <div><span>Garnish</span><strong>${esc(d.garnish || "None")}</strong></div>
    </div>
    <h3 class="rb-h3">Ingredients</h3>
    <ul class="rb-ings">${(d.ingredients || []).map((i) => `<li>${amountHtml(i)}<span class="rb-ing-name">${esc(i.name)}</span></li>`).join("")}</ul>
    <h3 class="rb-h3">How to make it</h3>
    <ol class="rb-method">${(d.method || []).map((m) => `<li>${esc(m)}</li>`).join("")}</ol>
    ${notes ? `<h3 class="rb-h3">Notes</h3>${notes}` : ""}
    ${d.source && d.source.url ? `<p class="rb-source">Spec from the <a href="${esc(d.source.url)}" target="_blank" rel="noopener noreferrer">${esc(d.source.name || "source")}</a>. Ounces are converted from ml (30 ml = 1 oz).</p>` : ""}`;
}

export function targetTiles(t = {}) {
  const keys = TARGET_KEYS.filter((k) => t[k]);
  if (!keys.length) return "";
  return `<div class="rb-targets" aria-label="Targets"><div class="rb-targets-label">Targets</div>${keys.map((k) => `<div class="rb-target"><span>${esc(TARGET_LABELS[k])}</span><strong>${esc(t[k])}</strong></div>`).join("")}</div>`;
}

export function ingredientGroups(list = []) {
  const groups = [];
  for (const i of list) {
    let g = groups.find((x) => x.name === i.group);
    if (!g) { g = { name: i.group, items: [] }; groups.push(g); }
    g.items.push(i);
  }
  return groups.map((g) => `<div class="rb-ing-group"><h4>${esc(g.name)}</h4><ul class="rb-ings">${g.items.map((i) => `<li><span class="rb-amt">${esc(i.amount || "")}</span><span class="rb-ing-name">${esc(i.name)}${i.note ? `<em> · ${esc(i.note)}</em>` : ""}</span></li>`).join("")}</ul></div>`).join("");
}

/** Group consecutive steps by stage, keeping each step's overall number. */
export function stageGroups(steps = []) {
  const out = [];
  steps.forEach((s, idx) => {
    const last = out[out.length - 1];
    if (last && last.stage === s.stage) last.steps.push({ ...s, n: idx + 1 });
    else out.push({ stage: s.stage, steps: [{ ...s, n: idx + 1 }] });
  });
  return out;
}

const chips = (s) => `${s.temp ? `<span class="rb-chip">${esc(s.temp)}</span>` : ""}${s.time ? `<span class="rb-chip">${esc(s.time)}</span>` : ""}`;

/** Brewing steps. `videoEdit` (owners, recipe page only) adds the "Add / change video link" button under each step. */
export function stepsHtml(steps, { videoEdit = false } = {}) {
  return stageGroups(steps).map((g, gi) => `
    <section class="rb-stage"><h3 class="rb-stage-title"><span class="rb-stage-num">${gi + 1}</span>${esc(g.stage)}</h3>
      ${g.steps.map((s) => {
        const tools = `${watchBtn(s.video, s.title)}${videoEdit ? `<button type="button" class="btn btn-outline btn-sm wv-edit" data-stepvideo="${esc(s.id)}" data-current="${esc(s.video ? s.video.url : "")}">${s.video ? "Change video link" : "Add video link"}</button>` : ""}`;
        return `<div class="rb-step"><div class="rb-step-n">${s.n}</div><div class="rb-step-body"><div class="rb-step-title">${esc(s.title)}</div>${s.detail ? `<p>${esc(s.detail)}</p>` : ""}<div class="rb-chips">${chips(s)}</div>${tools ? `<div class="rb-step-tools">${tools}</div>` : ""}</div></div>`;
      }).join("")}
    </section>`).join("");
}

export function brewingBody(d, opts = {}) {
  const eq = "";
  return `${targetTiles(d.targets)}
    <h3 class="rb-h3">Ingredients <span class="rb-h3-note">for 7 bbl (217 gal into the fermenter)</span></h3>
    <div class="rb-ing-groups">${ingredientGroups(d.ingredients)}</div>
    <h3 class="rb-h3">Steps <span class="rb-h3-note">${(d.steps || []).length} steps, start to finish</span></h3>
    ${stepsHtml(d.steps, opts)}
    ${(d.assumptions || []).length ? `<div class="rb-callout"><strong>Notes and assumptions</strong><ul>${d.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>` : ""}${eq}`;
}

export function equipmentPanel(eq) {
  if (!eq) return "";
  return `<details class="rb-equipment"><summary>About our brewhouse: what's confirmed and what's assumed</summary>
    <div class="rb-equip-grid">
      <div><h4>Confirmed from public sources</h4><ul>${eq.confirmed.map((c) => `<li>${esc(c.text)}<span class="rb-src">${esc(c.source)}</span></li>`).join("")}</ul></div>
      <div><h4>Assumed (please correct)</h4><ul>${eq.assumed.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>
    </div></details>`;
}

export function pill(status) {
  const m = { pending: ["pill-warn", "Waiting for approval"], approved: ["pill-ok", "Approved"], rejected: ["pill-alert", "Not approved"], withdrawn: ["pill-neutral", "Withdrawn"] }[status] || ["pill-neutral", status];
  return `<span class="pill ${m[0]}">${esc(m[1])}</span>`;
}

export function typeChip(kind) { return `<span class="rb-type rb-type-${kind}">${kind === "new" ? "New recipe" : "Suggested edit"}</span>`; }
