import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMoneyToCents, parseQuantity, parseDate, guessMapping, mappingFromSaved, mappingToSaved, applyMapping, mappingErrors, headerSignature } from "../public/js/shared/parsers.js";

test("parseMoneyToCents handles $, commas, parentheses and numbers", () => {
  assert.equal(parseMoneyToCents("$1,234.50"), 123450);
  assert.equal(parseMoneyToCents("(12.00)"), -1200);
  assert.equal(parseMoneyToCents("-3.5"), -350);
  assert.equal(parseMoneyToCents(19.999), 2000);
  assert.equal(parseMoneyToCents(""), null);
  assert.equal(parseMoneyToCents("abc"), null);
});

test("parseQuantity", () => {
  assert.equal(parseQuantity("1,200"), 1200);
  assert.equal(parseQuantity(" 2.5 "), 2.5);
  assert.equal(parseQuantity("two"), null);
});

test("parseDate accepts ISO, US, short year, Excel serial; rejects bad dates", () => {
  assert.equal(parseDate("2026-11-25"), "2026-11-25");
  assert.equal(parseDate("11/25/2026"), "2026-11-25");
  assert.equal(parseDate("1/5/26"), "2026-01-05");
  assert.equal(parseDate(46351), "2026-11-25");
  assert.equal(parseDate("2/30/2026"), null);
  assert.equal(parseDate("soon"), null);
});

const SYSCO_HEADERS = ["SUPC", "Item Description", "Pack/Size", "Qty Shipped", "Unit Price", "Extended Price", "Invoice #", "Invoice Date"];

test("guessMapping finds Sysco-style columns", () => {
  const m = guessMapping(SYSCO_HEADERS);
  assert.equal(m.sku, 0);
  assert.equal(m.description, 1);
  assert.equal(m.quantity, 3);
  assert.equal(m.unit_cost, 4);
  assert.equal(m.extended, 5);
  assert.equal(m.invoice_number, 6);
  assert.equal(m.invoice_date, 7);
});

test("saved mapping round-trips by header name even if columns move", () => {
  const saved = mappingToSaved(guessMapping(SYSCO_HEADERS), SYSCO_HEADERS);
  const reordered = ["Invoice Date", "Qty Shipped", "Item Description", "SUPC", "Extended Price", "Unit Price", "Invoice #", "Pack/Size"];
  const m = mappingFromSaved(saved, reordered);
  assert.equal(m.description, 2);
  assert.equal(m.quantity, 1);
  assert.equal(m.unit_cost, 5);
  assert.equal(headerSignature(["A ", "b_c"]), "a|b c");
});

test("applyMapping normalizes lines, fills missing price, skips totals/blank rows", () => {
  const rows = [
    ["7012345", "Boneless Chicken Wings 40 lb", "1/40LB", "2", "$95.80", "", "INV-1", "11/18/2026"],
    ["5501122", "Ground Beef 80/20", "4/10LB", 4, "", "186.00", "INV-1", "11/18/2026"],
    [null, null, null, null, null, null, null, null],
    ["", "Invoice Total", "", "", "", "$377.60", "", ""],
    ["9", "Napkins", "", "lots", "1.00", "", "", ""]
  ];
  const r = applyMapping(rows, guessMapping(SYSCO_HEADERS));
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].ext_cents, 19160);
  assert.equal(r.lines[1].unit_cost_cents, 4650);
  assert.equal(r.totalCents, 19160 + 18600);
  assert.equal(r.invoiceNumber, "INV-1");
  assert.equal(r.invoiceDate, "2026-11-18");
  assert.deepEqual(r.skipped.map((s) => s.reason), ["Total row", "Quantity is not a number"]);
});

test("mappingErrors requires description, quantity and a price column", () => {
  assert.equal(mappingErrors({}).length, 3);
  assert.equal(mappingErrors({ description: 0, quantity: 1, extended: 2 }).length, 0);
});
