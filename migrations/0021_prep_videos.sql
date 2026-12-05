-- How-to clips the owner uploads for prep steps (replacing the default YouTube videos).
-- Files go to R2 when the PREP_VIDEOS bucket is bound; otherwise they're stored in D1 in 1 MiB chunks.
CREATE TABLE prep_videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('video/mp4','video/quicktime')),
  size INTEGER NOT NULL,
  duration_s REAL,
  chunk_size INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  storage TEXT NOT NULL CHECK (storage IN ('d1','r2')),
  r2_key TEXT,
  r2_upload_id TEXT,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','ready')),
  uploaded_by_id INTEGER,
  uploaded_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ready_at TEXT
);
CREATE TABLE prep_video_chunks (
  video_id INTEGER NOT NULL REFERENCES prep_videos(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  data BLOB,           -- d1 storage
  etag TEXT,           -- r2 multipart part
  size INTEGER NOT NULL,
  PRIMARY KEY (video_id, idx)
);
