// Pure helpers for recipes. Shared by the Worker, the browser and tests.

export const TARGET_LABELS = { og: "OG", fg: "FG", abv: "ABV", ibu: "IBU", srm: "SRM", co2: "CO2", ph: "pH", ta: "TA" };
export const TARGET_KEYS = Object.keys(TARGET_LABELS);

const FR = [[0, ""], [1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [3 / 8, "⅜"], [1 / 2, "½"], [5 / 8, "⅝"], [2 / 3, "⅔"], [3 / 4, "¾"], [7 / 8, "⅞"], [1, ""]];

/** ml -> bar-friendly ounces ("1½ oz"), at the bar convention of 30 ml = 1 oz. */
export function mlToOzText(ml) {
  const oz = Number(ml) / 30;
  if (!Number.isFinite(oz) || oz <= 0) return "";
  let whole = Math.floor(oz);
  const frac = oz - whole;
  const best = FR.reduce((a, b) => (Math.abs(b[0] - frac) < Math.abs(a[0] - frac) ? b : a));
  let sym = best[1];
  if (best[0] === 1) { whole += 1; sym = ""; }
  if (!whole && !sym) sym = "⅛";
  return `${whole || ""}${sym} oz`;
}

export function ozToMl(oz) { return Math.round(Number(oz) * 30 * 2) / 2; }

/** Human text for one drink ingredient amount. */
export function amountText(ing) {
  if (ing.ml) return `${ing.oz || mlToOzText(ing.ml)} (${ing.ml} ml)`;
  return ing.measure || "";
}

function eq(a, b) { return JSON.stringify(a ?? null) === JSON.stringify(b ?? null); }
function str(v) { return v == null ? "" : String(v); }

/** Longest-common-subsequence diff of two string arrays -> [{op:'same'|'del'|'add', a?, b?}] */
export function lcsDiff(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: "same", a: a[i], b: b[j] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ op: "del", a: a[i] }); i++; }
    else { out.push({ op: "add", b: b[j] }); j++; }
  }
  while (i < n) out.push({ op: "del", a: a[i++] });
  while (j < m) out.push({ op: "add", b: b[j++] });
  return out;
}

/** Word-level diff for showing exactly what changed inside a sentence. -> [{op, text}] */
export function wordDiff(before, after) {
  const a = str(before).split(/(\s+)/).filter((x) => x !== "");
  const b = str(after).split(/(\s+)/).filter((x) => x !== "");
  return lcsDiff(a, b).map((d) => ({ op: d.op, text: d.op === "add" ? d.b : d.a }));
}

function describeIngredient(book, i) {
  if (book === "drink") return `${amountText(i)} ${i.name}`.trim();
  return `${i.amount || ""} ${i.name}${i.note ? ` (${i.note})` : ""}`.trim();
}
const ingKey = (book, i) => (book === "drink" ? String(i.name).trim().toLowerCase() : `${String(i.group || "").toLowerCase()}|${String(i.name).trim().toLowerCase()}`);

function diffIngredients(book, a = [], b = []) {
  const out = [];
  const used = new Set();
  const bMap = new Map();
  b.forEach((i, idx) => { const k = ingKey(book, i); if (!bMap.has(k)) bMap.set(k, []); bMap.get(k).push(idx); });
  for (const i of a) {
    const k = ingKey(book, i);
    const list = bMap.get(k);
    const idx = list && list.find((x) => !used.has(x));
    if (idx === undefined) { out.push({ section: "Ingredients", type: "removed", label: i.name, before: describeIngredient(book, i), after: "" }); continue; }
    used.add(idx);
    const j = b[idx];
    if (describeIngredient(book, i) !== describeIngredient(book, j)) out.push({ section: "Ingredients", type: "changed", label: i.name, before: describeIngredient(book, i), after: describeIngredient(book, j) });
  }
  b.forEach((j, idx) => { if (!used.has(idx)) out.push({ section: "Ingredients", type: "added", label: j.name, before: "", after: describeIngredient(book, j) }); });
  return out;
}

function diffSimpleFields(fields, a, b, section = "Details") {
  const out = [];
  for (const [key, label] of fields) {
    const x = str(a?.[key]), y = str(b?.[key]);
    if (x !== y) out.push({ section, type: !x ? "added" : !y ? "removed" : "changed", label, before: x, after: y });
  }
  return out;
}

/**
 * Structured differences between two versions of a recipe (data objects).
 * Each change: { section, type: added|removed|changed|moved, label, before, after, stage? }
 */
