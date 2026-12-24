import { RegionalCounts } from "./regional-counts.js";
import pg from "pg";
import type { ApproximateRegion, RegionNames } from "./capture-page.js";

export interface DeviceLocation {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
}

export type SaveLocation = (sessionId: string, location: ApproximateRegion | RegionNames | DeviceLocation, mode?: "automatic" | "explicit", source?: "CloudFront" | "ipwho.is") => Promise<void>;

export function locationDatabase(connectionString: string) {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  pool.on("error", () => console.error("Location database connection lost"));

  const save: SaveLocation = async (sessionId, location, mode = "explicit", source = "CloudFront") => {
    if ("accuracyMeters" in location) {
      await pool.query(
        `INSERT INTO device_locations (session_id, latitude, longitude, accuracy_meters, consented_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (session_id) DO NOTHING`,
        [sessionId, location.latitude, location.longitude, location.accuracyMeters, new Date()],
      );
      return;
    }
    const { city, region, country } = location;
    const coordinates = "latitude" in location ? location : null;
    await pool.query(
      `INSERT INTO approximate_locations
        (session_id, latitude, longitude, city, region, country, consented_at, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (session_id) DO NOTHING`,
      [sessionId, coordinates?.latitude ?? null, coordinates?.longitude ?? null,
        city, region, country, mode === "explicit" ? new Date() : null, source],
    );
  };

  const regionalCounts = new RegionalCounts();
  async function flushCounts() {
    const batches = regionalCounts.takeBatches();
    if (!batches.length) return;
    try {
      await pool.query(
        `INSERT INTO regional_counts (day_utc, country_code, region_code, link_count)
         SELECT day, country, region, count
         FROM jsonb_to_recordset($1::jsonb) AS batch(day date, country text, region text, count bigint)
         ORDER BY day, country, region
         ON CONFLICT (day_utc, country_code, region_code)
         DO UPDATE SET link_count = regional_counts.link_count + EXCLUDED.link_count`,
        [JSON.stringify(batches)],
      );
    } catch {
      // Best effort. Never log request data or retry a possibly committed batch.
      console.error("Regional counts dropped. Check DATABASE_URL and migration 003.");
    }
  }
  const batchTimer = setInterval(flushCounts, 5 * 60_000);
  batchTimer.unref();

  async function purgeExpired() {
    try {
      await pool.query("DELETE FROM approximate_locations WHERE created_at < now() - interval '30 days'");
      await pool.query("DELETE FROM device_locations WHERE created_at < now() - interval '30 days'");
      await pool.query("DELETE FROM regional_counts WHERE day_utc < (now() AT TIME ZONE 'UTC')::date - 29");
    } catch {
      console.error("Could not purge expired locations. Check DATABASE_URL and migrations.");
    }
  }
  void purgeExpired();
  const timer = setInterval(purgeExpired, 3600000);
  timer.unref();
  return {
    save,
    regionalCounts,
    flushCounts,
    async close() {
      clearInterval(batchTimer);
      await flushCounts();
      clearInterval(timer);
      return pool.end();
    },
  };
}
