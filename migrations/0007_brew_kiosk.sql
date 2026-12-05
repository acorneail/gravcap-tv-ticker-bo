-- Brew iPad: each brewer signs in on the shared device with their name and a short personal PIN.
-- The device itself is a row in `devices` (kind 'brew', from 0006). These tables sit on top of it.

-- A brewer's PIN. Only a salted hash is stored. The brewer sets it from their own signed-in account; managers can clear it, never set or read it.
CREATE TABLE brewer_pins (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  pin_hash TEXT NOT NULL,
  set_at TEXT NOT NULL DEFAULT (datetime('now')),
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);

-- Who is signed in on a brew iPad right now. Ends after 10 minutes without use; the batch stays in progress.
-- device_id has no foreign key on purpose, so this migration doesn't depend on how device rows are managed.
CREATE TABLE brewer_sessions (
  token_hash TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_brewer_sessions_device ON brewer_sessions(device_id);
CREATE INDEX idx_brewer_sessions_user ON brewer_sessions(user_id);