export function diffRecipe(book, before, after) {
  const a = before || {}, b = after || {};
  const out = [];
  if (book === "drink") {
    out.push(...diffSimpleFields([["title", "Name"], ["category", "Category"], ["glass", "Glass"], ["technique", "Method"], ["garnish", "Garnish"]], a, b));
    out.push(...diffIngredients("drink", a.ingredients, b.ingredients));
    let ia = 0, ib = 0;
    for (const d of lcsDiff(a.method || [], b.method || [])) {
      if (d.op === "same") { ia++; ib++; }
      else if (d.op === "del") { ia++; out.push({ section: "Steps", type: "removed", label: `Step ${ia} (old)`, before: d.a, after: "" }); }
      else if (d.op === "add") { ib++; out.push({ section: "Steps", type: "added", label: `Step ${ib}`, before: "", after: d.b }); }
    }
    const na = (a.notes || []).join("\n"), nb = (b.notes || []).join("\n");
    if (na !== nb) out.push({ section: "Details", type: !na ? "added" : !nb ? "removed" : "changed", label: "Notes", before: na, after: nb });
    return pairSteps(out);
  }
  out.push(...diffSimpleFields([["title", "Name"], ["style", "Style"], ["kind", "Type"], ["summary", "Summary"]], a, b));
  for (const k of TARGET_KEYS) {
    const x = str(a.targets?.[k]), y = str(b.targets?.[k]);
    if (x !== y) out.push({ section: "Targets", type: !x ? "added" : !y ? "removed" : "changed", label: TARGET_LABELS[k], before: x, after: y });
  }
  out.push(...diffIngredients("brewing", a.ingredients, b.ingredients));
  const as = a.steps || [], bs = b.steps || [];
  const bById = new Map(bs.map((s, i) => [s.id, { s, i }]));
  const aIds = new Set(as.map((s) => s.id));
  for (const s of as) {
    const hit = bById.get(s.id);
    if (!hit) { out.push({ section: "Steps", type: "removed", label: s.title, stage: s.stage, before: stepText(s), after: "" }); continue; }
    const t = hit.s;
    for (const [key, label] of [["stage", "Stage"], ["title", "Title"], ["detail", "Instructions"], ["temp", "Temperature"], ["time", "Time"]]) {
      if (str(s[key]) !== str(t[key])) out.push({ section: "Steps", type: "changed", label: `${t.title || s.title}: ${label}`, stage: t.stage, before: str(s[key]), after: str(t[key]) });
    }
  }
  for (const t of bs) if (!aIds.has(t.id)) out.push({ section: "Steps", type: "added", label: t.title, stage: t.stage, before: "", after: stepText(t) });
  // reordering of steps that exist in both
  const common = as.filter((s) => bById.has(s.id)).map((s) => s.id);
  const commonB = bs.filter((s) => aIds.has(s.id)).map((s) => s.id);
  if (!eq(common, commonB)) {
    const moved = lcsDiff(common, commonB).filter((d) => d.op === "add").map((d) => d.b);
    for (const id of moved) {
      const t = bById.get(id).s;
      out.push({ section: "Steps", type: "moved", label: t.title, stage: t.stage, before: "", after: `Now step ${bById.get(id).i + 1}` });
    }
  }
  const aa = (a.assumptions || []).join("\n"), ab = (b.assumptions || []).join("\n");
  if (aa !== ab) out.push({ section: "Details", type: !aa ? "added" : !ab ? "removed" : "changed", label: "Notes and assumptions", before: aa, after: ab });
  return out;
}

function stepText(s) { return [s.title, s.detail].filter(Boolean).join(": "); }

// Fold an adjacent removed+added drink step into one "changed" row so edits read naturally.
function pairSteps(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i], n = list[i + 1];
    if (c.section === "Steps" && c.type === "removed" && n && n.section === "Steps" && n.type === "added") { out.push({ section: "Steps", type: "changed", label: n.label, before: c.before, after: n.after }); i++; }
    else out.push(c);
  }
  return out;
}

export function summarizeDiff(changes) {
  const c = { added: 0, removed: 0, changed: 0, moved: 0 };
  for (const x of changes) c[x.type] = (c[x.type] || 0) + 1;
  const parts = [];
  if (c.changed) parts.push(`${c.changed} changed`);
  if (c.added) parts.push(`${c.added} added`);
  if (c.removed) parts.push(`${c.removed} removed`);
  if (c.moved) parts.push(`${c.moved} moved`);
  return parts.join(", ") || "No changes";
}
