#!/bin/sh
# Run after npm run build. Use a private Unix socket and a disposable cluster.
set -eu
temp=$(mktemp -d /tmp/aml-pg.XXXXXXXX)
initdb -D "$temp/data" -A trust -E UTF8 --locale=C >/dev/null
pg_ctl -D "$temp/data" -l "$temp/log" -o "-k $temp -c listen_addresses=''" -w start
trap 'pg_ctl -D "$temp/data" -m fast -w stop && rm -rf "$temp"' EXIT
export PGHOST="$temp" PGDATABASE=postgres PGUSER="$(id -un)"
export DATABASE_URL="postgresql:///postgres?host=$temp"
psql -X -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/001_approximate_locations.sql
psql -X -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/002_device_locations.sql
psql -X -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/003_regional_counts.sql
psql -X -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/004_automatic_regions.sql
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { once } from "node:events";
import pg from "pg";
import { createBackend } from "./web-telecom-aml/backend/dist/src/server.js";

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await db.query(`INSERT INTO approximate_locations (session_id, latitude, longitude, consented_at, created_at)
  VALUES ('expired', 0, 0, now() - interval '31 days', now() - interval '31 days')`);
await db.query("INSERT INTO regional_counts VALUES ('2001-01-01', 'GH', 'AA', 10)");
const { server, flushCounts } = createBackend({
  localPreview: true, autoSaveApproximate: true,
  previewLookup: async () => ({ city: "Kumasi", region: "Ashanti", country: "Ghana", latitude: 6.68, longitude: -1.62 }),
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = { "content-type": "application/json", "cloudfront-viewer-latitude": "5.55",
    "cloudfront-viewer-longitude": "-0.2", "cloudfront-viewer-city": "Accra",
    "cloudfront-viewer-country": "GH", "cloudfront-viewer-country-region": "AA" };
  const preview = await fetch(base + "/preview", { headers });
  assert.match(await preview.text(), /Approximate region: Accra/);
  for (let i = 0; i < 2; i++) {
    assert.match(await (await fetch(base + "/preview")).text(), /Saved this approximate location/);
  }
  const previews = await db.query("SELECT * FROM approximate_locations WHERE starts_with(session_id, 'preview_')");
  assert.equal(previews.rowCount, 3);
  const ipRows = previews.rows.filter(row => row.source === "ipwho.is");
  assert.equal(ipRows.length, 2);
  assert.ok(ipRows.every(row => row.consented_at === null && row.latitude === 6.68 && row.longitude === -1.62 && row.region === "Ashanti"));
  const createLink = () => fetch(base + "/v1/aml/links", { method: "POST", headers,
    body: JSON.stringify({ emergencyNumber: "112", mcc: "999", mnc: "01", profileId: "test" }) });
  const link = await createLink();
  assert.equal(link.status, 201);
  const { token, id } = await link.json();
  const page = await fetch(base + "/aml/" + token, { headers });
  const html = await page.text();
  assert.match(html, /Approximate region: Accra/);
  assert.match(html, /grouped totals/);
  assert.match(html, /automatically store/);
  const first = await db.query("SELECT session_id, captured_at, source, consented_at FROM approximate_locations WHERE NOT starts_with(session_id, 'preview_')");
  assert.equal(first.rowCount, 1);
  assert.equal(first.rows[0].session_id, id);
  assert.equal(first.rows[0].source, "CloudFront");
  assert.equal(first.rows[0].consented_at, null);
  assert.ok(first.rows[0].captured_at instanceof Date);
  assert.doesNotMatch(html, /<button|<script|<form/);
  async function visit(extra = {}, existingToken) {
    const key = existingToken ?? (await (await createLink()).json()).token;
    const result = await fetch(base + "/aml/" + key, { headers: { ...headers, ...extra } });
    await result.text();
    return result.status;
  }
  assert.equal(await visit({}, "invalid"), 404);
  await visit({ "sec-gpc": "1" });
  await visit({ dnt: "1" });
  await visit({ "cloudfront-viewer-country-region": "" });
  for (let i = 0; i < 10; i++) await visit({ "cloudfront-viewer-city": "Other" }, token);
  for (let i = 0; i < 8; i++) await visit();
  await flushCounts();
  const totals = () => db.query("SELECT * FROM regional_counts");
  assert.equal((await totals()).rowCount, 0);
  console.log("Isolated test: preview, repeats and 9 qualifying links produced 0 rows.");
  await visit();
  await flushCounts();
  const result = await totals();
  assert.deepEqual(result.fields.map(f => f.name), ["day_utc", "country_code", "region_code", "link_count"]);
  assert.equal(result.rowCount, 1);
  assert.equal(result.rows[0].country_code, "GH");
  assert.equal(result.rows[0].region_code, "AA");
  assert.equal(result.rows[0].link_count, "10");
  console.log("Isolated test: 10 qualifying links produced this sample row:");
  console.table(result.rows);
  for (let i = 0; i < 11; i++) await visit();
  await flushCounts();
  assert.equal((await totals()).rows[0].link_count, "21");
  assert.equal((await db.query("SELECT * FROM device_locations")).rowCount, 0);
  console.log("Regional aggregation, suppression, opt-outs, deduplication and retention passed");
  assert.equal((await db.query("SELECT * FROM approximate_locations WHERE session_id=$1", [id])).rowCount, 1);
  for (let i = 0; i < 2; i++) {
    const response = await fetch(base + "/v1/aml/links/" + token + "/location", {
      method: "POST", headers, body: JSON.stringify({ saveApproximate: true }),
    });
    assert.equal(response.status, 200);
  }
  const { rows } = await db.query("SELECT session_id, latitude, longitude, city, consented_at FROM approximate_locations WHERE session_id=$1", [id]);
  assert.equal(rows.length, 1);
  const { consented_at, ...location } = rows[0];
  assert.equal(consented_at, null);
  assert.deepEqual(location, { session_id: id, latitude: 5.55, longitude: -0.2, city: "Accra" });
  const deviceLocation = { latitude: 5.55678, longitude: -0.21234, accuracyMeters: 8 };
  for (let i = 0; i < 2; i++) {
    const response = await fetch(base + "/v1/aml/links/" + token + "/location", {
      method: "POST", headers, body: JSON.stringify({ saveDevice: true, deviceLocation }),
    });
    assert.equal(response.status, 200);
  }
  const device = await db.query('SELECT latitude, longitude, accuracy_meters AS "accuracyMeters" FROM device_locations WHERE session_id=$1', [id]);
  assert.deepEqual(device.rows, [deviceLocation]);
  console.log("PostgreSQL save, retry and expiration passed");
} finally {
  server.close();
  await db.end();
}
JS
