BEGIN;
ALTER TABLE approximate_locations
  ALTER COLUMN consented_at DROP NOT NULL,
  ALTER COLUMN latitude DROP NOT NULL,
  ALTER COLUMN longitude DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'CloudFront';
UPDATE approximate_locations SET captured_at = COALESCE(consented_at, created_at) WHERE captured_at IS NULL;
ALTER TABLE approximate_locations
  ALTER COLUMN captured_at SET NOT NULL,
  ALTER COLUMN captured_at SET DEFAULT now(),
  DROP CONSTRAINT IF EXISTS approximate_location_data;
ALTER TABLE approximate_locations ADD CONSTRAINT approximate_location_data CHECK (
  (latitude IS NOT NULL AND longitude IS NOT NULL) OR
  (latitude IS NULL AND longitude IS NULL AND COALESCE(city, region, country) IS NOT NULL)
);
COMMIT;
