-- Task assignments: owners and managers hand out kitchen prep (from prep recipes) and side work (from an editable list)
-- to a cook or server for a day or a part of a shift, one-off or repeating. Owners also assign inventory counts
-- (a shelf or an area: liquor, beer, walk-in...) to a manager or to themselves. Assignees check items off with their
-- name and the time; prep tasks also complete when that person finishes a batch, counts when every shelf is counted.

CREATE TABLE side_work_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  detail TEXT,
  for_role TEXT NOT NULL DEFAULT 'server' CHECK (for_role IN ('server','cook','any')),
  is_sample INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE task_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('prep','side','count')),
  title TEXT NOT NULL,                       -- what shows on the list ("Pickle chips, portioned", "Roll silverware", "Count: Liquor")
  detail TEXT,                               -- optional note from whoever assigned it ("make 4 qt")
  prep_item_id INTEGER REFERENCES prep_items(id) ON DELETE SET NULL,
  side_work_id INTEGER REFERENCES side_work_items(id) ON DELETE SET NULL,
  location_ids TEXT,                         -- count: JSON array of inv_locations ids
  assignee_id INTEGER NOT NULL REFERENCES users(id),
  assignee_name TEXT NOT NULL,
  shift_part TEXT NOT NULL DEFAULT 'any' CHECK (shift_part IN ('any','open','mid','close')),
  start_date TEXT NOT NULL,                  -- YYYY-MM-DD: the day (one-off) or the first day (repeating); due date for counts
  repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none','daily','weekly')),
  repeat_days TEXT,                          -- weekly: "1,3,5" (0 = Sunday)
  end_date TEXT,                             -- repeating: last day (optional)
  assigned_by_id INTEGER,
  assigned_by_name TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  removed_by_name TEXT,
  removed_at TEXT
);
CREATE INDEX idx_task_assignee ON task_assignments(assignee_id, active);

CREATE TABLE task_completions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES task_assignments(id) ON DELETE CASCADE,
  for_date TEXT NOT NULL,                    -- which day's occurrence
  done_by_id INTEGER,
  done_by_name TEXT NOT NULL,
  done_at TEXT NOT NULL,
  station TEXT,                              -- 'prep' | 'manager' | 'phone' | 'back office'
  note TEXT,
  UNIQUE (assignment_id, for_date)
);
