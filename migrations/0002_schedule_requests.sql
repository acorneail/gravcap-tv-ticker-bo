-- Employee requests to change a scheduled shift
CREATE TABLE schedule_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_member_id TEXT,
  shift_id TEXT NOT NULL,
  shift_start_at TEXT NOT NULL,
  shift_end_at TEXT NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('day_off','different_hours','swap')),
  proposed_start_at TEXT,
  proposed_end_at TEXT,
  swap_team_member_id TEXT,
  note TEXT,
  -- pending | approved | approved_update_square | denied | cancelled
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT,
  decided_by INTEGER REFERENCES users(id),
  square_result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT,
  cancelled_at TEXT
);
CREATE INDEX idx_sched_req_status ON schedule_requests(status, created_at);
CREATE INDEX idx_sched_req_user ON schedule_requests(user_id, created_at);
