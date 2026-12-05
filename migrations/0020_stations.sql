PRAGMA defer_foreign_keys = true;
-- Station iPads: a Manager Station and a Prep Station, each a dedicated, enrolled iPad.
-- 1) Widen devices.kind to allow 'manager' and 'prep'. SQLite can't change a CHECK in place, so devices and
--    device_sessions are rebuilt. Child table first and no DROP of a parent that still has children, so the
--    ON DELETE CASCADE never fires: every existing iPad keeps its id and stays signed in.
CREATE TABLE devices_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('kitchen','server','brew','manager','prep')),
  pair_hash TEXT UNIQUE,
  pair_expires_at TEXT,
  paired_at TEXT,
  last_seen_at TEXT,
  revoked_at TEXT,
  created_by INTEGER,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO devices_v2 (id, name, kind, pair_hash, pair_expires_at, paired_at, last_seen_at, revoked_at, created_by, created_by_name, created_at)
  SELECT id, name, kind, pair_hash, pair_expires_at, paired_at, last_seen_at, revoked_at, created_by, created_by_name, created_at FROM devices;
CREATE TABLE device_sessions_v2 (
  token_hash TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices_v2(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
INSERT INTO device_sessions_v2 (token_hash, device_id, created_at, last_seen_at, expires_at, user_agent)
  SELECT token_hash, device_id, created_at, last_seen_at, expires_at, user_agent FROM device_sessions;
DROP TABLE device_sessions;
DROP TABLE devices;
ALTER TABLE devices_v2 RENAME TO devices;               -- also rewrites device_sessions_v2's REFERENCES to "devices"
ALTER TABLE device_sessions_v2 RENAME TO device_sessions;
CREATE INDEX idx_device_sessions_device ON device_sessions(device_id);

-- 2) Who may sign in at the Manager Station (owners/admins always can). Same personal PIN as the Brew iPad (brewer_pins).
CREATE TABLE station_access (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station TEXT NOT NULL CHECK (station IN ('manager')),
  granted_by INTEGER,
  granted_by_name TEXT,
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, station)
);

-- Who is signed in at a Manager Station right now. Same rules as brewer_sessions: 10 minutes idle, 12 hours max.
CREATE TABLE station_sessions (
  token_hash TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_station_sessions_device ON station_sessions(device_id);

-- 3) Photos taken at a station (receiving damage, prep step pictures). Small JPEGs, resized on the iPad first.
CREATE TABLE station_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mime TEXT NOT NULL,
  data TEXT NOT NULL,                -- base64
  bytes INTEGER NOT NULL,
  purpose TEXT NOT NULL,             -- receiving | prep
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4) Receiving: expected deliveries and what actually arrived.
CREATE TABLE shipments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor TEXT NOT NULL,
  expected_date TEXT NOT NULL,       -- YYYY-MM-DD
  reference TEXT,                    -- PO / order number
  note TEXT,
  status TEXT NOT NULL DEFAULT 'expected' CHECK (status IN ('expected','receiving','received','canceled')),
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  completed_at TEXT,
  received_by_id INTEGER,
  received_by_name TEXT,
  completion_note TEXT,
  is_example INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_shipments_status ON shipments(status, expected_date);

CREATE TABLE shipment_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  qty_expected REAL NOT NULL,
  unit TEXT NOT NULL DEFAULT 'ea',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','short','damaged','substituted')),
  qty_received REAL,
  substitute_name TEXT,
  note TEXT,
  photo_id INTEGER REFERENCES station_photos(id) ON DELETE SET NULL,
  inv_item_id INTEGER,               -- optional link to a shelf-count item (inv_items); received qty adds to its home shelf
  units_per REAL NOT NULL DEFAULT 1, -- e.g. a case of 12 bottles counted in bottles = 12
  checked_by_name TEXT,
  checked_at TEXT
);
CREATE INDEX idx_shipment_items ON shipment_items(shipment_id, position);

-- 5) HR records the Manager Station can see and edit. No pay rates or anything financial lives here on purpose.
CREATE TABLE employee_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone TEXT,
  position TEXT,
  hire_date TEXT,
  birthday TEXT,
  emergency_name TEXT,
  emergency_phone TEXT,
  notes TEXT,
  updated_by_name TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE employee_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('note','writeup','commendation')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_by_id INTEGER,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_employee_notes_user ON employee_notes(user_id, created_at);

CREATE TABLE employee_certifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                -- e.g. ServSafe Food Handler, ServSafe Manager, TIPS
  number TEXT,
  issued_on TEXT,
  expires_on TEXT,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_employee_certs_user ON employee_certifications(user_id);

-- 6) Prep recipes (edited in the owner area) and what the Prep Station makes.
CREATE TABLE prep_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Prep',
  kind TEXT NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard','cooling','portion')),
  yield_qty REAL,
  yield_unit TEXT,
  par REAL NOT NULL DEFAULT 0,       -- how much should be on hand at the start of service, in yield_unit
  portion_target_oz REAL,            -- portion items: target weight per piece
  portion_tolerance_oz REAL,
  shelf_life_hours INTEGER NOT NULL DEFAULT 72,
  storage TEXT,                      -- storage note, e.g. "Walk-in, shelf 2, top"
  location_id INTEGER,               -- default inventory location (inv_locations, kind 'food')
  allergens TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
  steps TEXT NOT NULL DEFAULT '[]',       -- JSON array of { text, type: check|cooling|portion|label, timer_min }
  label_template TEXT NOT NULL DEFAULT 'standard' CHECK (label_template IN ('standard','compact','allergen')),
  label_copies INTEGER NOT NULL DEFAULT 1,
  photo_id INTEGER REFERENCES station_photos(id) ON DELETE SET NULL,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  updated_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A batch is one run of a prep recipe, and afterwards the container(s) it filled: its barcode is its code.
