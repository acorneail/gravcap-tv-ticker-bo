-- "Watch video" links the owner pastes in for menu items (Square items, keyed by Square's item id and kept here, so a
-- menu refresh from Square never wipes them) and for brewing recipe steps (the Brew iPad). Optional: no row, no button.
CREATE TABLE menu_item_videos (
  item_id TEXT PRIMARY KEY,                  -- Square catalog item id (EX-... for the sample menu)
  item_name TEXT NOT NULL,                   -- the name when it was set; the Kitchen iPad matches ticket lines by name
  video_url TEXT NOT NULL,
  updated_by_name TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_menu_item_videos_name ON menu_item_videos(item_name COLLATE NOCASE);

CREATE TABLE brew_step_videos (
  recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,                     -- the step's id inside the recipe (stays the same across versions)
  video_url TEXT NOT NULL,
  updated_by_name TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (recipe_id, step_id)
);
