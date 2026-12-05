import { test } from "node:test";
import assert from "node:assert/strict";
import { computeVariance, purchasedBottlesByProduct, soldOzByProduct, aggregatePours, classifyCell, bucketFor } from "../public/js/shared/analytics.js";

const products = [
  { id: 1, name: "Tito's", size_label: "1.75L", bottle_oz: 59.2, bottle_cost_cents: 3200 },
  { id: 2, name: "Buffalo Trace", size_label: "750ml", bottle_oz: 25.4, bottle_cost_cents: 3000 }
];

test("variance = (begin + purchases - end) * oz - sold oz, flagged at threshold", () => {
  const r = computeVariance({
    products,
    begin: { 1: 4.2, 2: 6.5 }, end: { 1: 4.0, 2: 6.0 },
    purchasedBottles: { 1: 3 }, soldOz: { 1: 168, 2: 12 }
  }, 8);
  const tito = r.rows[0];
  assert.equal(tito.used_oz, 189.4); // 3.2 bottles * 59.2
  assert.equal(tito.var_oz, 21.4);
  assert.equal(tito.var_pct, 12.8); // 21.44 / 168
  assert.equal(tito.flagged, true);
  assert.equal(tito.var_cents, Math.round(21.44 * (3200 / 59.2)));
  const bt = r.rows[1];
  assert.equal(bt.used_oz, 12.7);
  assert.equal(bt.var_pct, 5.8);
  assert.equal(bt.flagged, false);
  assert.equal(r.totals.flagged, 1);
});

test("variance with zero sales but bottles used is flagged; missing counts reported", () => {
  const r = computeVariance({ products: [products[0]], begin: { 1: 2 }, end: {}, purchasedBottles: {}, soldOz: {} });
  assert.equal(r.rows[0].var_pct, null);
  assert.equal(r.rows[0].flagged, true);
  assert.equal(r.rows[0].missing_count, true);
});

test("purchases convert cases to bottles and ignore unlinked lines", () => {
  assert.deepEqual(purchasedBottlesByProduct([
    { product_id: 1, quantity: 2, units_per_case: 6 }, { product_id: 1, quantity: 1, units_per_case: 1 }, { product_id: null, quantity: 9 }
  ]), { 1: 13 });
});

test("sold ounces use pour specs (case-insensitive), skip voids, list bartenders", () => {
  const specs = [{ product_id: 2, square_item_name: "Old Fashioned", oz_per_sale: 2 }, { product_id: 1, square_item_name: "Tito's & Soda", oz_per_sale: 1.5 }];
  const sales = [
    { item_name: "old fashioned", quantity: 3, team_member_id: "a" },
    { item_name: "Tito's & Soda", quantity: 2, team_member_id: "b" },
    { item_name: "Tito's & Soda", quantity: 5, team_member_id: "c", is_void: 1 },
    { item_name: "IPA", quantity: 4, team_member_id: "a" }
  ];
  const r = soldOzByProduct(sales, specs);
  assert.deepEqual(r.oz, { 2: 6, 1: 3 });
  assert.deepEqual(r.bartenders, { 2: ["a"], 1: ["b"] });
});

test("pour aggregation and flag rules", () => {
  const lines = [];
  for (let i = 0; i < 10; i++) lines.push({ team_member_id: "maya", business_date: "2026-11-20", bucket: "beer", quantity: 1, gross_cents: 700, discount_cents: 0 });
  for (let i = 0; i < 10; i++) lines.push({ team_member_id: "jordan", business_date: "2026-11-20", bucket: "liquor", quantity: 1, gross_cents: 700, discount_cents: i < 2 ? 700 : 0 });
  lines.push({ team_member_id: "jordan", business_date: "2026-11-20", bucket: "liquor", quantity: 1, gross_cents: 900, discount_cents: 0, is_void: 1 });
  lines.push({ team_member_id: "maya", business_date: "2026-11-20", bucket: "food", quantity: 1, gross_cents: 1500, discount_cents: 0 });
  const r = aggregatePours(lines);
  const jordan = r.cells.find((c) => c.team_member_id === "jordan");
  const maya = r.cells.find((c) => c.team_member_id === "maya");
  assert.equal(maya.drinks, 10); // food excluded
  assert.equal(maya.flag, "ok");
  assert.equal(jordan.comps_cents, 1400);
  assert.equal(jordan.voids_cents, 900);
  assert.equal(jordan.flag, "flag");
  assert.equal(aggregatePours(lines, { bucket: "beer" }).cells.length, 1);
  assert.equal(aggregatePours(lines, { teamMemberId: "maya" }).totals.drinks, 10);
  assert.equal(classifyCell({ drinks: 10, sales_cents: 6300, comps_cents: 0 }, 700), "watch"); // 630 < 92% of 700 (644)
  assert.equal(classifyCell({ drinks: 0 }, 700), "off");
});

test("bucketFor maps Square categories", () => {
  assert.equal(bucketFor("Draft Beer", "House IPA"), "beer");
  assert.equal(bucketFor("Cocktails", "Oak & Gravel Old Fashioned"), "liquor");
  assert.equal(bucketFor("", "House Cabernet (Glass)"), "wine");
  assert.equal(bucketFor("Kitchen", "Pub Smash Burger"), "food");
  assert.equal(bucketFor("Merch", "T-shirt"), "other");
});
