-- Party and KaraFun karaoke room reservations (back office only for now; the public website will book into these later).
-- Owners see prices, deposits and revenue. Managers (employees the owner adds to room_managers) run bookings but see no money.

CREATE TABLE rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  price_mode TEXT NOT NULL DEFAULT 'hourly' CHECK (price_mode IN ('hourly','package')),
  hourly_cents INTEGER NOT NULL DEFAULT 0,
  package_cents INTEGER NOT NULL DEFAULT 0,
  package_hours REAL NOT NULL DEFAULT 2,
  deposit_cents INTEGER NOT NULL DEFAULT 0,
  buffer_min INTEGER NOT NULL DEFAULT 30,   -- cleanup/turnover time kept free before and after every booking
  min_hours REAL NOT NULL DEFAULT 1,
  open_time TEXT NOT NULL DEFAULT '16:00',  -- bookable hours each day, for utilization
  close_time TEXT NOT NULL DEFAULT '23:00', -- may be '24:00'
  karafun_device_id TEXT,                   -- KaraFun player/device for this room (for creating sessions later)
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE room_reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  guest_name TEXT NOT NULL,
  guest_phone TEXT,
  guest_email TEXT,
  party_size INTEGER NOT NULL CHECK (party_size > 0),
  occasion TEXT,
  starts_local TEXT NOT NULL,               -- 'YYYY-MM-DDTHH:MM' business time
  starts_at TEXT NOT NULL,                  -- UTC ISO
  ends_local TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'inquiry' CHECK (status IN ('inquiry','held','confirmed','completed','no_show','canceled')),
  held_until TEXT,                          -- a 'held' booking's deadline for the deposit (local date-time)
  quote_cents INTEGER,                      -- owner-only
  deposit_cents INTEGER,                    -- owner-only
  deposit_paid INTEGER NOT NULL DEFAULT 0,  -- set when confirmed (managers see "Confirmed", not the amount)
  deposit_note TEXT,                        -- owner-only (e.g. "Square receipt #...")
  notes TEXT,
  karafun INTEGER NOT NULL DEFAULT 0,       -- wants a KaraFun karaoke session
  karafun_device_id TEXT,
  karafun_session_id TEXT,
  karafun_status TEXT,                      -- not_sent | created | failed (API hookup later)
  cancel_reason TEXT,
  canceled_at TEXT,
  created_by_name TEXT,
  updated_by_name TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_room_res_room_time ON room_reservations(room_id, starts_at);
CREATE INDEX idx_room_res_status ON room_reservations(status, starts_at);

CREATE TABLE room_managers (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  granted_by_name TEXT,
  granted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
