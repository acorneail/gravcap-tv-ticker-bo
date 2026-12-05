-- Device logins (Kitchen iPad, Server iPad, Brew iPad), Square kitchen tickets, and the cook recipe book.
-- Devices are NOT rows in `users`: they never get a password, can't hold a manager role, and each can open only one screen.

CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('kitchen','server','brew')),
  pair_hash TEXT UNIQUE,                       -- sha256 of the one-time pairing code; cleared once used
  pair_expires_at TEXT,
  paired_at TEXT,
  last_seen_at TEXT,
  revoked_at TEXT,
  created_by INTEGER,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE device_sessions (
  token_hash TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX idx_device_sessions_device ON device_sessions(device_id);

-- One row per Square order that has food on it. Items live in kitchen_ticket_items.
CREATE TABLE kitchen_tickets (
  order_id TEXT PRIMARY KEY,                   -- Square order id (or EX-... for example orders)
  location_id TEXT,
  business_date TEXT NOT NULL,
  order_no INTEGER NOT NULL,                   -- running number for the business day, in the order tickets first arrive
  customer_no TEXT,                            -- digits from the Square ticket name, e.g. "12" from "Cust 12"
  customer_name TEXT,
  server_name TEXT,
  server_team_member_id TEXT,
  table_label TEXT,
  source TEXT,
  square_state TEXT,
  square_version INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','ready','picked_up','canceled')),
  placed_at TEXT NOT NULL,                     -- when the order was created in Square (ISO, UTC); oldest-first sorts on this
  square_updated_at TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  ready_at TEXT,
  ready_by TEXT,
  picked_up_at TEXT,
  picked_up_by TEXT,
  is_example INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_kitchen_tickets_status ON kitchen_tickets(status, placed_at);
CREATE INDEX idx_kitchen_tickets_date ON kitchen_tickets(business_date, order_no);

CREATE TABLE kitchen_ticket_items (
  order_id TEXT NOT NULL REFERENCES kitchen_tickets(order_id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  variation TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  modifiers TEXT,                              -- JSON array of strings
  category TEXT,
  done_at TEXT,
  done_by TEXT,
  PRIMARY KEY (order_id, uid)
);

-- Cook recipe book. Same rules as the drink book (view only, suggest, approve, versions, audit), kept in its own tables
-- because recipes.book is limited to drink/brewing by a CHECK that SQLite can't alter in place.
CREATE TABLE cook_recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  is_seed INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_cook_recipes_title ON cook_recipes(title);

CREATE TABLE cook_recipe_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id INTEGER NOT NULL REFERENCES cook_recipes(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  change_summary TEXT NOT NULL DEFAULT '',
  author_id INTEGER,
  author_name TEXT,
  approved_by INTEGER,
  approved_by_name TEXT,
  admin_edited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (recipe_id, version)
);

CREATE TABLE cook_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('new','edit')),
  recipe_id INTEGER REFERENCES cook_recipes(id) ON DELETE CASCADE,
  base_version INTEGER,
  proposed TEXT NOT NULL,
  approved_data TEXT,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  submitted_by INTEGER NOT NULL,
  submitted_by_name TEXT NOT NULL,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_by INTEGER,
  decided_by_name TEXT,
  decided_at TEXT,
  decision_note TEXT,
  result_recipe_id INTEGER,
  result_version INTEGER
);
CREATE INDEX idx_cook_sub_status ON cook_submissions(status, submitted_at);

CREATE TABLE cook_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor_id INTEGER,
  actor_name TEXT,
  action TEXT NOT NULL,
  recipe_id INTEGER,
  submission_id INTEGER,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_cook_audit_at ON cook_audit(at);
