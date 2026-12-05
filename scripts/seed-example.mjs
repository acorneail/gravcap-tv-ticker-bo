#!/usr/bin/env node
// Load (or refresh) example staff/sales/uploads into D1. Every row is flagged is_example.
// Usage: node scripts/seed-example.mjs [--remote]
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixtures } from "../src/fixtures.js";

const remote = process.argv.includes("--remote");
const fx = buildFixtures(new Date());
const q = (s) => s == null ? "NULL" : "'" + String(s).replace(/'/g, "''") + "'";
const n = (v) => (v == null || Number.isNaN(v) ? "NULL" : String(v));
const lines = [];
const push = (s) => lines.push(s);

push("DELETE FROM upload_lines WHERE upload_id IN (SELECT id FROM uploads WHERE is_example = 1);");
push("DELETE FROM bottle_count_lines WHERE count_id IN (SELECT id FROM bottle_counts WHERE is_example = 1);");
push("DELETE FROM sales_lines WHERE is_example = 1;");
push("DELETE FROM shifts WHERE is_example = 1;");
push("DELETE FROM team_members WHERE is_example = 1;");
push("DELETE FROM pour_specs WHERE is_example = 1;");
push("DELETE FROM bottle_counts WHERE is_example = 1;");
push("DELETE FROM uploads WHERE is_example = 1;");
push("DELETE FROM products WHERE is_example = 1;");

for (const t of fx.team) {
  push(`INSERT OR REPLACE INTO team_members (id, name, email, job_title, status, is_example) VALUES (${q(t.id)}, ${q(t.name)}, ${q(t.email)}, ${q(t.job)}, 'ACTIVE', 1);`);
}
for (const s of fx.shifts) {
  push(`INSERT OR REPLACE INTO shifts (id, team_member_id, job_title, start_at, end_at, status, is_example) VALUES (${q(s.id)}, ${q(s.team_member_id)}, ${q(s.job_title)}, ${q(s.start_at)}, ${q(s.end_at)}, 'PUBLISHED', 1);`);
}
for (const l of fx.sales) {
  push(`INSERT OR REPLACE INTO sales_lines (id, order_id, business_date, team_member_id, item_name, category_name, bucket, quantity, gross_cents, discount_cents, is_void, is_example) VALUES (${q(l.id)}, ${q(l.order_id)}, ${q(l.business_date)}, ${q(l.team_member_id)}, ${q(l.item_name)}, ${q(l.category_name)}, ${q(l.bucket)}, ${n(l.quantity)}, ${n(l.gross_cents)}, ${n(l.discount_cents)}, ${n(l.is_void)}, 1);`);
}
for (const p of fx.products) {
  push(`INSERT INTO products (name, size_label, bottle_oz, bottle_cost_cents, is_example) VALUES (${q(p.name)}, ${q(p.size_label)}, ${n(p.bottle_oz)}, ${n(p.bottle_cost_cents)}, 1);`);
}
for (const s of fx.pourSpecs) {
  push(`INSERT OR IGNORE INTO pour_specs (product_id, square_item_name, oz_per_sale, is_example) SELECT id, ${q(s.square_item_name)}, ${n(s.oz_per_sale)}, 1 FROM products WHERE name = ${q(s.product)} AND is_example = 1;`);
}
for (const c of fx.counts) {
  push(`INSERT INTO bottle_counts (count_date, count_type, counted_by, is_example) VALUES (${q(c.count_date)}, ${q(c.count_type)}, ${q(c.counted_by)}, 1);`);
  for (const [name, b] of Object.entries(c.bottles)) {
    push(`INSERT INTO bottle_count_lines (count_id, product_id, bottles) SELECT bc.id, p.id, ${n(b)} FROM bottle_counts bc, products p WHERE bc.count_date = ${q(c.count_date)} AND bc.count_type = ${q(c.count_type)} AND bc.is_example = 1 AND p.name = ${q(name)} AND p.is_example = 1;`);
  }
}
for (const u of fx.uploads) {
  const total = u.lines.reduce((s, l) => s + Math.round(l.unit_cost_cents * l.quantity), 0);
  push(`INSERT INTO uploads (vendor, file_name, invoice_number, invoice_date, total_cents, line_count, xero_status, is_example) VALUES (${q(u.vendor)}, ${q(u.file_name)}, ${q(u.invoice_number)}, ${q(u.invoice_date)}, ${n(total)}, ${n(u.lines.length)}, 'not_sent', 1);`);
  for (const l of u.lines) {
    const ext = Math.round(l.unit_cost_cents * l.quantity);
    const prod = l.product
      ? `(SELECT id FROM products WHERE name = ${q(l.product)} AND is_example = 1)`
      : "NULL";
    push(`INSERT INTO upload_lines (upload_id, sku, description, quantity, unit, units_per_case, unit_cost_cents, ext_cents, product_id) SELECT id, ${q(l.sku)}, ${q(l.description)}, ${n(l.quantity)}, ${q(l.unit)}, ${n(l.units_per_case || 1)}, ${n(l.unit_cost_cents)}, ${n(ext)}, ${prod} FROM uploads WHERE file_name = ${q(u.file_name)} AND is_example = 1;`);
  }
}

const dir = mkdtempSync(join(tmpdir(), "gravcap-ex-"));
const file = join(dir, "example.sql");
writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
try {
  execFileSync("npx", ["wrangler", "d1", "execute", "DB", remote ? "--remote" : "--local", "--file", file, "--yes"], {
    stdio: "inherit",
    env: process.env
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`Example data loaded (${remote ? "live" : "local"}): ${fx.team.length} team, ${fx.shifts.length} shifts, ${fx.sales.length} sales lines.`);
