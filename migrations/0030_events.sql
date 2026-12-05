-- Event scheduling and ticket sales (replaces SimpleTix). Owners set events up in the back office; the public
-- tickets page sells them through Square hosted checkout. Numbered 0030+ so it never collides with POS (0011+) or stations (0020+).

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,              -- public URL piece: /tickets/event?e=<slug>
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_local TEXT NOT NULL,             -- wall time in BUSINESS_TZ, 'YYYY-MM-DDTHH:MM' (what the owner typed)
  starts_at TEXT NOT NULL,                -- same instant in UTC ISO (for sorting and comparisons)
  doors_local TEXT,
  doors_at TEXT,
  ends_local TEXT,
  ends_at TEXT,
  capacity INTEGER,                       -- overall cap across all ticket types; NULL = only the per-type quantities
  sales_start_at TEXT,                    -- UTC ISO; NULL = on sale as soon as it's published
  sales_end_at TEXT,                      -- UTC ISO; NULL = until the event starts
  sales_start_local TEXT,
  sales_end_local TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','canceled')),
  image_id INTEGER,
  door_pin_hash TEXT,                     -- optional door PIN (PBKDF2) so door staff without a login can check people in
  cancel_reason TEXT,
  canceled_at TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,   -- sample mode only; never shown when EVENT_TICKETS = "1"
  created_by INTEGER,
  created_by_name TEXT,
  updated_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_events_status_start ON events(status, starts_at);

CREATE TABLE event_ticket_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  qty INTEGER NOT NULL CHECK (qty >= 0),  -- how many of this type can be sold
  max_per_order INTEGER NOT NULL DEFAULT 10,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1       -- a type that already sold can't be deleted, only hidden
);
CREATE INDEX idx_event_types_event ON event_ticket_types(event_id);

-- Event photos, resized in the browser first (JPEG/PNG/WebP, base64 so it works the same in D1 and in tests).
CREATE TABLE event_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER,
  mime TEXT NOT NULL,
  data_b64 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per checkout. 'pending' rows hold their tickets until hold_expires_at so the event can't oversell.
CREATE TABLE event_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,         -- unguessable id in the buyer's "view my tickets" link
  event_id INTEGER NOT NULL REFERENCES events(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','expired','abandoned','refunded')),
  buyer_name TEXT NOT NULL,
  buyer_email TEXT NOT NULL,
  buyer_phone TEXT,
  rewards_opt_in INTEGER NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL,           -- our estimate at checkout; replaced by Square's total once paid
  hold_expires_at TEXT NOT NULL,
  square_order_id TEXT UNIQUE,
  square_payment_link_id TEXT,
  checkout_url TEXT,
  square_payment_id TEXT,
  square_customer_id TEXT,
  loyalty_note TEXT,
  paid_at TEXT,
  oversold INTEGER NOT NULL DEFAULT 0,    -- paid after its hold ran out and the event had filled up: owner should look
  refund_id TEXT,
  refund_cents INTEGER,
  refund_reason TEXT,
  refunded_at TEXT,
  refunded_by_name TEXT,
  last_checked_at TEXT,                   -- last time we asked Square about this order (throttles the confirmation page)
  is_sample INTEGER NOT NULL DEFAULT 0,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_event_orders_event ON event_orders(event_id, status);
CREATE INDEX idx_event_orders_pending ON event_orders(status, hold_expires_at);

CREATE TABLE event_order_items (
  order_id INTEGER NOT NULL REFERENCES event_orders(id) ON DELETE CASCADE,
  ticket_type_id INTEGER NOT NULL REFERENCES event_ticket_types(id),
  name TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_cents INTEGER NOT NULL,
  PRIMARY KEY (order_id, ticket_type_id)
);
CREATE INDEX idx_event_items_type ON event_order_items(ticket_type_id);

-- One row per admission. Made only after Square confirms payment.
CREATE TABLE event_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,              -- 10 characters, Crockford base32 (no I, L, O, U); the QR holds GRAVCAP-T:<code>
  order_id INTEGER NOT NULL REFERENCES event_orders(id),
  event_id INTEGER NOT NULL REFERENCES events(id),
  ticket_type_id INTEGER NOT NULL REFERENCES event_ticket_types(id),
  seq INTEGER NOT NULL,                   -- 1..n within the order
  status TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid','void')),
  void_reason TEXT,
  checked_in_at TEXT,
  checked_in_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_event_tickets_event ON event_tickets(event_id, status);
CREATE INDEX idx_event_tickets_order ON event_tickets(order_id);

-- Every scan at the door, good or bad (for the owner's report and to settle "I was already scanned" arguments).
CREATE TABLE event_checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  ticket_id INTEGER,
  code TEXT,
  result TEXT NOT NULL,                   -- ok | already | wrong_event | refunded | not_found | undone
  by_name TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_event_checkins_event ON event_checkins(event_id, at);

-- Door phones unlocked with an event's door PIN (no staff login). Scoped to that one event; 14 hours.
CREATE TABLE event_door_passes (
  token_hash TEXT PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

-- Public-page rate limiting (checkouts per IP, order lookups per IP).
CREATE TABLE event_rate (
  bucket TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_event_rate ON event_rate(bucket, at);
