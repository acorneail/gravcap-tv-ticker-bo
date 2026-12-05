// Read-only rendering of one cook recipe. Used by the cook recipe book page and the Kitchen iPad.
import { esc } from "./common.js";

export function cookBody(d) {
  const list = (a) => (a || []).filter(Boolean);
  const safety = list(d.food_safety).map((f) => `<div class="ck-safety"><div class="ck-safety-temp">${esc(f.temp)}</div><div><strong>${esc(f.item)}</strong>${f.note ? `<p>${esc(f.note)}</p>` : ""}</div></div>`).join("");
  return `
    <div class="rb-spec">
      <div><span>Portion</span><strong>${esc(d.portion || "—")}</strong></div>
      <div><span>Category</span><strong>${esc(d.category || "—")}</strong></div>
      <div><span>Holding</span><strong>${esc(d.holding || "Cook to order")}</strong></div>
    </div>
    <h3 class="rb-h3">Ingredients <span class="rb-h3-note">per order</span></h3>
    <ul class="rb-ings ck-ings">${list(d.ingredients).map((i) => `<li><span class="rb-amt">${esc(i.amount || "")}</span><span class="rb-ing-name">${esc(i.name)}</span></li>`).join("")}</ul>
    <h3 class="rb-h3">How to make it</h3>
    <ol class="rb-method">${list(d.method).map((m) => `<li>${esc(m)}</li>`).join("")}</ol>
    ${d.plating ? `<h3 class="rb-h3">Plating</h3><p class="ck-plating">${esc(d.plating)}</p>` : ""}
    ${safety ? `<h3 class="rb-h3">Food safety</h3><div class="ck-safety-list">${safety}</div>` : ""}
    ${list(d.allergens).length ? `<h3 class="rb-h3">Allergens</h3><div class="ck-allergens">${list(d.allergens).map((a) => `<p>${esc(a)}</p>`).join("")}</div>` : ""}
    ${list(d.notes).length ? `<div class="rb-callout"><strong>Notes</strong><ul>${list(d.notes).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
    ${d.source && d.source.url ? `<p class="rb-source">Food-safety temperatures from the <a href="${esc(d.source.url)}" target="_blank" rel="noopener noreferrer">${esc(d.source.name || "FDA Food Code")}</a>. Your county health department's rules have the final word.</p>` : ""}`;
}
