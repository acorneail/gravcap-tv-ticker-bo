-- Drink check-in timer (AWB-16) and web push phone alerts.
-- Square drink orders become "rounds". Gaps between a tab's rounds teach the timer. One quiet nudge per tab goes to that order's server.
-- Privacy: nothing here stores a customer name. A Square customer id is kept only for guests who opted in to rewards.

-- Which Square categories are drinks, grouped into drink types, each with a default "check in after" estimate (minutes).
CREATE TABLE drink_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  categories TEXT NOT NULL DEFAULT '[]',        -- JSON array of Square category names
  default_min INTEGER NOT NULL,                 -- estimate until real data replaces it
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO drink_types (name, categories, default_min, sort) VALUES
  ('Pint',     '["Draft Beer","Beer","Pints","Cans & Bottles","Cider","Seltzer"]', 25, 1),
  ('Cocktail', '["Cocktails","Mixed Drinks","Spirits"]',                           30, 2),
  ('Wine',     '["Wine"]',                                                         35, 3),
  ('Flight',   '["Flights"]',                                                      40, 4),
  ('Other drink', '["Non-Alcoholic","Soda","Beverages"]',                          20, 5);

-- Guests who joined the rewards program. The timer learns a person's pace across visits only for these guests.
CREATE TABLE rewards_optins (
  customer_key TEXT PRIMARY KEY,                -- Square customer id
  opted_in_at TEXT NOT NULL DEFAULT (datetime('now')),
  opted_out_at TEXT,
  source TEXT,
  is_example INTEGER NOT NULL DEFAULT 0
);

-- One row per batch of drinks rung in on a tab.
CREATE TABLE drink_rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  tab_key TEXT NOT NULL,                        -- "c:12" (Cust 12), "t:TABLE 6", "g:<opted-in guest>" or "o:<order id>"
  tab_label TEXT NOT NULL,                      -- "Cust 12 · Table 6": never a name
  business_date TEXT NOT NULL,
  hour_band TEXT NOT NULL,                      -- day | early | evening | late
  placed_at TEXT NOT NULL,                      -- ISO UTC: when it was rung in
  drink_type TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 1,
  server_team_member_id TEXT,
  server_name TEXT,
  customer_key TEXT,                            -- set only when the guest is opted in
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_drink_rounds_tab ON drink_rounds(tab_key, business_date, placed_at);
CREATE INDEX idx_drink_rounds_order ON drink_rounds(order_id);

-- Which Square line items we have already counted, so webhook repeats never make a second round.
CREATE TABLE drink_round_items (
  order_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  round_id INTEGER NOT NULL REFERENCES drink_rounds(id) ON DELETE CASCADE,
  PRIMARY KEY (order_id, uid)
);

-- What the timer learns from: minutes between one round and the next on a tab, minus the pour time.
CREATE TABLE drink_gaps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL REFERENCES drink_rounds(id) ON DELETE CASCADE,
  tab_key TEXT NOT NULL,
  business_date TEXT NOT NULL,
  drink_type TEXT NOT NULL,                     -- the drink that was being finished
  hour_band TEXT NOT NULL,
  interval_min REAL NOT NULL,
  customer_key TEXT,                            -- opted-in guests only; erased if they opt out
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_drink_gaps_tab ON drink_gaps(tab_key, business_date);
CREATE INDEX idx_drink_gaps_house ON drink_gaps(drink_type, hour_band);
CREATE INDEX idx_drink_gaps_customer ON drink_gaps(customer_key);

-- The nudges. At most one pending per tab; each new round replaces the pending one.
CREATE TABLE drink_nudges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL UNIQUE REFERENCES drink_rounds(id) ON DELETE CASCADE,
  tab_key TEXT NOT NULL,
  business_date TEXT NOT NULL,
  order_id TEXT NOT NULL,
  tab_label TEXT NOT NULL,
  drink_type TEXT NOT NULL,
  server_team_member_id TEXT,
  server_name TEXT,
  due_at TEXT NOT NULL,
  interval_min REAL NOT NULL,                   -- minutes after the drink arrives
  interval_source TEXT NOT NULL,                -- default | learned
  basis TEXT NOT NULL DEFAULT '[]',             -- JSON: which levels were used and how many samples each had
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','sending','sent','skipped_new_round','skipped_canceled','skipped_cap','no_login','expired')),
  status_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  ack_at TEXT,
  push_ok INTEGER NOT NULL DEFAULT 0,
  push_total INTEGER NOT NULL DEFAULT 0,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_drink_nudges_due ON drink_nudges(status, due_at);
CREATE INDEX idx_drink_nudges_tab ON drink_nudges(tab_key, business_date);
CREATE INDEX idx_drink_nudges_server ON drink_nudges(server_team_member_id, status);

-- Web push (phone alerts). Generic: drink check-ins today; order ready and temperature alarms use the same table and sender.
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  key_id TEXT NOT NULL,                         -- first characters of the VAPID public key it was made under
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_success_at TEXT,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_push_subs_user ON push_subscriptions(user_id);

CREATE TABLE push_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                           -- drink_checkin | order_ready | temp_alarm | test | ...
  user_id INTEGER,
  title TEXT,
  ok INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_push_log_at ON push_log(at);
