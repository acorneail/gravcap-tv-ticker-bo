-- Gravcap Brewing back office: initial schema
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','employee')),
  password_hash TEXT NOT NULL,
  square_team_member_id TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'employee',
  square_team_member_id TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE login_attempts (
  email TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_login_attempts ON login_attempts(email, at);

CREATE TABLE oauth_tokens (
  provider TEXT PRIMARY KEY,
  access_enc TEXT NOT NULL,
  refresh_enc TEXT,
  expires_at TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE team_members (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  job_title TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  is_example INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE shifts (
  id TEXT PRIMARY KEY,
  team_member_id TEXT,
  location_id TEXT,
  job_title TEXT,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PUBLISHED',
  is_example INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_shifts_member ON shifts(team_member_id, start_at);

CREATE TABLE sales_lines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  business_date TEXT NOT NULL,
  closed_at TEXT,
  team_member_id TEXT,
  item_name TEXT NOT NULL,
  variation_id TEXT,
  category_name TEXT,
  bucket TEXT NOT NULL,
  quantity REAL NOT NULL,
  gross_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  is_void INTEGER NOT NULL DEFAULT 0,
  is_example INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_sales_date ON sales_lines(business_date);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  size_label TEXT NOT NULL,
  bottle_oz REAL NOT NULL,
  bottle_cost_cents INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  is_example INTEGER NOT NULL DEFAULT 0
);

-- How many ounces of a product one Square menu item uses (e.g. Old Fashioned = 2.0 oz bourbon)
CREATE TABLE pour_specs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  square_item_name TEXT NOT NULL,
  oz_per_sale REAL NOT NULL,
  is_example INTEGER NOT NULL DEFAULT 0,
  UNIQUE (product_id, square_item_name)
);

CREATE TABLE bottle_counts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  count_date TEXT NOT NULL,
  count_type TEXT NOT NULL CHECK (count_type IN ('weekly','monthly')),
  counted_by TEXT NOT NULL,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE bottle_count_lines (
  count_id INTEGER NOT NULL REFERENCES bottle_counts(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  bottles REAL NOT NULL,
  note TEXT,
  PRIMARY KEY (count_id, product_id)
);

CREATE TABLE column_mappings (
  vendor TEXT PRIMARY KEY,
  mapping TEXT NOT NULL,
  headers TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor TEXT NOT NULL,
  file_name TEXT NOT NULL,
  invoice_number TEXT,
  invoice_date TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  line_count INTEGER NOT NULL,
  xero_status TEXT NOT NULL DEFAULT 'not_sent',
  xero_invoice_id TEXT,
  created_by INTEGER REFERENCES users(id),
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE upload_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  upload_id INTEGER NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  sku TEXT,
  description TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT,
  units_per_case REAL NOT NULL DEFAULT 1,
  unit_cost_cents INTEGER NOT NULL,
  ext_cents INTEGER NOT NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL
);
CREATE INDEX idx_upload_lines_upload ON upload_lines(upload_id);

INSERT INTO settings (key, value) VALUES
  ('variance_threshold_pct', '8'),
  ('price_alert_pct', '5'),
  ('business_timezone', 'America/Detroit');
