import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { renderCapturePage } from "./capture-page.js";
import { locationDatabase, type SaveLocation } from "./database.js";
import { lookupPreviewRegion } from "./preview-region.js";

const home = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Numbr Location · Test</title>
<style>body{background:#121212;color:white;font:1.1rem/1.55 system-ui;max-width:34rem;margin:10vh auto;padding:1rem}
a{display:inline-block;padding:.7rem 1rem;background:#abefd3;color:#10251e;border-radius:.5rem;text-decoration:none;font-weight:600}</style>
<main><h1>Test your approximate location</h1>
<p>Opening the preview sends your public IP address to ipwho.is. Each visit saves the estimated region and available coordinates in the test database for up to 30 days.</p>
<p>No GPS access or emergency messages.</p><a href="/preview">Open preview</a></main></html>`;

// This listener deliberately has no access to dispatch, link administration or stored rows.
export function previewServer(save: SaveLocation, lookup = lookupPreviewRegion) {
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    const path = req.url?.split("?")[0];
    if (req.method === "GET" && path === "/health") return res.end("ok");
    if (req.method !== "GET" || (path !== "/" && path !== "/preview")) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (path === "/" || /prefetch|preview|prerender/i.test(String(req.headers["sec-purpose"] ?? req.headers.purpose))) {
      return res.end(home);
    }
    // Render sits behind Cloudflare. Treat forwarded IPs only as estimates, never authentication.
    const ip = String(req.headers["cf-connecting-ip"] ?? req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
    if (!isIP(ip)) return res.end(renderCapturePage(null));
    try {
      const region = await lookup(fetch, ip);
      if (!region) return res.end(renderCapturePage(null));
      try {
        await save("preview_" + randomUUID(), region, "automatic", "ipwho.is");
        return res.end(renderCapturePage(region, { storage: "preview" }));
      } catch {
        res.statusCode = 503;
        return res.end(renderCapturePage(region, { storage: "previewFailed" }));
      }
    } catch {
      res.statusCode = 502;
      return res.end(renderCapturePage(null));
    }
  });
}

export async function migrate(connectionString: string) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(43127)");
    await client.query("CREATE TABLE IF NOT EXISTS preview_migrations (name text PRIMARY KEY)");
    for (const name of ["001_approximate_locations", "002_device_locations", "003_regional_counts", "004_automatic_regions"]) {
      if ((await client.query("SELECT 1 FROM preview_migrations WHERE name=$1", [name])).rowCount) continue;
      await client.query(await readFile(new URL(`../../migrations/${name}.sql`, import.meta.url), "utf8"));
      await client.query("INSERT INTO preview_migrations VALUES ($1)", [name]);
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  await migrate(url);
  const db = locationDatabase(url);
  const server = previewServer(db.save);
  server.listen(Number(process.env.PORT ?? 10000), "0.0.0.0");
  process.once("SIGTERM", () => server.close(() => void db.close()));
}
