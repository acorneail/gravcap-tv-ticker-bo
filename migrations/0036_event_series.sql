-- Recurring events: a series (weekly, or monthly by nth weekday or day of the month) and one real event
-- row per night. Each night has its own tickets, capacity, sales and (for trivia) room bookings.
-- "No end" keeps a rolling window of upcoming nights; skipped dates stay skipped; an edited night
-- stays as it is when the rest of the series changes.

CREATE TABLE event_series (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  freq TEXT NOT NULL CHECK (freq IN ('weekly','monthly')),
  interval INTEGER NOT NULL DEFAULT 1 CHECK (interval >= 1 AND interval <= 12),
  weekday INTEGER CHECK (weekday BETWEEN 0 AND 6),           -- 0 = Sunday, used for weekly and monthly-nth
  monthly_kind TEXT CHECK (monthly_kind IN ('nth','dom')),    -- monthly only
  nth INTEGER CHECK (nth IN (1, 2, 3, 4, -1)),               -- 1st–4th or last weekday of the month
  month_day INTEGER CHECK (month_day BETWEEN 1 AND 31),      -- day of the month (short months use the last day)
  dtstart_local TEXT NOT NULL,                                -- first night, 'YYYY-MM-DDTHH:MM' in business time
  until_local TEXT,                                           -- last date (YYYY-MM-DD), inclusive; NULL = no end
  duration_min INTEGER,                                       -- end minus start, minutes; NULL = no end time
  doors_offset_min INTEGER,                                   -- doors minus start (usually negative)
  sales_start_offset_min INTEGER,                             -- sales start minus event start; NULL = as soon as published
  sales_end_offset_min INTEGER,                               -- sales end minus event start; NULL = until the event starts
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_free INTEGER NOT NULL DEFAULT 0,
  capacity INTEGER,
  image_id INTEGER,
  email_header_image_id INTEGER,
  email_headline TEXT,
  door_pin_hash TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','canceled')),
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_by_name TEXT,
  updated_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE event_series_ticket_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id INTEGER NOT NULL REFERENCES event_series(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  qty INTEGER NOT NULL CHECK (qty >= 0),
  max_per_order INTEGER NOT NULL DEFAULT 10,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_series_types ON event_series_ticket_types(series_id);

ALTER TABLE events ADD COLUMN series_id INTEGER REFERENCES event_series(id) ON DELETE SET NULL;
ALTER TABLE events ADD COLUMN occurrence_date TEXT;            -- YYYY-MM-DD in business time
-- follows = still matches the series; this_only = edited just this night; skipped = hidden, not a public cancel
ALTER TABLE events ADD COLUMN series_edit TEXT NOT NULL DEFAULT 'follows' CHECK (series_edit IN ('follows','this_only','skipped'));
CREATE UNIQUE INDEX idx_events_series_date ON events(series_id, occurrence_date) WHERE series_id IS NOT NULL;
CREATE INDEX idx_events_series ON events(series_id, starts_at);
