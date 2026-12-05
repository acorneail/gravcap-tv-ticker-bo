-- Optional per-series setting: only the next upcoming paid show is on sale.
-- Later nights open automatically after the previous show's end time. Off by default.
ALTER TABLE event_series ADD COLUMN sell_one_at_a_time INTEGER NOT NULL DEFAULT 0;
