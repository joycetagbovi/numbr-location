import { PositioningMethod } from "./protocol/types.js";

export const DEFAULT_GOOGLE_GEOLOCATION_API_URL = "https://www.googleapis.com/geolocation/v1/geolocate";
export const DEFAULT_GOOGLE_GEOLOCATION_TIMEOUT_MS = 4000;

const RADIO_TYPES = new Set(["gsm", "cdma", "wcdma", "lte", "nr"]);
const MAC_PATTERN = /^[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}$/;
const IANA_RESERVED_PREFIX = "00:00:5E";

export type GoogleRadioType = "gsm" | "cdma" | "wcdma" | "lte" | "nr";

export interface GoogleCellTower {
  cellId?: number;
  newRadioCellId?: number;
  locationAreaCode?: number;
  mobileCountryCode?: number;
  mobileNetworkCode: number;
  age?: number;
  signalStrength?: number;
  timingAdvance?: number;
}

export interface GoogleWifiAccessPoint {
  macAddress: string;
  signalStrength?: number;
  age?: number;
  channel?: number;
  signalToNoiseRatio?: number;
}

export interface GoogleGeolocationObservation {
  homeMobileCountryCode?: number;
  homeMobileNetworkCode?: number;
  radioType?: GoogleRadioType;
  carrier?: string;
  cellTowers: GoogleCellTower[];
  wifiAccessPoints: GoogleWifiAccessPoint[];
}

export type GoogleGeolocationFailureReason =
  | "disabled"
  | "missing_key"
  | "insufficient_signal"
  | "http_400"
  | "http_403"
  | "http_404"
  | "http_429"
  | "http_5xx"
  | "http_error"
  | "timeout"
  | "invalid_json"
  | "invalid_response"
  | "network";

export interface GoogleGeolocationSuccess {
  ok: true;
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  method: Extract<PositioningMethod, "W" | "C">;
  provider: "google-geolocation";
}

export interface GoogleGeolocationFailure {
  ok: false;
  reason: GoogleGeolocationFailureReason;
  status: number | null;
  message: string;
}

export type GoogleGeolocationResult = GoogleGeolocationSuccess | GoogleGeolocationFailure;

