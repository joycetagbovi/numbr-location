import { LocationSubmission } from "./dispatch.js";
import {
  geolocateWithGoogle,
  googleGeolocationApiKey,
  googleGeolocationEnabled,
  GoogleGeolocationFailure,
  GoogleGeolocationResult,
  hasUsableRadioSignal,
  parseGoogleGeolocationObservation,
} from "./google-geolocation.js";
import { PositioningMethod } from "./protocol/types.js";

export type LocationProviderName = "google" | "gnss";

export interface ResolvedLocation {
  submission: LocationSubmission;
  provider: "google-geolocation" | "gnss";
  google: GoogleGeolocationResult | null;
}

export interface UnresolvedLocation {
  submission: null;
  provider: null;
  google: GoogleGeolocationResult | null;
  error: string;
  reason: string;
}

const GNSS_METHODS = new Set<PositioningMethod>(["G", "W", "C", "N"]);

/**
 * Default priority: Google Geolocation, then browser/device GNSS.
 * GNSS is always kept as a fallback so Number Web captures without cell/Wi-Fi
 * observations continue to work.
 */
export function locationProviderPriority(): LocationProviderName[] {
  const raw = process.env.LOCATION_PROVIDER_PRIORITY?.trim();
  const tokens = (raw ? raw.split(",") : ["google", "gnss"])
    .map((item) => item.trim().toLowerCase())
    .filter((item): item is LocationProviderName => item === "google" || item === "gnss");
  const unique: LocationProviderName[] = [];
  for (const token of tokens) {
    if (!unique.includes(token)) unique.push(token);
  }
  if (unique.length === 0) return ["google", "gnss"];
  if (!unique.includes("gnss")) unique.push("gnss");
  return unique;
}

function gnssSubmission(body: Record<string, unknown>): LocationSubmission | null {
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  const accuracyMeters = Number(body.accuracyMeters);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracyMeters)) {
    return null;
  }
  const methodRaw = typeof body.method === "string" ? body.method : "G";
  const method = GNSS_METHODS.has(methodRaw as PositioningMethod) ? (methodRaw as PositioningMethod) : "G";
  const submission: LocationSubmission = {
    latitude,
    longitude,
    accuracyMeters,
    method,
  };
  if (typeof body.altitudeMeters === "number" && Number.isFinite(body.altitudeMeters)) {
    submission.altitudeMeters = body.altitudeMeters;
  }
  if (typeof body.timeUtcMillis === "number" && Number.isFinite(body.timeUtcMillis)) {
    submission.timeUtcMillis = body.timeUtcMillis;
  }
  if (typeof body.confidence === "number" && Number.isFinite(body.confidence)) {
    submission.confidence = body.confidence;
  }
  return submission;
}

function googleFailure(result: GoogleGeolocationResult | null): GoogleGeolocationFailure | null {
  return result && !result.ok ? result : null;
}

/**
 * Resolve a location submission using the configured provider priority.
 *
 * Default order:
 * 1. Google Geolocation API when enabled, a key is configured, and cell/Wi-Fi observations are present
 * 2. Browser/device GNSS (`pm=G`)
 * 3. Existing unknown/error flow when neither produces a fix
 *
 * If PR #1 (CAMARA Location Retrieval) is merged later, CAMARA slots in as a
 * fallback behind Google Geolocation and ahead of browser GNSS.
 */
export async function resolveLocationSubmission(
  body: Record<string, unknown>,
): Promise<ResolvedLocation | UnresolvedLocation> {
  const observation = parseGoogleGeolocationObservation(body);
  const gnss = gnssSubmission(body);
  const priority = locationProviderPriority();
  let googleResult: GoogleGeolocationResult | null = null;

  for (const provider of priority) {
    if (provider === "google") {
      if (!googleGeolocationEnabled()) {
        googleResult = {
          ok: false,
          reason: "disabled",
          status: null,
          message: "Google Geolocation is not active",
        };
        continue;
      }
      if (!googleGeolocationApiKey()) {
        googleResult = {
          ok: false,
          reason: "missing_key",
          status: null,
          message: "GOOGLE_GEOLOCATION_API_KEY is not configured",
        };
        continue;
      }
      if (!hasUsableRadioSignal(observation)) {
        googleResult = {
          ok: false,
          reason: "insufficient_signal",
          status: null,
          message: "No valid cellTowers or wifiAccessPoints were supplied",
        };
        continue;
      }
      googleResult = await geolocateWithGoogle(observation);
      if (googleResult.ok) {
        return {
          submission: {
            latitude: googleResult.latitude,
            longitude: googleResult.longitude,
            accuracyMeters: googleResult.accuracyMeters,
            method: googleResult.method,
            timeUtcMillis: Date.now(),
          },
          provider: "google-geolocation",
          google: googleResult,
        };
      }
      continue;
    }

    if (provider === "gnss" && gnss) {
      return {
        submission: gnss,
        provider: "gnss",
        google: googleResult,
      };
    }
  }

  const failed = googleFailure(googleResult);
  if (!gnss) {
    return {
      submission: null,
      provider: null,
      google: googleResult,
      error:
        failed?.reason === "insufficient_signal"
          ? "latitude, longitude, and accuracyMeters are required unless cellTowers or wifiAccessPoints are supplied"
          : failed
            ? `Google Geolocation fallback exhausted (${failed.reason}); latitude, longitude, and accuracyMeters are required`
            : "latitude, longitude, and accuracyMeters are required",
      reason: failed?.reason ?? "missing_coordinates",
    };
  }
  return {
    submission: null,
    provider: null,
    google: googleResult,
    error: "latitude, longitude, and accuracyMeters are required",
    reason: "missing_coordinates",
  };
}

export function publicGoogleStatus(result: GoogleGeolocationResult | null): Record<string, unknown> | null {
  if (!result) return null;
  if (result.ok) {
    return { ok: true, provider: result.provider, method: result.method };
  }
  return { ok: false, reason: result.reason, status: result.status };
}
