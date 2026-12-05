-- Events branch, part 2: free events (no tickets, just "add to calendar") and the ticket email.

-- A free event (euchre night, trivia) has no tickets, checkout, email or check-in: the public page shows
-- "Free, no tickets needed" with Add to Google / Outlook / Apple Calendar buttons.
ALTER TABLE events ADD COLUMN is_free INTEGER NOT NULL DEFAULT 0;
-- The ticket email's header for this event: an uploaded picture (event_images) and an optional headline.
-- Blank = the event picture, then the default header in Ticket settings.
ALTER TABLE events ADD COLUMN email_header_image_id INTEGER;
ALTER TABLE events ADD COLUMN email_headline TEXT;

ALTER TABLE event_orders ADD COLUMN email_status TEXT;      -- preview | sent | failed | not_configured
ALTER TABLE event_orders ADD COLUMN email_sent_at TEXT;

-- Every ticket email the app made: sent through the provider, or kept as a preview (sample mode / no provider yet).
CREATE TABLE event_emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER,                        -- NULL for an owner's test email
  event_id INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('tickets','resend','test')),
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text_body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('preview','sent','failed','not_configured')),
  provider TEXT,
  provider_id TEXT,
  error TEXT,
  created_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_event_emails_order ON event_emails(order_id, id);
