// Converts between stored recipe data and the flat shape the edit forms use. Shared with tests.

export const DRINK_UNIT_LIST = ["oz", "ml", "dashes", "bar spoons", "tsp", "tbsp", "drops", "splash", "top up", "to taste", "other"];
const NO_AMOUNT = new Set(["splash", "top up", "to taste"]);
export const unitNeedsAmount = (u) => !NO_AMOUNT.has(u);

export function ingredientToForm(i) {
  if (i.ml) {
    if (Number(i.ml) % 7.5 === 0) return { name: i.name, amount: String(Number(i.ml) / 30), unit: "oz" };
    return { name: i.name, amount: String(i.ml), unit: "ml" };
  }
  const m = String(i.measure || "").trim();
  if (NO_AMOUNT.has(m)) return { name: i.name, amount: "", unit: m };
  const hit = m.match(/^(\d+(?:\.\d+)?)\s+(dash|dashes|bar spoon|bar spoons|tsp|tbsp|drop|drops)$/i);
  if (hit) {
    const u = hit[2].toLowerCase();
    return { name: i.name, amount: hit[1], unit: { dash: "dashes", "bar spoon": "bar spoons", drop: "drops" }[u] || u };
  }
  return { name: i.name, amount: m, unit: "other" };
}

export function drinkToForm(d) {
  return {
    title: d.title || "", category: d.category || "", glass: d.glass || "", technique: d.technique || "",
    ingredients: (d.ingredients || []).map(ingredientToForm), method: (d.method || []).join("\n"),
    garnish: d.garnish === "None" ? "" : d.garnish || "", notes: (d.notes || []).join("\n"), source: d.source || null
  };
}

export function formToDrink(f) {
  return {
    title: f.title, category: f.category, glass: f.glass, technique: f.technique,
    ingredients: f.ingredients.filter((i) => i.name.trim() || String(i.amount).trim()).map((i) => ({ name: i.name, amount: i.amount, unit: i.unit })),
    method: f.method.split("\n").map((x) => x.trim()).filter(Boolean), garnish: f.garnish, notes: f.notes.split("\n").map((x) => x.trim()).filter(Boolean),
    ...(f.source ? { source: f.source } : {})
  };
}

export function brewingToForm(d) {
  return {
    title: d.title || "", kind: d.kind || "beer", style: d.style || "", summary: d.summary || "", targets: { ...(d.targets || {}) },
    ingredients: (d.ingredients || []).map((i) => ({ ...i })), steps: (d.steps || []).map((s) => ({ ...s })), assumptions: (d.assumptions || []).join("\n")
  };
}

export function formToBrewing(f) {
  return {
    title: f.title, kind: f.kind, style: f.style, summary: f.summary, targets: f.targets,
    ingredients: f.ingredients.filter((i) => i.name.trim()), steps: f.steps.filter((s) => s.title.trim()),
    assumptions: f.assumptions.split("\n").map((x) => x.trim()).filter(Boolean)
  };
}