export interface GoogleGeolocationClientOptions {
  apiKey?: string | null;
  apiUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function envFlag(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function parseBooleanEnv(raw: string | undefined): boolean | null {
  if (raw == null) return null;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return null;
}

export function googleGeolocationApiKey(): string | null {
  return envFlag("GOOGLE_GEOLOCATION_API_KEY") ?? null;
}

export function googleGeolocationApiUrl(): string {
  return envFlag("GOOGLE_GEOLOCATION_API_URL") ?? DEFAULT_GOOGLE_GEOLOCATION_API_URL;
}

export function googleGeolocationTimeoutMs(): number {
  const raw = envFlag("GOOGLE_GEOLOCATION_TIMEOUT_MS");
  const parsed = raw ? Number(raw) : DEFAULT_GOOGLE_GEOLOCATION_TIMEOUT_MS;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GOOGLE_GEOLOCATION_TIMEOUT_MS;
}

/**
 * Google Geolocation is the primary provider whenever a key is configured,
 * unless GOOGLE_GEOLOCATION_ENABLED is explicitly false.
 */
export function googleGeolocationEnabled(): boolean {
  const flag = parseBooleanEnv(process.env.GOOGLE_GEOLOCATION_ENABLED);
  if (flag === false) return false;
  if (flag === true) return true;
  return googleGeolocationApiKey() != null;
}

export function redactGoogleGeolocationSecrets(text: string, apiKey = googleGeolocationApiKey()): string {
  let redacted = text.replace(/([?&]key=)[^&\s"'\\]+/gi, "$1[redacted]");
  if (apiKey) {
    redacted = redacted.split(apiKey).join("[redacted]");
  }
  return redacted;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asInteger(value: unknown): number | null {
  const parsed = asFiniteNumber(value);
  if (parsed == null || !Number.isInteger(parsed)) return null;
  return parsed;
}

function inRange(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

function optionalUint(value: unknown, max: number): number | undefined {
  const parsed = asInteger(value);
  if (parsed == null || parsed < 0 || parsed > max) return undefined;
  return parsed;
}

function optionalNumber(value: unknown): number | undefined {
  const parsed = asFiniteNumber(value);
  return parsed == null ? undefined : parsed;
}

function isLocallyAdministeredMac(mac: string): boolean {
  const firstOctet = Number.parseInt(mac.slice(0, 2), 16);
  return Number.isFinite(firstOctet) && (firstOctet & 0b00000010) !== 0;
}

export function isUsableWifiMac(mac: string): boolean {
  if (!MAC_PATTERN.test(mac)) return false;
  const normalized = mac.toUpperCase();
  if (normalized === "FF:FF:FF:FF:FF:FF") return false;
  if (normalized.startsWith(IANA_RESERVED_PREFIX)) return false;
  if (isLocallyAdministeredMac(normalized)) return false;
  return true;
}

function parseRadioType(value: unknown): GoogleRadioType | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return RADIO_TYPES.has(normalized) ? (normalized as GoogleRadioType) : undefined;
}

function parseCellTower(raw: unknown, radioType: GoogleRadioType | undefined): GoogleCellTower | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const mobileNetworkCode = asInteger(record.mobileNetworkCode);
  if (mobileNetworkCode == null) return null;

  const inferredNr = radioType === "nr" || (radioType == null && record.newRadioCellId != null && record.cellId == null);
  const cellId = asInteger(record.cellId);
  const newRadioCellId = asInteger(record.newRadioCellId);
  if (inferredNr) {
    if (newRadioCellId == null || !inRange(newRadioCellId, 0, 68_719_476_735)) return null;
  } else if (cellId == null || cellId < 0) {
    return null;
  }

  const mobileCountryCode = asInteger(record.mobileCountryCode);
  const cdma = radioType === "cdma";
  if (!cdma) {
    if (mobileCountryCode == null || !inRange(mobileCountryCode, 0, 999)) return null;
    if (!inRange(mobileNetworkCode, 0, 999)) return null;
  } else if (!inRange(mobileNetworkCode, 0, 32767)) {
    return null;
  }

  const locationAreaCode = asInteger(record.locationAreaCode);
  const lacRequired = radioType == null || radioType === "gsm" || radioType === "cdma";
  if (lacRequired && (locationAreaCode == null || locationAreaCode < 0)) return null;
  if (locationAreaCode != null) {
    const lacMax = radioType === "nr" ? 16_777_215 : 65_535;
    if (!inRange(locationAreaCode, 0, lacMax)) return null;
  }

  const tower: GoogleCellTower = { mobileNetworkCode };
  if (!inferredNr && cellId != null) tower.cellId = cellId;
  if (inferredNr && newRadioCellId != null) tower.newRadioCellId = newRadioCellId;
  if (locationAreaCode != null) tower.locationAreaCode = locationAreaCode;
  if (mobileCountryCode != null) tower.mobileCountryCode = mobileCountryCode;
  const age = optionalUint(record.age, 4_294_967_295);
  if (age != null) tower.age = age;
  const signalStrength = optionalNumber(record.signalStrength);
  if (signalStrength != null) tower.signalStrength = signalStrength;
  const timingAdvance = optionalNumber(record.timingAdvance);
  if (timingAdvance != null) tower.timingAdvance = timingAdvance;
  return tower;
}

function parseWifiAccessPoint(raw: unknown): GoogleWifiAccessPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.macAddress !== "string") return null;
  const macAddress = record.macAddress.trim();
  if (!isUsableWifiMac(macAddress)) return null;
  const ap: GoogleWifiAccessPoint = { macAddress: macAddress.toLowerCase() };
  const signalStrength = optionalNumber(record.signalStrength);
  if (signalStrength != null) ap.signalStrength = signalStrength;
  const age = optionalUint(record.age, 4_294_967_295);
  if (age != null) ap.age = age;
  const channel = optionalUint(record.channel, 4_294_967_295);
  if (channel != null) ap.channel = channel;
  const signalToNoiseRatio = optionalNumber(record.signalToNoiseRatio);
  if (signalToNoiseRatio != null) ap.signalToNoiseRatio = signalToNoiseRatio;
  return ap;
}

export function parseGoogleGeolocationObservation(body: Record<string, unknown>): GoogleGeolocationObservation {
  const radioType = parseRadioType(body.radioType);
  const cellTowers = Array.isArray(body.cellTowers)
    ? body.cellTowers.map((item) => parseCellTower(item, radioType)).filter((item): item is GoogleCellTower => item != null)
    : [];
  const wifiAccessPoints = Array.isArray(body.wifiAccessPoints)
    ? body.wifiAccessPoints
        .map((item) => parseWifiAccessPoint(item))
        .filter((item): item is GoogleWifiAccessPoint => item != null)
    : [];

  const observation: GoogleGeolocationObservation = { cellTowers, wifiAccessPoints };
  const homeMobileCountryCode = asInteger(body.homeMobileCountryCode);
  if (homeMobileCountryCode != null && inRange(homeMobileCountryCode, 0, 999)) {
    observation.homeMobileCountryCode = homeMobileCountryCode;
  }
  const homeMobileNetworkCode = asInteger(body.homeMobileNetworkCode);
  if (homeMobileNetworkCode != null && inRange(homeMobileNetworkCode, 0, 32767)) {
    observation.homeMobileNetworkCode = homeMobileNetworkCode;
  }
  if (radioType) observation.radioType = radioType;
  if (typeof body.carrier === "string" && body.carrier.trim()) {
    observation.carrier = body.carrier.trim().slice(0, 64);
  }
  return observation;
}

export function hasUsableRadioSignal(observation: GoogleGeolocationObservation): boolean {
  return observation.cellTowers.length > 0 || observation.wifiAccessPoints.length > 0;
}

/**
 * ETSI TS 103 625 hybrid fixes are classified by the predominant provider.
 * Wi-Fi observations map to pm=W; cell-only observations map to pm=C.
 */
export function positioningMethodForObservation(
  observation: GoogleGeolocationObservation,
): Extract<PositioningMethod, "W" | "C"> {
  return observation.wifiAccessPoints.length > 0 ? "W" : "C";
}

function failure(
  reason: GoogleGeolocationFailureReason,
  message: string,
  status: number | null = null,
): GoogleGeolocationFailure {
  return {
    ok: false,
    reason,
    status,
    message: redactGoogleGeolocationSecrets(message),
  };
}

function reasonForStatus(status: number): GoogleGeolocationFailureReason {
  if (status === 400) return "http_400";
  if (status === 403) return "http_403";
  if (status === 404) return "http_404";
  if (status === 429) return "http_429";
  if (status >= 500) return "http_5xx";
  return "http_error";
}

function buildRequestUrl(apiUrl: string, apiKey: string): string {
  const url = new URL(apiUrl);
  url.searchParams.set("key", apiKey);
  return url.toString();
}

/**
 * Build the Google request body. `considerIp` is always false on this backend
 * proxy: Google evaluates that flag against the caller's source IP, which would
 * locate the Number Web server rather than the handset.
 */
export function buildGoogleGeolocationRequestBody(observation: GoogleGeolocationObservation): Record<string, unknown> {
  const body: Record<string, unknown> = { considerIp: false };
  if (observation.homeMobileCountryCode != null) body.homeMobileCountryCode = observation.homeMobileCountryCode;
  if (observation.homeMobileNetworkCode != null) body.homeMobileNetworkCode = observation.homeMobileNetworkCode;
  if (observation.radioType) body.radioType = observation.radioType;
  if (observation.carrier) body.carrier = observation.carrier;
  if (observation.cellTowers.length > 0) body.cellTowers = observation.cellTowers;
  if (observation.wifiAccessPoints.length > 0) body.wifiAccessPoints = observation.wifiAccessPoints;
  return body;
}

function parseSuccessPayload(
  payload: unknown,
  observation: GoogleGeolocationObservation,
): GoogleGeolocationSuccess | GoogleGeolocationFailure {
  if (!payload || typeof payload !== "object") {
    return failure("invalid_response", "Google Geolocation API returned an unexpected payload");
  }
  const record = payload as Record<string, unknown>;
  const location = record.location;
  if (!location || typeof location !== "object") {
    return failure("invalid_response", "Google Geolocation API response is missing location");
  }
  const coords = location as Record<string, unknown>;
  const latitude = asFiniteNumber(coords.lat);
  const longitude = asFiniteNumber(coords.lng);
  const accuracyMeters = asFiniteNumber(record.accuracy);
  if (
    latitude == null ||
    longitude == null ||
    accuracyMeters == null ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180 ||
    accuracyMeters < 0
  ) {
    return failure("invalid_response", "Google Geolocation API response has invalid coordinates or accuracy");
  }
  return {
    ok: true,
    latitude,
    longitude,
    accuracyMeters,
    method: positioningMethodForObservation(observation),
    provider: "google-geolocation",
  };
}

export async function geolocateWithGoogle(
  observation: GoogleGeolocationObservation,
  options: GoogleGeolocationClientOptions = {},
): Promise<GoogleGeolocationResult> {
  if (!googleGeolocationEnabled() && options.apiKey == null) {
    return failure("disabled", "Google Geolocation is disabled");
  }
  const apiKey = options.apiKey === undefined ? googleGeolocationApiKey() : options.apiKey;
  if (!apiKey) {
    return failure("missing_key", "GOOGLE_GEOLOCATION_API_KEY is not configured");
  }
  if (!hasUsableRadioSignal(observation)) {
    return failure(
      "insufficient_signal",
      "At least one valid cellTowers or wifiAccessPoints entry is required; considerIp stays false on the server proxy",
    );
  }

  const apiUrl = options.apiUrl ?? googleGeolocationApiUrl();
  const timeoutMs = options.timeoutMs ?? googleGeolocationTimeoutMs();
  const fetchImpl = options.fetchImpl ?? fetch;
  const requestBody = buildGoogleGeolocationRequestBody(observation);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(buildRequestUrl(apiUrl, apiKey), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
    const rawText = await response.text();
    if (!response.ok) {
      return failure(
        reasonForStatus(response.status),
        `Google Geolocation API returned HTTP ${response.status}`,
        response.status,
      );
    }
    let parsed: unknown;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      return failure("invalid_json", "Google Geolocation API returned invalid JSON", response.status);
    }
    return parseSuccessPayload(parsed, observation);
  } catch (error) {
    const aborted = error instanceof Error && (error.name === "AbortError" || error.message.toLowerCase().includes("abort"));
    if (aborted) {
      return failure("timeout", "Google Geolocation API timed out");
    }
    const message = error instanceof Error ? error.message : "Google Geolocation API request failed";
    return failure("network", redactGoogleGeolocationSecrets(message, apiKey));
  } finally {
    clearTimeout(timer);
  }
}
