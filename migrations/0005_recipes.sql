-- Staff groups, recipe books (drinks and brewing), approvals, version history, brew-day checklists.

CREATE TABLE user_groups (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_name TEXT NOT NULL CHECK (group_name IN ('bartender','cook','server','brewer')),
  assigned_by INTEGER,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, group_name)
);

CREATE TABLE recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  book TEXT NOT NULL CHECK (book IN ('drink','brewing')),
  kind TEXT NOT NULL,                 -- cocktail | beer | wine
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  is_seed INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_recipes_book ON recipes(book, title);

-- Every approved version is kept. Everyone reads recipes.current_version; only admins can read the others.
CREATE TABLE recipe_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,                 -- JSON
  change_summary TEXT NOT NULL DEFAULT '',
  author_id INTEGER,
  author_name TEXT,
  approved_by INTEGER,
  approved_by_name TEXT,
  admin_edited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (recipe_id, version)
);

CREATE TABLE recipe_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('new','edit')),
  book TEXT NOT NULL CHECK (book IN ('drink','brewing')),
  recipe_id INTEGER REFERENCES recipes(id) ON DELETE CASCADE,
  base_version INTEGER,
  proposed TEXT NOT NULL,             -- JSON as submitted
  approved_data TEXT,                 -- JSON when an admin edited before approving
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  submitted_by INTEGER NOT NULL,
  submitted_by_name TEXT NOT NULL,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_by INTEGER,
  decided_by_name TEXT,
  decided_at TEXT,
  decision_note TEXT,
  result_recipe_id INTEGER,
  result_version INTEGER
);
CREATE INDEX idx_recipe_sub_status ON recipe_submissions(status, submitted_at);
CREATE INDEX idx_recipe_sub_user ON recipe_submissions(submitted_by, submitted_at);

CREATE TABLE recipe_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor_id INTEGER,
  actor_name TEXT,
  action TEXT NOT NULL,
  recipe_id INTEGER,
  submission_id INTEGER,
  batch_id INTEGER,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_recipe_audit_batch ON recipe_audit(batch_id);
CREATE INDEX idx_recipe_audit_at ON recipe_audit(at);

-- A batch: one brew from the New Batch form to the post-brew clean. It is pinned to the recipe version that was
-- current when it started, and every tick is recorded with who and when.
CREATE TABLE batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_code TEXT NOT NULL UNIQUE,            -- GC-2026-001: one counter per year across all recipes
  year INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  brew_date TEXT NOT NULL,                    -- YYYY-MM-DD, America/New_York date the form was started (editable)
  form_started_at TEXT NOT NULL,              -- when the New Batch form was opened (ISO, UTC)
  brewers TEXT NOT NULL DEFAULT '',
  vessel TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','complete')),
  created_by INTEGER,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  completed_by_name TEXT,
  UNIQUE (year, seq)
);
CREATE INDEX idx_batches_status ON batches(status, created_at);
CREATE INDEX idx_batches_recipe ON batches(recipe_id, created_at);

CREATE TABLE batch_steps (
  batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  done_by INTEGER,
  done_by_name TEXT NOT NULL,
  done_at TEXT NOT NULL DEFAULT (datetime('now')),
  reading TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (batch_id, step_id)
);
