-- Old clients and already linked accounts keep private drafts. New connections
-- carry the user's explicit choice across the single-use OAuth round trip.
ALTER TABLE garmin_oauth ADD COLUMN auto_publish INTEGER NOT NULL DEFAULT 0 CHECK (auto_publish IN (0,1));
ALTER TABLE garmin_connections ADD COLUMN auto_publish INTEGER NOT NULL DEFAULT 0 CHECK (auto_publish IN (0,1));
