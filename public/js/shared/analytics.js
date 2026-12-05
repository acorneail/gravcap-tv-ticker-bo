// Pure math for Pour Analysis and Liquor Variance. Shared by Worker, browser and tests.

export function round1(n) { return Math.round(n * 10) / 10; }

/**
 * Liquor variance per product.
 * used oz  = (begin bottles + purchased bottles - end bottles) * bottle oz
 * sold oz  = sum(quantity sold * oz per sale) from Square, via pour specs
 * variance = used - sold   (positive = more poured than rung)
 */
export function computeVariance({ products, begin, end, purchasedBottles, soldOz, bartenders = {} }, thresholdPct = 8) {
  const rows = products.map((p) => {
    const b = num(begin[p.id]);
    const e = num(end[p.id]);
    const pur = num(purchasedBottles[p.id]);
    const sold = num(soldOz[p.id]);
    const usedBottles = b + pur - e;
    const usedOz = usedBottles * p.bottle_oz;
    const varOz = usedOz - sold;
    const costPerOz = p.bottle_oz ? (p.bottle_cost_cents || 0) / p.bottle_oz : 0;
    const varCents = Math.round(varOz * costPerOz);
    let varPct = null;
    if (sold > 0) varPct = (varOz / sold) * 100;
    const flagged = varPct === null ? usedOz > 0.5 : varPct >= thresholdPct;
    return {
      product_id: p.id,
      name: p.name,
      size_label: p.size_label,
      begin: b,
      purchased: pur,
      end: e,
      used_bottles: round1(usedBottles),
      used_oz: round1(usedOz),
      sold_oz: round1(sold),
      var_oz: round1(varOz),
      var_cents: varCents,
      var_pct: varPct === null ? null : round1(varPct),
      flagged,
      missing_count: begin[p.id] === undefined || end[p.id] === undefined,
      bartenders: bartenders[p.id] || []
    };
  });
  const totals = rows.reduce(
    (t, r) => {
      t.used_oz += r.used_oz; t.sold_oz += r.sold_oz; t.var_oz += r.var_oz; t.var_cents += r.var_cents;
      if (r.flagged) t.flagged += 1;
      return t;
    },
    { used_oz: 0, sold_oz: 0, var_oz: 0, var_cents: 0, flagged: 0 }
  );
  totals.used_oz = round1(totals.used_oz);
  totals.sold_oz = round1(totals.sold_oz);
  totals.var_oz = round1(totals.var_oz);
  totals.var_pct = totals.sold_oz > 0 ? round1((totals.var_oz / totals.sold_oz) * 100) : null;
  return { rows, totals, threshold_pct: thresholdPct };
}

/** Purchased bottles from upload lines: quantity * units_per_case (cases -> bottles). */
export function purchasedBottlesByProduct(lines) {
  const out = {};
  for (const l of lines) {
    if (!l.product_id) continue;
    out[l.product_id] = (out[l.product_id] || 0) + l.quantity * (l.units_per_case || 1);
  }
  return out;
}

/** Sold ounces from Square sales lines matched to pour specs by item name (case-insensitive). */
export function soldOzByProduct(salesLines, pourSpecs) {
  const byName = new Map();
  for (const s of pourSpecs) {
    const k = s.square_item_name.trim().toLowerCase();
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(s);
  }
  const oz = {};
  const people = {};
  for (const line of salesLines) {
    if (line.is_void) continue;
    const specs = byName.get(String(line.item_name).trim().toLowerCase());
    if (!specs) continue;
    for (const s of specs) {
      oz[s.product_id] = (oz[s.product_id] || 0) + line.quantity * s.oz_per_sale;
      if (line.team_member_id) {
        people[s.product_id] = people[s.product_id] || new Set();
        people[s.product_id].add(line.team_member_id);
      }
    }
  }
  const bartenders = {};
  for (const [pid, set] of Object.entries(people)) bartenders[pid] = [...set];
  return { oz, bartenders };
}

