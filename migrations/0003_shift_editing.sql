-- Manager shift editing: notes, "update in Square" markers, soft-delete and an audit trail.
ALTER TABLE shifts ADD COLUMN note TEXT;
-- NULL | add | edit | remove : a change made in the app that still has to be made in Square
ALTER TABLE shifts ADD COLUMN pending_square TEXT;
ALTER TABLE shifts ADD COLUMN edited_by INTEGER;
ALTER TABLE shifts ADD COLUMN edited_by_name TEXT;
ALTER TABLE shifts ADD COLUMN edited_at TEXT;
ALTER TABLE shifts ADD COLUMN square_result TEXT;

CREATE TABLE shift_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id TEXT NOT NULL,
  action TEXT NOT NULL,            -- add | edit | remove | square_done
  user_id INTEGER,
  user_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  square_result TEXT,
  is_example INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_shift_audit_shift ON shift_audit(shift_id, at);
