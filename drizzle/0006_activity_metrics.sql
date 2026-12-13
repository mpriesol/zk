-- Legacy activities have no extra measurements. Where possible rates are
-- calculated from minutes and distance, never saved as a second source of truth.
ALTER TABLE activities ADD COLUMN elevation_gain REAL;
ALTER TABLE activities ADD COLUMN average_heart_rate INTEGER;
ALTER TABLE activities ADD COLUMN pace_seconds INTEGER;
ALTER TABLE activities ADD COLUMN speed_kmh REAL;
