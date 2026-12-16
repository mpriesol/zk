-- One connection per active member. No raw tracks, coordinates or sensor samples.
ALTER TABLE activities ADD COLUMN garmin_source TEXT;
ALTER TABLE activities ADD COLUMN garmin_hash TEXT;
CREATE UNIQUE INDEX activity_garmin_source ON activities(member_id, garmin_hash);
CREATE TABLE garmin_oauth (
  member_id TEXT PRIMARY KEY NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  state_hash TEXT UNIQUE NOT NULL,
  verifier TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE garmin_connections (
  member_id TEXT PRIMARY KEY NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL,
  user_hash TEXT UNIQUE NOT NULL,
  credentials TEXT NOT NULL,
  linked_at INTEGER NOT NULL
);
CREATE TABLE garmin_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  member_id TEXT NOT NULL REFERENCES garmin_connections(member_id) ON DELETE CASCADE,
  source_hash TEXT NOT NULL,
  started INTEGER NOT NULL,
  summary TEXT,
  UNIQUE(member_id, source_hash)
);
-- Null summary is only a deduplication marker for a discarded or accepted activity.
CREATE TRIGGER garmin_member_disabled AFTER UPDATE OF active, user_id ON members
WHEN NEW.active = 0 OR OLD.user_id IS NOT NEW.user_id
BEGIN
  DELETE FROM garmin_oauth WHERE member_id = OLD.id;
  DELETE FROM garmin_connections WHERE member_id = OLD.id;
END;
CREATE TRIGGER garmin_season_changed AFTER UPDATE OF data ON courses
WHEN json_extract(NEW.data, '$.preparationStartedAt') IS NOT json_extract(OLD.data, '$.preparationStartedAt')
BEGIN
  DELETE FROM garmin_oauth WHERE member_id IN (SELECT id FROM members WHERE course_id=OLD.id);
  DELETE FROM garmin_connections WHERE course_id=OLD.id;
END;
