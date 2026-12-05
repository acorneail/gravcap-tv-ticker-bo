-- Guests on a tab: Square customer + loyalty, and the owner's drink safety limits.
-- The guest's usual pace is NOT stored here: it comes from the drink check-in timer's own history (drink_rounds / drink_gaps,
-- customer level), which attaching a loyalty member at the start of the tab now feeds.
ALTER TABLE pos_tabs ADD COLUMN customer_id TEXT;          -- Square customer id (also set on the Square order, so loyalty points can accrue)
ALTER TABLE pos_tabs ADD COLUMN customer_name TEXT;
ALTER TABLE pos_tabs ADD COLUMN customer_phone TEXT;
ALTER TABLE pos_tabs ADD COLUMN loyalty_account_id TEXT;
ALTER TABLE pos_tabs ADD COLUMN loyalty_points_earned INTEGER;
ALTER TABLE pos_tabs ADD COLUMN loyalty_note TEXT;
CREATE INDEX idx_pos_tabs_customer ON pos_tabs(customer_id);

ALTER TABLE bar_tickets ADD COLUMN customer_name TEXT;
ALTER TABLE bar_tickets ADD COLUMN alcohol_warning TEXT;   -- the owner-limit warning the server saw and sent anyway
ALTER TABLE bar_tickets ADD COLUMN alcohol_ack_by TEXT;    -- the bartender who made it anyway

-- Square customers we've looked up (search cache; in sample mode this IS the sample customer list).
CREATE TABLE pos_customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  given_name TEXT,
  family_name TEXT,
  phone TEXT,
  phone_digits TEXT,
  member INTEGER NOT NULL DEFAULT 0,
  loyalty_account_id TEXT,
  points INTEGER,
  is_example INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_pos_customers_phone ON pos_customers(phone_digits);
CREATE INDEX idx_pos_customers_name ON pos_customers(name);

-- Owner safety-limit warnings: shown to a server when ordering, and to the bartender; who went ahead anyway.
CREATE TABLE pos_alcohol_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tab_id INTEGER REFERENCES pos_tabs(id) ON DELETE CASCADE,
  customer_id TEXT,
  customer_name TEXT,
  user_id INTEGER,
  user_name TEXT,
  role TEXT NOT NULL CHECK (role IN ('server','bartender')),
  warnings TEXT NOT NULL,
  overridden INTEGER NOT NULL DEFAULT 0,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_pos_alcohol_log_time ON pos_alcohol_log(created_at);
