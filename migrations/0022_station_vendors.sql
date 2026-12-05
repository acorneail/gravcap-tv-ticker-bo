-- Vendors the receiving screen picks from. Owner-edited in the back office (Stations). Sample rows are marked.
CREATE TABLE IF NOT EXISTS station_vendors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'bar',          -- bar | food | supplies
  contact TEXT,
  phone TEXT,
  note TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
