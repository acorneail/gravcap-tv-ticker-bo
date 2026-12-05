-- Server ordering from the phone (POS). The Square menu is cached here; each tab is one Square order.
-- Nothing here changes the kitchen tables: a sent order becomes a normal kitchen ticket (same order_id as Square).
CREATE TABLE pos_menu (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  location_id TEXT,
  json TEXT NOT NULL,                  -- normalized menu: categories, items, variations, modifier lists, plus the routing index
  source TEXT NOT NULL,                -- 'square' | 'example'
  fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE pos_tabs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT UNIQUE,                -- Square order id (EX-... in example mode); null until Square answers
  user_id INTEGER NOT NULL REFERENCES users(id),
  user_name TEXT NOT NULL,
  server_team_member_id TEXT,
  tab_name TEXT,
  table_label TEXT,
  ticket_name TEXT,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','canceled')),
  square_version INTEGER,
  order_json TEXT,                     -- last Square order we saw
  total_cents INTEGER NOT NULL DEFAULT 0,
  rounds INTEGER NOT NULL DEFAULT 0,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_pos_tabs_user ON pos_tabs(user_id, state);

-- One row per "Send": the client makes the key when the screen opens, so a retry or a double tap can never send twice.
CREATE TABLE pos_sends (
  client_request_id TEXT PRIMARY KEY,
  tab_id INTEGER REFERENCES pos_tabs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('new','add')),
  items_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'sending' CHECK (state IN ('sending','sent','failed')),
  error TEXT,
  result_json TEXT,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Drinks queue for the bartender. Square only shows API-created orders on the register once they're paid, so drinks
-- from an unpaid tab are shown on this small "Bar" screen instead (and as a phone alert to the bartender).
CREATE TABLE bar_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tab_id INTEGER REFERENCES pos_tabs(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  round_no INTEGER NOT NULL DEFAULT 1,
  tab_label TEXT,
  table_label TEXT,
  server_name TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','canceled')),
  placed_at TEXT NOT NULL,
  done_at TEXT,
  done_by TEXT,
  is_example INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_bar_tickets_status ON bar_tickets(status, placed_at);
CREATE TABLE bar_ticket_items (
  bar_ticket_id INTEGER NOT NULL REFERENCES bar_tickets(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  variation TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  modifiers TEXT NOT NULL DEFAULT '[]',
  done_at TEXT,
  PRIMARY KEY (bar_ticket_id, uid)
);
