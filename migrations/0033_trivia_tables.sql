-- Events branch, part 3: trivia team tables are reservable in the rooms back office.
-- A "trivia" room is a bookable list of team tables for each trivia night: capacity = the most players per team
-- (owner-set), max_per_night = how many teams/tables a night can take. Free: no price, no deposit, no tickets.
ALTER TABLE rooms ADD COLUMN kind TEXT NOT NULL DEFAULT 'room' CHECK (kind IN ('room','trivia'));
ALTER TABLE rooms ADD COLUMN max_per_night INTEGER;
ALTER TABLE room_reservations ADD COLUMN team_name TEXT;
ALTER TABLE room_reservations ADD COLUMN event_id INTEGER;   -- the trivia night (events.id) this table is for, when it's set up as an event
