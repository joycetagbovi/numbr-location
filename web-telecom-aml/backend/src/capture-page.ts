/** Approximate region derived from CloudFront viewer geolocation headers. */
export interface RegionNames {
  city: string | null;
  region: string | null;
  country: string | null;
}

export interface ApproximateRegion extends RegionNames {
  latitude: number;
  longitude: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function regionLabel(region: RegionNames | ApproximateRegion | null): string {
  if (!region) return "Approximate region: not available for this connection.";
  const place = [region.city, region.region, region.country].filter((v): v is string => Boolean(v)).map(escapeHtml);
  if (!("latitude" in region)) return `Approximate region: ${place.join(", ")}.`;
  const coords = `${region.latitude.toFixed(3)}, ${region.longitude.toFixed(3)}`;
  return place.length
    ? `Approximate region: ${place.join(", ")} (about ${coords}).`
    : `Approximate region: about ${coords}.`;
}

export function renderCapturePage(
  region: RegionNames | ApproximateRegion | null,
  options: { storage?: "automatic" | "failed" | "preview" | "previewFailed"; showCountsNotice?: boolean; local?: boolean } = {},
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Number Web</title>
  <style>
    body { margin: 0; background: #121212; color: #FFFFFF; font: 1.125rem/1.55 system-ui, sans-serif; }
    header, main, footer { max-width: 35rem; margin: auto; padding: 0 1.25rem; overflow-wrap: anywhere; }
    header { padding-top: 2.5rem; }
    h1 { margin: 0 0 1rem; font-size: 2.2rem; }
    a { color: inherit; }
    footer { margin-top: 1rem; font-size: 0.9rem; color: #bbb; }
  </style>
</head>
<body>
  <header><h1>Number Web</h1></header>
  <main>${regionLabel(region)}</main>
  ${options.local && !region ? '<footer>Local connections bypass CloudFront, so no region was provided. <a href="/preview">Preview your approximate region</a></footer>' : ""}
  ${options.storage === "preview" ? "<footer>Saved this approximate location to PostgreSQL for 30 days. Refreshing saves a new preview.</footer>" : ""}
  ${options.storage === "previewFailed" ? "<footer>Could not confirm the preview was saved. Check the database connection.</footer>" : ""}
  ${options.storage === "automatic" ? "<footer>For emergency assistance, we automatically store the first approximate location CloudFront estimates from your connection, including available coordinates, with this session for 30 days.</footer>" : ""}
  ${options.storage === "failed" ? "<footer>We could not confirm that the approximate location was saved for this emergency session.</footer>" : ""}
  ${options.showCountsNotice ? "<footer>We count links opened by region and save grouped totals for statistics.</footer>" : ""}
</body>
</html>`;
}
