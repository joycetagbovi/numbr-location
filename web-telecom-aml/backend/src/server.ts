import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { loadCountryConfig, selectProfile, selectProfileById, AmlCountryConfig } from "./config.js";
import { renderCapturePage, ApproximateRegion, RegionNames } from "./capture-page.js";
import { locationDatabase, SaveLocation, DeviceLocation } from "./database.js";
import { dispatchLocation } from "./dispatch.js";
import {
  googleGeolocationApiKey,
  googleGeolocationEnabled,
  hasUsableRadioSignal,
  parseGoogleGeolocationObservation,
} from "./google-geolocation.js";
import { LinkStore } from "./links.js";
import { locationProviderPriority, publicGoogleStatus, resolveLocationSubmission } from "./location-providers.js";

function headerText(req: IncomingMessage, name: string): string | null {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 80) : null;
}

function regionNames(req: IncomingMessage): RegionNames | null {
  function name(header: string) {
    const raw = headerText(req, header);
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  const city = name("cloudfront-viewer-city");
  const region = name("cloudfront-viewer-country-region-name") ?? name("cloudfront-viewer-country-region");
  const country = name("cloudfront-viewer-country-name") ?? name("cloudfront-viewer-country");
  return city || region || country ? { city, region, country } : null;
}

// Never use a partial coordinate pair.
export function approximateRegionFromHeaders(req: IncomingMessage): ApproximateRegion | null {
  const latRaw = headerText(req, "cloudfront-viewer-latitude");
  const lonRaw = headerText(req, "cloudfront-viewer-longitude");
  if (latRaw === null || lonRaw === null) return null;
  const latitude = Number(latRaw);
  const longitude = Number(lonRaw);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  const names = regionNames(req) ?? { city: null, region: null, country: null };
  return { ...names, latitude, longitude };
}

// Loopback preview only. Never forward the incoming headers, path or session.
export async function lookupPreviewRegion(request = fetch): Promise<ApproximateRegion | RegionNames | null> {
  try {
    const response = await request("https://ipwho.is/?fields=success,city,region,country,latitude,longitude", {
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

function parseDeviceLocation(value: unknown): DeviceLocation | null {
  if (!value || typeof value !== "object") return null;
  const { latitude, longitude, accuracyMeters } = value as Partial<DeviceLocation>;
  if (typeof latitude !== "number" || !(Math.abs(latitude) <= 90) ||
      typeof longitude !== "number" || !(Math.abs(longitude) <= 180) ||
      typeof accuracyMeters !== "number" || !Number.isFinite(accuracyMeters) || accuracyMeters < 0) return null;
  return { latitude, longitude, accuracyMeters };
}

export interface BackendOptions {
  localPreview?: boolean;
  previewLookup?: () => Promise<ApproximateRegion | RegionNames | null>;
  autoSaveApproximate?: boolean;
  saveLocation?: SaveLocation;
  port?: number;
  host?: string;
  config?: AmlCountryConfig;
  linkSecret?: string;
  linkTtlSeconds?: number;
  publicBaseUrl?: string;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown, contentType = "application/json"): void {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  res.end(payload);
}

function parseJson(text: string): Record<string, unknown> {
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

export function createBackend(options: BackendOptions = {}) {
  const config = options.config ?? loadCountryConfig();
  const store = new LinkStore(
    options.linkSecret ?? process.env.AML_LINK_SECRET ?? randomBytes(32).toString("hex"),
    options.linkTtlSeconds ?? Number(process.env.AML_LINK_TTL_SECONDS ?? 900),
  );
  const publicBaseUrl = (options.publicBaseUrl ?? process.env.AML_PUBLIC_BASE_URL ?? "").replace(/\/$/, "");

  const database = !options.saveLocation && process.env.DATABASE_URL
    ? locationDatabase(process.env.DATABASE_URL) : undefined;
  const autoSave = options.autoSaveApproximate ?? (process.env.AML_AUTO_SAVE_APPROXIMATE === "1");
  const saveLocation = options.saveLocation ?? database?.save;

  // Only remember whether a link contributed, never which region it contributed to.
  const counted = new WeakSet<object>();
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const method = req.method ?? "GET";

      if (method === "GET" && url.pathname === "/health") {
        send(res, 200, { ok: true });
        return;
      }

      if (method === "GET" && url.pathname === "/") {
        send(res, 200, {
          service: "number-aml-backend",
          primaryFlow: "POST /v1/aml/links then caller opens /aml/<token>",
          locationProviders: {
            priority: locationProviderPriority(),
            googleGeolocation: googleGeolocationEnabled() && googleGeolocationApiKey() != null,
          },
        });
        return;
      }

      if (method === "POST" && (url.pathname === "/v1/aml/links" || url.pathname === "/v1/aml/session")) {
        const body = parseJson(await readBody(req));
        const emergencyNumber = String(body.emergencyNumber ?? "");
        const mcc = String(body.mcc ?? "");
        const mnc = String(body.mnc ?? "");
        if (!emergencyNumber || !/^\d{3}$/.test(mcc) || !/^\d{2,3}$/.test(mnc)) {
          send(res, 400, { error: "emergencyNumber, mcc, and mnc are required" });
          return;
        }
        const requestedProfile = typeof body.profileId === "string" ? body.profileId : "";
        const profile = requestedProfile
          ? selectProfileById(config, requestedProfile)
          : selectProfile(config, mcc, typeof body.homeMcc === "string" ? body.homeMcc : mcc, emergencyNumber);
        if (!profile) {
          send(res, 404, { error: "No AML country profile for this MCC and emergency number" });
          return;
        }
        const record = store.create(
          {
            msisdn: typeof body.msisdn === "string" ? body.msisdn : undefined,
            sipCallId: typeof body.sipCallId === "string" ? body.sipCallId : undefined,
            emergencyNumber,
            mcc,
            mnc,
            homeMcc: typeof body.homeMcc === "string" ? body.homeMcc : undefined,
            homeMnc: typeof body.homeMnc === "string" ? body.homeMnc : undefined,
            ttlSeconds: typeof body.ttlSeconds === "number" ? body.ttlSeconds : undefined,
          },
          profile,
        );
        const path = `/aml/${record.token}`;
        send(res, 201, {
          id: record.id,
          token: record.token,
          url: publicBaseUrl ? `${publicBaseUrl}${path}` : path,
          expiresAt: new Date(record.expiresAt).toISOString(),
          profileId: profile.profile.id,
          sendOffsetsSeconds: profile.sendOffsetsSeconds,
        });
        return;
      }

      const local = options.localPreview === true && req.socket.remoteAddress === "127.0.0.1";
      if (local && method === "GET" && url.pathname === "/preview") {
        const edge = approximateRegionFromHeaders(req) ?? regionNames(req);
        const region = edge ?? await (options.previewLookup ?? lookupPreviewRegion)();
        let storage: "preview" | "previewFailed" | undefined;
        if (region) {
          storage = "previewFailed";
          if (saveLocation) {
            try {
              const id = "preview_" + randomBytes(16).toString("base64url");
              await saveLocation(id, region, "automatic", edge ? "CloudFront" : "ipwho.is");
              storage = "preview";
            } catch {
              console.error("Preview storage unavailable. Check PostgreSQL and migration 004.");
            }
          }
        }
        send(res, 200, renderCapturePage(region, { storage }), "text/html; charset=utf-8");
        return;
      }

      const capture = url.pathname.match(/^\/aml\/([^/]+)$/);
      if (method === "GET" && capture) {
        const token = decodeURIComponent(capture[1]);
        let link;
        try {
          link = store.requireOpen(token);
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode ?? 404;
          send(
            res,
            status,
            `<!DOCTYPE html><html><body style="background:#121212;color:#f2f2f2;font-family:sans-serif;padding:2rem"><p>${status === 410 ? "This location link has expired." : "This location link is not valid."}</p></body></html>`,
            "text/html; charset=utf-8",
          );
          return;
        }
        const region = approximateRegionFromHeaders(req) ?? regionNames(req);
        const countryCode = headerText(req, "cloudfront-viewer-country");
        const regionCode = headerText(req, "cloudfront-viewer-country-region");
        const optedOut = req.headers["sec-gpc"] === "1" || req.headers.dnt === "1";
        const preview = [req.headers["sec-purpose"], req.headers.purpose]
          .some(value => /prefetch|prerender|preview/i.test(String(value)));
        let storage: "automatic" | "failed" | undefined;
        if (autoSave && saveLocation && region && !optedOut && !preview &&
            link.profile.profile.emergencyNumbers.includes(link.emergencyNumber)) {
          try {
            await saveLocation(link.id, region, "automatic");
            storage = "automatic";
          } catch {
            storage = "failed";
            console.error("Automatic region storage unavailable. Check PostgreSQL and migration 004.");
          }
        }
        const eligible = Boolean(database && countryCode && regionCode && !optedOut);
        if (database && countryCode && regionCode && !optedOut && !counted.has(link)) {
          if (database.regionalCounts.add(countryCode, regionCode)) counted.add(link);
        }
        send(res, 200, renderCapturePage(region, { showCountsNotice: eligible, storage, local }), "text/html; charset=utf-8");
        return;
      }

      const geolocateMatch = url.pathname.match(/^\/v1\/aml\/links\/([^/]+)\/geolocate$/);
      if (method === "POST" && (geolocateMatch || url.pathname === "/v1/aml/geolocate")) {
        const body = parseJson(await readBody(req));
        const token = geolocateMatch
          ? decodeURIComponent(geolocateMatch[1])
          : String(body.sessionId ?? body.token ?? "");
        store.requireOpen(token);
        const observation = parseGoogleGeolocationObservation(body);
        if (!hasUsableRadioSignal(observation) && !Number.isFinite(Number(body.latitude))) {
          send(res, 400, {
            error: "cellTowers or wifiAccessPoints are required",
            reason: "insufficient_signal",
          });
          return;
        }
        const resolved = await resolveLocationSubmission(body);
        if (!resolved.submission) {
          send(res, 400, { error: resolved.error, reason: resolved.reason, google: publicGoogleStatus(resolved.google) });
          return;
        }
        send(res, 200, {
          ok: true,
          provider: resolved.provider,
          method: resolved.submission.method ?? "G",
          latitude: resolved.submission.latitude,
          longitude: resolved.submission.longitude,
          accuracyMeters: resolved.submission.accuracyMeters,
          google: publicGoogleStatus(resolved.google),
        });
        return;
      }

      const locationMatch = url.pathname.match(/^\/v1\/aml\/links\/([^/]+)\/location$/);
      if (method === "POST" && (locationMatch || url.pathname === "/v1/aml/location")) {
        const body = parseJson(await readBody(req));
        const token = locationMatch ? decodeURIComponent(locationMatch[1]) : String(body.sessionId ?? body.token ?? "");
        const record = store.requireOpen(token);
        if ("shareApproximate" in body) {
          send(res, 400, { error: "Reload the page to review storage consent." });
          return;
        }
        if ("saveApproximate" in body || "saveDevice" in body || "deviceLocation" in body) {
          const device = body.saveDevice === true;
          const consent = device ? !("saveApproximate" in body)
            : body.saveApproximate === true && !("saveDevice" in body) && !("deviceLocation" in body);
          if (!consent || req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
            send(res, 400, { error: "Explicit storage consent required" });
            return;
          }
          const region = device ? parseDeviceLocation(body.deviceLocation) : approximateRegionFromHeaders(req);
          if (!region) {
            send(res, 422, { error: device ? "Invalid device location" : "Approximate region unavailable" });
            return;
          }
          try {
            if (!saveLocation) throw new Error("Missing DATABASE_URL");
            await saveLocation(record.id, region);
          } catch {
            send(res, 503, { error: "Location storage unavailable" });
            return;
          }
          send(res, 200, { ok: true, saved: true, approximate: !device });
          return;
        }
        const resolved = await resolveLocationSubmission(body);
        if (!resolved.submission) {
          send(res, 400, { error: resolved.error, reason: resolved.reason, google: publicGoogleStatus(resolved.google) });
          return;
        }
        const result = await dispatchLocation(record, resolved.submission);
        store.markDispatched(record, result.pidf);
        send(res, 200, {
          ok: true,
          message: "Location received",
          submissions: record.submissions,
          provider: resolved.provider,
          method: resolved.submission.method ?? "G",
          google: publicGoogleStatus(resolved.google),
          delivery: {
            smsTo: result.smsTo,
            emailTo: result.emailTo,
            emailSent: result.emailSent,
            fallbackTriggered: result.fallbackTriggered,
            fallbackReason: result.fallbackReason,
            primary: result.primary,
            fallback: result.fallback,
          },
          sip: {
            headers: result.pidf.headers,
            contentType: result.pidf.contentType,
            body: result.pidf.xml,
          },
        });
        return;
      }

      const sipMatch = url.pathname.match(/^\/v1\/aml\/links\/([^/]+)\/sip$/);
      if (method === "GET" && sipMatch) {
        const record = store.requireOpen(decodeURIComponent(sipMatch[1]));
        if (!record.lastPidf) {
          send(res, 404, { error: "No location has been submitted for this link yet" });
          return;
        }
        send(res, 200, {
          headers: record.lastPidf.headers,
          contentType: record.lastPidf.contentType,
          body: record.lastPidf.xml,
        });
        return;
      }

      const deleteMatch = url.pathname.match(/^\/v1\/aml\/(?:links|session)\/([^/]+)$/);
      if (method === "DELETE" && deleteMatch) {
        const closed = store.close(decodeURIComponent(deleteMatch[1]));
        if (!closed) {
          send(res, 404, { error: "Unknown AML session" });
          return;
        }
        send(res, 200, { ok: true, status: "closed" });
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/v1/aml/links/")) {
        const token = decodeURIComponent(url.pathname.slice("/v1/aml/links/".length));
        const record = store.get(token);
        if (!record) {
          send(res, 404, { error: "Unknown AML link" });
          return;
        }
        send(res, record.status === "expired" ? 410 : 200, store.snapshotPublic(record));
        return;
      }

      send(res, 404, { error: "Not found" });
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode ?? 500;
      send(res, status, { error: error instanceof Error ? error.message : "Internal error" });
    }
  });

  server.once("close", () => void database?.close());
  return { server, store, flushCounts: database?.flushCounts };
}

export function startBackend(options: BackendOptions = {}) {
  const port = options.port ?? Number(process.env.AML_BACKEND_PORT ?? 43126);
  const host = options.host ?? "127.0.0.1";
  const created = createBackend({ localPreview: process.env.AML_LOCAL_PREVIEW === "1", ...options });
  created.server.listen(port, host, () => {
    process.stdout.write(`Number AML backend listening on http://${host}:${port}\n`);
  });
  return created;
}

const entry = process.argv[1] ?? "";
if (entry.endsWith("server.js") || entry.endsWith("server.ts")) {
  startBackend();
}