/**
 * Pour analysis: aggregate sales lines into bartender x day cells.
 * Flag rules (relative to the house average $/drink across the filtered set):
 *   flagged: comps >= 8% of sales, or avg $/drink < 85% of house
 *   watch:   comps >= 3% of sales, or avg $/drink < 92% of house
 */
export function aggregatePours(lines, { bucket = "all", teamMemberId = "all" } = {}) {
  const filtered = lines.filter((l) =>
    (bucket === "all" ? ["liquor", "beer", "wine"].includes(l.bucket) : l.bucket === bucket) &&
    (teamMemberId === "all" || l.team_member_id === teamMemberId)
  );
  const cells = new Map();
  for (const l of filtered) {
    const key = `${l.team_member_id || "unassigned"}|${l.business_date}`;
    if (!cells.has(key)) {
      cells.set(key, { team_member_id: l.team_member_id || "unassigned", date: l.business_date, drinks: 0, sales_cents: 0, comps_cents: 0, voids_cents: 0, mix: {} });
    }
    const c = cells.get(key);
    if (l.is_void) { c.voids_cents += l.gross_cents; continue; }
    c.drinks += l.quantity;
    c.sales_cents += l.gross_cents - (l.discount_cents || 0);
    c.comps_cents += l.discount_cents || 0;
    c.mix[l.bucket] = (c.mix[l.bucket] || 0) + l.quantity;
  }
  const list = [...cells.values()];
  const totDrinks = list.reduce((s, c) => s + c.drinks, 0);
  const totSales = list.reduce((s, c) => s + c.sales_cents, 0);
  const houseAvg = totDrinks ? totSales / totDrinks : 0;
  for (const c of list) {
    c.avg_cents = c.drinks ? Math.round(c.sales_cents / c.drinks) : 0;
    c.flag = classifyCell(c, houseAvg);
  }
  list.sort((a, b) => (a.team_member_id + a.date).localeCompare(b.team_member_id + b.date));
  return {
    cells: list,
    totals: {
      drinks: totDrinks,
      sales_cents: totSales,
      comps_cents: list.reduce((s, c) => s + c.comps_cents, 0),
      voids_cents: list.reduce((s, c) => s + c.voids_cents, 0),
      house_avg_cents: Math.round(houseAvg),
      flagged: list.filter((c) => c.flag === "flag").length,
      bartender_days: list.length
    }
  };
}

export function classifyCell(c, houseAvgCents) {
  if (!c.drinks) return "off";
  const gross = c.sales_cents + c.comps_cents;
  const compsRate = gross ? c.comps_cents / gross : 0;
  const avg = c.sales_cents / c.drinks;
  if (compsRate >= 0.08 || (houseAvgCents && avg < houseAvgCents * 0.85)) return "flag";
  if (compsRate >= 0.03 || (houseAvgCents && avg < houseAvgCents * 0.92)) return "watch";
  return "ok";
}

/** Map a Square category / item name to a reporting bucket. */
export function bucketFor(categoryName, itemName = "") {
  const s = `${categoryName || ""} ${itemName || ""}`.toLowerCase();
  if (/\b(wine|prosecco|champagne|cabernet|chardonnay|pinot|riesling|rose|rosé)\b/.test(s)) return "wine";
  if (/\b(beer|draft|draught|ipa|lager|stout|porter|ale|crowler|growler|pilsner|flight|seltzer)\b/.test(s)) return "beer";
  if (/\b(liquor|spirit|spirits|cocktail|cocktails|shot|shots|whiskey|whisky|bourbon|vodka|gin|rum|tequila|mezcal|old fashioned|margarita|martini|mule)\b/.test(s)) return "liquor";
  if (/\b(food|kitchen|burger|fries|wings|sandwich|pizza|app|appetizer|entree|dessert|salad)\b/.test(s)) return "food";
  return "other";
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
