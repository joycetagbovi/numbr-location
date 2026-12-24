CREATE TABLE IF NOT EXISTS device_locations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id text UNIQUE NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_meters double precision NOT NULL CHECK (accuracy_meters >= 0 AND accuracy_meters < 'Infinity'),
  consented_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS device_locations_created_at ON device_locations (created_at);
