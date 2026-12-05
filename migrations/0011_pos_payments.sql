-- Paying a tab: on a Square Terminal (Terminal API checkout tied to the tab's Square order) or at the bartender's register.
-- pos_tabs.state is CHECK-limited to open|canceled, so "paid" is recorded with paid_at (a tab is closed when paid_at is set).
ALTER TABLE pos_tabs ADD COLUMN paid_at TEXT;
ALTER TABLE pos_tabs ADD COLUMN paid_via TEXT;               -- 'terminal' | 'register'
ALTER TABLE pos_tabs ADD COLUMN paid_cents INTEGER;          -- what the guest paid, tip included when Square told us
ALTER TABLE pos_tabs ADD COLUMN tip_cents INTEGER;
ALTER TABLE pos_tabs ADD COLUMN paid_by TEXT;                -- who tapped Pay / Mark paid
ALTER TABLE pos_tabs ADD COLUMN pay_requested_at TEXT;       -- a server flagged "ready to pay at the register"
ALTER TABLE pos_tabs ADD COLUMN pay_requested_by TEXT;
ALTER TABLE pos_tabs ADD COLUMN square_cleanup TEXT;         -- set when a manager closed the tab here but Square's order couldn't be canceled
CREATE INDEX idx_pos_tabs_paid ON pos_tabs(paid_at);

-- Square Terminals, paired through the Devices API (a device code the manager types into the Terminal).
CREATE TABLE pos_terminals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  device_code_id TEXT UNIQUE,          -- Square DeviceCode id
  code TEXT,                           -- the sign-in code shown to the manager
  device_id TEXT,                      -- Square's device id once the Terminal signed in (used for checkouts)
  status TEXT NOT NULL DEFAULT 'UNPAIRED' CHECK (status IN ('UNPAIRED','PAIRED','EXPIRED')),
  pair_by TEXT,                        -- the code stops working after this time
  enabled INTEGER NOT NULL DEFAULT 1,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per Pay-on-Terminal attempt. The idempotency key is made once per attempt, so a double tap can't charge twice.
CREATE TABLE pos_checkouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tab_id INTEGER NOT NULL REFERENCES pos_tabs(id) ON DELETE CASCADE,
  terminal_id INTEGER REFERENCES pos_terminals(id) ON DELETE SET NULL,
  checkout_id TEXT UNIQUE,             -- Square TerminalCheckout id
  idempotency_key TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL,
  device_id TEXT,
  amount_cents INTEGER NOT NULL,       -- the order total we asked the Terminal to collect (tip is added on the Terminal)
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','IN_PROGRESS','CANCEL_REQUESTED','CANCELED','COMPLETED')),
  cancel_reason TEXT,
  payment_ids TEXT NOT NULL DEFAULT '[]',
  paid_cents INTEGER,
  tip_cents INTEGER,
  requested_by TEXT,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_pos_checkouts_tab ON pos_checkouts(tab_id, status);
