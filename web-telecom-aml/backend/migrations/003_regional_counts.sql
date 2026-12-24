CREATE TABLE IF NOT EXISTS regional_counts (
  day_utc date NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  region_code text NOT NULL CHECK (region_code ~ '^[A-Z0-9]{1,3}$'),
  link_count bigint NOT NULL CHECK (link_count >= 10),
  PRIMARY KEY (day_utc, country_code, region_code)
);
