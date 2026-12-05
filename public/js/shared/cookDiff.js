// Differences between two versions of a cook recipe. Same row shape as recipeDiff.js so the review screen can show both.
import { lcsDiff, summarizeDiff } from "./recipeDiff.js";
export { summarizeDiff };

const str = (v) => (v == null ? "" : String(v));
const ingText = (i) => `${i.amount || ""} ${i.name}`.trim();
const safetyText = (f) => `${f.item}: ${f.temp}`;

function simple(fields, a, b) {
  const out = [];
  for (const [key, label] of fields) {
    const x = str(a?.[key]), y = str(b?.[key]);
    if (x !== y) out.push({ section: "Details", type: !x ? "added" : !y ? "removed" : "changed", label, before: x, after: y });
  }
  return out;
}

function listDiff(section, labelOf, a = [], b = [], textOf) {
  const out = [];
  const used = new Set();
  const map = new Map();
  b.forEach((i, idx) => { const k = labelOf(i).toLowerCase(); if (!map.has(k)) map.set(k, []); map.get(k).push(idx); });
  for (const i of a) {
    const idx = (map.get(labelOf(i).toLowerCase()) || []).find((x) => !used.has(x));
    if (idx === undefined) { out.push({ section, type: "removed", label: labelOf(i), before: textOf(i), after: "" }); continue; }
    used.add(idx);
    if (textOf(i) !== textOf(b[idx])) out.push({ section, type: "changed", label: labelOf(i), before: textOf(i), after: textOf(b[idx]) });
  }
  b.forEach((j, idx) => { if (!used.has(idx)) out.push({ section, type: "added", label: labelOf(j), before: "", after: textOf(j) }); });
  return out;
}

export function diffCook(before, after) {
  const a = before || {}, b = after || {};
  const out = simple([["title", "Name"], ["category", "Category"], ["portion", "Portion"], ["summary", "Summary"], ["plating", "Plating"], ["holding", "Holding"]], a, b);
  out.push(...listDiff("Ingredients", (i) => i.name, a.ingredients, b.ingredients, ingText));
  let ia = 0, ib = 0;
  const steps = [];
  for (const d of lcsDiff(a.method || [], b.method || [])) {
    if (d.op === "same") { ia++; ib++; }
    else if (d.op === "del") { ia++; steps.push({ section: "Steps", type: "removed", label: `Step ${ia} (old)`, before: d.a, after: "" }); }
    else { ib++; steps.push({ section: "Steps", type: "added", label: `Step ${ib}`, before: "", after: d.b }); }
  }
  for (let i = 0; i < steps.length; i++) {
    const c = steps[i], n = steps[i + 1];
    if (c.type === "removed" && n && n.type === "added") { out.push({ section: "Steps", type: "changed", label: n.label, before: c.before, after: n.after }); i++; } else out.push(c);
  }
  out.push(...listDiff("Food safety", (f) => f.item, a.food_safety, b.food_safety, safetyText));
  for (const [key, label] of [["allergens", "Allergens"], ["notes", "Notes"]]) {
    const x = (a[key] || []).join("\n"), y = (b[key] || []).join("\n");
    if (x !== y) out.push({ section: "Details", type: !x ? "added" : !y ? "removed" : "changed", label, before: x, after: y });
  }
  return out;
}
