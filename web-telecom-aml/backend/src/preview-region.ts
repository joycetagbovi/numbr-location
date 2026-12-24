import type { ApproximateRegion, RegionNames } from "./capture-page.js";
import { isIP } from "node:net";

// Only forward an explicitly validated IP. Never forward headers or session data.
export async function lookupPreviewRegion(request = fetch, ip?: string): Promise<ApproximateRegion | RegionNames | null> {
  if (ip !== undefined && !isIP(ip)) return null;
  try {
    const response = await request(`https://ipwho.is/${ip ?? ""}?fields=success,city,region,country,latitude,longitude`, {
      signal: AbortSignal.timeout(5000), redirect: "error",
    });
    if (!response.ok) return null;
    const data = await response.json() as Record<string, unknown>;
    if (data.success !== true) return null;
    const name = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 80) || null : null;
    const names = { city: name(data.city), region: name(data.region), country: name(data.country) };
    const { latitude, longitude } = data;
    if (typeof latitude === "number" && Math.abs(latitude) <= 90 &&
        typeof longitude === "number" && Math.abs(longitude) <= 180) {
      return { ...names, latitude, longitude };
    }
    return names.city || names.region || names.country ? names : null;
  } catch {
    return null;
  }
}
