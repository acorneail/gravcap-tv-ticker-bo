-- HR documents (AWB-17): employee handbook and acknowledgment, owner-uploaded PDFs, e-signatures, countersigning,
-- required-document gate, unsigned clock-in alerts, and the "W-4 / MI-W4 done in Xero" checklist item.
-- Privacy: no W-4, MI-W4, SSN or bank data is ever stored here. Tax forms are completed in Xero's own portal.

CREATE TABLE hr_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('handbook','acknowledgment','upload')),
  requirement TEXT NOT NULL DEFAULT 'read' CHECK (requirement IN ('read','sign')),   -- read-only, or signature required
  version INTEGER NOT NULL DEFAULT 1,
  effective_date TEXT,                           -- YYYY-MM-DD
  prereq_slug TEXT,                              -- must be opened before this one can be signed (the acknowledgment needs the handbook)
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Uploaded PDFs (kept as base64 text; D1 rows max out near 2 MB, so uploads are capped at 1.2 MB).
CREATE TABLE hr_document_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES hr_documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data_b64 TEXT NOT NULL,
  uploaded_by_name TEXT,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (document_id, version)
);

-- Who gets a document: everyone ('all'), a login role ('role': employee | admin) or a staff group ('group': bartender | cook | server | brewer).
CREATE TABLE hr_document_targets (
  document_id INTEGER NOT NULL REFERENCES hr_documents(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('all','role','group')),
  target_value TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (document_id, target_type, target_value)
);

-- One row per person per document: sent, then viewed. (Signed and countersigned live in hr_signatures.)
CREATE TABLE hr_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES hr_documents(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  viewed_at TEXT,
  UNIQUE (document_id, user_id)
);
CREATE INDEX idx_hr_assign_user ON hr_assignments(user_id);

-- The e-signature record. Strokes are the drawn signature as vector points, so nothing about it is an image.
CREATE TABLE hr_signatures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES hr_documents(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_version INTEGER NOT NULL,
  handbook_version INTEGER,
  typed_name TEXT NOT NULL,
  position TEXT NOT NULL,
  checks TEXT NOT NULL,                          -- JSON: the exact bullet text the person ticked
  strokes TEXT NOT NULL,                         -- JSON: [[[x,y],...],...]
  esign_consent INTEGER NOT NULL DEFAULT 1,
  doc_hash TEXT NOT NULL,                        -- SHA-256 of the exact acknowledgment wording that was shown
  handbook_hash TEXT,                            -- SHA-256 of the handbook wording it refers to
  record_hash TEXT NOT NULL,                     -- SHA-256 over the whole record above, so later edits are detectable
  signed_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  counter_by_id INTEGER,
  counter_by_name TEXT,
  counter_typed_name TEXT,
  countersigned_at TEXT,
  counter_ip TEXT,
  counter_user_agent TEXT,
  is_example INTEGER NOT NULL DEFAULT 0,
  UNIQUE (document_id, user_id, doc_version)
);
CREATE INDEX idx_hr_sig_user ON hr_signatures(user_id);

-- Someone with unsigned required documents started a shift in Square. One row per timecard, so one alert per shift.
CREATE TABLE hr_clockin_alerts (
  timecard_id TEXT PRIMARY KEY,
  team_member_id TEXT,
  user_id INTEGER,
  user_name TEXT NOT NULL,
  start_at TEXT,
  missing TEXT NOT NULL DEFAULT '[]',            -- JSON: titles of the documents still unsigned at that moment
  is_example INTEGER NOT NULL DEFAULT 0,
  push_sent INTEGER NOT NULL DEFAULT 0,
  push_total INTEGER NOT NULL DEFAULT 0,
  dismissed_at TEXT,
  dismissed_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Onboarding checklist items that a person or an owner ticks. No form data is stored, only that it was done.
CREATE TABLE onboarding_tasks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  done_at TEXT NOT NULL DEFAULT (datetime('now')),
  done_by_id INTEGER,
  done_by_name TEXT,
  PRIMARY KEY (user_id, task_key)
);

-- Seeded, but assigned to nobody until an owner chooses who gets them (so nothing locks staff out by surprise on deploy).
INSERT INTO hr_documents (slug, title, description, kind, requirement, version, effective_date, prereq_slug, created_by_name) VALUES
  ('employee-handbook', 'Employee Handbook & Policies and Procedures', 'Read this before your first shift. Policies, pay, tips, alcohol service, safety and leave.', 'handbook', 'read', 1, '2026-11-26', NULL, 'Seed data'),
  ('handbook-acknowledgment', 'Employee Handbook Acknowledgment Form', 'Sign to confirm you received, read and agree to follow the handbook.', 'acknowledgment', 'sign', 1, '2026-11-26', 'employee-handbook', 'Seed data');

INSERT OR IGNORE INTO settings (key, value) VALUES ('hr_clockin_alert', '1'), ('pay_portal_url', 'https://me.xero.com'), ('pay_portal_enabled', '0');
