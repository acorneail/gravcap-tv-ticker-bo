// Minimal in-memory D1 stand-in built on node:sqlite, for unit tests.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

export function makeDb() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys = ON;");
  for (const f of readdirSync(new URL("../migrations/", import.meta.url)).sort()) {
    sql.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  }
  const wrap = (text, params = []) => ({
    bind: (...p) => wrap(text, p),
    first: async () => sql.prepare(text).get(...params) ?? null,
    all: async () => ({ results: sql.prepare(text).all(...params) }),
    run: async () => { const r = sql.prepare(text).run(...params); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
    _exec: () => sql.prepare(text).all(...params)
  });
  return {
    prepare: (text) => wrap(text),
    batch: async (stmts) => stmts.map((s) => ({ results: s._exec() })),
    raw: sql
  };
}
