import { buildFixtures } from "./fixtures.js";

const EXAMPLE_TABLES = ["sales_lines", "shifts", "team_members", "bottle_counts", "uploads", "pour_specs", "products"];

export async function clearExampleData(db, tables = EXAMPLE_TABLES) {
  await db.batch(tables.map((t) => db.prepare(`DELETE FROM ${t} WHERE is_example = 1`)));
}

async function runBatches(db, stmts) {
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
}

/** Square-side example data only (team, shifts, sales). */
export async function loadSquareExamples(db, fx) {
  await clearExampleData(db, ["sales_lines", "shifts", "team_members"]);
  const stmts = [];
  for (const t of fx.team) {
    stmts.push(db.prepare("INSERT OR REPLACE INTO team_members (id, name, email, job_title, status, is_example) VALUES (?, ?, ?, ?, 'ACTIVE', 1)").bind(t.id, t.name, t.email, t.job));
  }
  for (const s of fx.shifts) {
    stmts.push(db.prepare("INSERT OR REPLACE INTO shifts (id, team_member_id, job_title, start_at, end_at, status, is_example) VALUES (?, ?, ?, ?, ?, 'PUBLISHED', 1)").bind(s.id, s.team_member_id, s.job_title, s.start_at, s.end_at));
  }
  for (const l of fx.sales) {
    stmts.push(db.prepare(
      "INSERT OR REPLACE INTO sales_lines (id, order_id, business_date, team_member_id, item_name, category_name, bucket, quantity, gross_cents, discount_cents, is_void, is_example) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)"
    ).bind(l.id, l.order_id, l.business_date, l.team_member_id, l.item_name, l.category_name, l.bucket, l.quantity, l.gross_cents, l.discount_cents, l.is_void));
  }
  await runBatches(db, stmts);
}

export async function loadExampleData(db, { now = new Date(), tz } = {}) {
  const fx = buildFixtures(now, tz);
  await clearExampleData(db);
  await loadSquareExamples(db, fx);

  const prodIds = {};
  for (const p of fx.products) {
    const existing = await db.prepare("SELECT id FROM products WHERE name = ?").bind(p.name).first();
    if (existing) { prodIds[p.name] = existing.id; continue; }
    const r = await db.prepare("INSERT INTO products (name, size_label, bottle_oz, bottle_cost_cents, is_example) VALUES (?, ?, ?, ?, 1)")
      .bind(p.name, p.size_label, p.bottle_oz, p.bottle_cost_cents).run();
    prodIds[p.name] = r.meta.last_row_id;
  }
  await runBatches(db, fx.pourSpecs.map((s) =>
    db.prepare("INSERT OR IGNORE INTO pour_specs (product_id, square_item_name, oz_per_sale, is_example) VALUES (?, ?, ?, 1)").bind(prodIds[s.product], s.square_item_name, s.oz_per_sale)));

  for (const c of fx.counts) {
    const r = await db.prepare("INSERT INTO bottle_counts (count_date, count_type, counted_by, is_example) VALUES (?, ?, ?, 1)").bind(c.count_date, c.count_type, c.counted_by).run();
    const id = r.meta.last_row_id;
    await runBatches(db, Object.entries(c.bottles).map(([name, b]) =>
      db.prepare("INSERT INTO bottle_count_lines (count_id, product_id, bottles) VALUES (?, ?, ?)").bind(id, prodIds[name], b)));
  }

  for (const u of fx.uploads) {
    const total = u.lines.reduce((s, l) => s + Math.round(l.unit_cost_cents * l.quantity), 0);
    const r = await db.prepare(
      "INSERT INTO uploads (vendor, file_name, invoice_number, invoice_date, total_cents, line_count, xero_status, is_example) VALUES (?, ?, ?, ?, ?, ?, 'not_sent', 1)"
    ).bind(u.vendor, u.file_name, u.invoice_number, u.invoice_date, total, u.lines.length).run();
    const uid = r.meta.last_row_id;
    await runBatches(db, u.lines.map((l) => db.prepare(
      "INSERT INTO upload_lines (upload_id, sku, description, quantity, unit, units_per_case, unit_cost_cents, ext_cents, product_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(uid, l.sku, l.description, l.quantity, l.unit, l.units_per_case || 1, l.unit_cost_cents, Math.round(l.unit_cost_cents * l.quantity), l.product ? prodIds[l.product] : null)));
  }
  return { team: fx.team.length, shifts: fx.shifts.length, sales: fx.sales.length };
}

export async function exampleStatus(db) {
  const rows = await db.batch(EXAMPLE_TABLES.map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE is_example = 1`)));
  const out = {};
  EXAMPLE_TABLES.forEach((t, i) => { out[t] = rows[i].results[0].n; });
  out.any = Object.values(out).some((n) => n > 0);
  return out;
}