CREATE TABLE prep_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_no TEXT NOT NULL UNIQUE,     -- P-YYMMDD-NN (ad hoc relabel with unknown origin: R-YYMMDD-NN)
  code TEXT NOT NULL UNIQUE,         -- batch_no without dashes; what the barcode encodes
  item_id INTEGER NOT NULL REFERENCES prep_items(id),
  item_name TEXT NOT NULL,
  recipe_snapshot TEXT NOT NULL,     -- the recipe as it was when the batch started
  source TEXT NOT NULL DEFAULT 'recipe' CHECK (source IN ('recipe','adhoc')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','active','used','discarded')),
  started_at TEXT NOT NULL,          -- prep date/time printed on the label
  started_by TEXT NOT NULL,          -- initials
  started_by_id INTEGER,             -- the person who tapped their name at the Prep Station
  started_by_name TEXT,
  step_checks TEXT NOT NULL DEFAULT '{}',   -- JSON { stepIndex: { at, by } }
  cooling TEXT NOT NULL DEFAULT '[]',       -- JSON array of { at, temp_f, by }
  portion_checks TEXT NOT NULL DEFAULT '[]',-- JSON array of scale readings (oz)
  yield_qty REAL,
  yield_unit TEXT,
  portion_count INTEGER,
  qty_remaining REAL,                -- on hand now, in yield_unit
  location_id INTEGER,               -- inv_locations (walk-in, line cooler, freezer)
  location_name TEXT,
  completed_at TEXT,
  completed_by TEXT,
  completed_by_name TEXT,
  use_by TEXT,
  closed_at TEXT,                    -- used up or discarded
  closed_by TEXT,
  close_reason TEXT,
  note TEXT,
  device_id INTEGER
);
CREATE INDEX idx_prep_batches_item ON prep_batches(item_id, status, started_at);
CREATE INDEX idx_prep_batches_status ON prep_batches(status, use_by);

-- Every label printed: from the checklist step, a reprint, or an ad hoc "label fell off / missing" print.
CREATE TABLE prep_labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES prep_batches(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('step','reprint','adhoc')),
  reason TEXT,                       -- ad hoc: fell_off | missing | damaged | other
  reason_note TEXT,
  copies INTEGER NOT NULL,
  printed_by TEXT,
  printed_by_name TEXT,
  station TEXT,
  printed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_prep_labels_batch ON prep_labels(batch_id);

-- Inventory moves on a batch: counted, moved, used up, discarded (with a reason).
CREATE TABLE prep_batch_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES prep_batches(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('made','count','move','used','discard','relabel','shelf_count')),
  qty_before REAL,
  qty_after REAL,
  location_before TEXT,
  location_after TEXT,
  reason TEXT,
  by_name TEXT NOT NULL,
  by_initials TEXT,
  station TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_prep_batch_events ON prep_batch_events(batch_id, at);

-- 7) Shelf counts (Manager Station). Quantities only: no costs live in these tables.
CREATE TABLE inv_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,         -- what the shelf tag barcode encodes, e.g. L0003
  kind TEXT NOT NULL DEFAULT 'bar' CHECK (kind IN ('bar','food')),   -- food: walk-in, line coolers, freezer (counts prep batches)
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE inv_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'Liquor',   -- Liquor | Beer | Keg | Wine | Other
  unit TEXT NOT NULL DEFAULT 'bottle' CHECK (unit IN ('bottle','case','keg','can','each')),
  partial INTEGER NOT NULL DEFAULT 0,        -- 1: count open bottles in tenths (4.3)
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,   -- owner area only: ties to bottle cost
  home_location_id INTEGER REFERENCES inv_locations(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE inv_location_items (
  location_id INTEGER NOT NULL REFERENCES inv_locations(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES inv_items(id) ON DELETE CASCADE,
  par REAL NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (location_id, item_id)
);

CREATE TABLE inv_counts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER NOT NULL REFERENCES inv_locations(id),
  location_name TEXT NOT NULL,
  counted_by_id INTEGER,
  counted_by_name TEXT NOT NULL,
  station TEXT,
  note TEXT,
  submitted_at TEXT NOT NULL,
  short_lines INTEGER NOT NULL DEFAULT 0,
  over_lines INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_inv_counts_loc ON inv_counts(location_id, submitted_at);

CREATE TABLE inv_count_lines (
  count_id INTEGER NOT NULL REFERENCES inv_counts(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  item_id INTEGER REFERENCES inv_items(id),        -- bar locations
  batch_id INTEGER REFERENCES prep_batches(id),    -- food locations: one line per prep batch
  item_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  expected REAL,                     -- null when there was nothing to expect (first count, or an added item)
  expected_basis TEXT,               -- "last count + received" | "last count" | "batch on hand" | "none"
  counted REAL NOT NULL,
  variance REAL,                     -- counted - expected
  added INTEGER NOT NULL DEFAULT 0,  -- found on this shelf but not assigned to it
  expired INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (count_id, line_no)
);

-- Stock movements between counts. Receiving adds 'received' to the item's home shelf; 'usage' is for later (Square depletion).
CREATE TABLE inv_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inv_items(id) ON DELETE CASCADE,
  location_id INTEGER NOT NULL REFERENCES inv_locations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('received','usage')),
  qty REAL NOT NULL,
  shipment_id INTEGER,
  by_name TEXT,
  at TEXT NOT NULL
);
CREATE INDEX idx_inv_moves ON inv_moves(item_id, location_id, at);
