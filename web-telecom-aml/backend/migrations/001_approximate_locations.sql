CREATE TABLE IF NOT EXISTS approximate_locations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id text UNIQUE NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  city text,
  region text,
  country text,
  consented_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS approximate_locations_created_at ON approximate_locations (created_at);
