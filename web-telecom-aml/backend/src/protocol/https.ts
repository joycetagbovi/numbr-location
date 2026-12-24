import { AmlFormatError, digitsOrFallback } from "./sms.js";
import { AmlIdentity, AmlLocationFix, HttpsAmlPayload } from "./types.js";

const SOURCE: Record<AmlLocationFix["method"], HttpsAmlPayload["location_source"]> = {
  G: "gps",
  W: "wifi",
  C: "cell",
  N: "unknown",
};

export function buildHttpsPayload(options: {
  location: AmlLocationFix;
  identity: AmlIdentity;
  emergencyNumber: string;
  callStartUtcMillis: number;
  version?: number;
  includeAltitude?: boolean;
}): HttpsAmlPayload {
  const located =
    options.location.latitude != null &&
    options.location.longitude != null &&
    options.location.method !== "N";
  const payload: HttpsAmlPayload = {
    v: options.version ?? 1,
    location_latitude: located ? options.location.latitude! : 0,
    location_longitude: located ? options.location.longitude! : 0,
    location_accuracy: located ? options.location.accuracyMeters ?? 0 : 0,
    location_time: options.location.timeUtcMillis,
    location_confidence: located ? Math.min(0.99, Math.max(0, options.location.confidence)) : 0,
    location_source: located ? SOURCE[options.location.method] : "unknown",
    device_imsi: digitsOrFallback(options.identity.imsi, 15),
    device_imei: digitsOrFallback(options.identity.imei, 15),
    cell_network_mcc: options.identity.networkMcc,
    cell_network_mnc: options.identity.networkMnc,
    time: options.callStartUtcMillis,
    emergency_number: options.emergencyNumber,
    source: "CALL",
  };
  if (options.includeAltitude !== false) {
    payload.location_altitude = located ? options.location.altitudeMeters ?? 0 : 0;
  }
  if (options.identity.msisdn) payload.device_number = options.identity.msisdn;
  if (options.identity.deviceModel) payload.device_model = options.identity.deviceModel;
  if (options.identity.homeMcc) payload.cell_home_mcc = options.identity.homeMcc;
  if (options.identity.homeMnc) payload.cell_home_mnc = options.identity.homeMnc;
  return payload;
}

export function encodeHttpsJson(payload: HttpsAmlPayload): string {
  return JSON.stringify(payload);
}

export function encodeHttpsForm(payload: HttpsAmlPayload): string {
  return Object.entries(payload)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
}

export function decodeHttpsJson(body: string): HttpsAmlPayload {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  return payloadFromRecord(parsed);
}

export function decodeHttpsForm(body: string): HttpsAmlPayload {
  const record: Record<string, unknown> = {};
  for (const pair of body.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = decodeURIComponent(eq >= 0 ? pair.slice(0, eq) : pair);
    const value = decodeURIComponent(eq >= 0 ? pair.slice(eq + 1) : "");
    record[key] = value;
  }
  return payloadFromRecord(record);
}

function payloadFromRecord(record: Record<string, unknown>): HttpsAmlPayload {
  const required = [
    "v",
    "location_latitude",
    "location_longitude",
    "location_accuracy",
    "location_time",
    "location_confidence",
    "location_source",
    "device_imsi",
    "device_imei",
    "cell_network_mcc",
    "cell_network_mnc",
  ];
  for (const key of required) {
    if (record[key] === undefined || record[key] === "") {
      throw new AmlFormatError(`Missing mandatory HTTPS field '${key}'`);
    }
  }
  const payload: HttpsAmlPayload = {
    v: Number(record.v),
    location_latitude: Number(record.location_latitude),
    location_longitude: Number(record.location_longitude),
    location_accuracy: Number(record.location_accuracy),
    location_time: Number(record.location_time),
    location_confidence: Number(record.location_confidence),
    location_source: String(record.location_source) as HttpsAmlPayload["location_source"],
    device_imsi: String(record.device_imsi),
    device_imei: String(record.device_imei),
    cell_network_mcc: String(record.cell_network_mcc),
    cell_network_mnc: String(record.cell_network_mnc),
  };
  if (record.location_altitude !== undefined) payload.location_altitude = Number(record.location_altitude);
  if (record.time !== undefined) payload.time = Number(record.time);
  if (record.emergency_number !== undefined) payload.emergency_number = String(record.emergency_number);
  if (record.source !== undefined) payload.source = String(record.source);
  if (record.device_number !== undefined) payload.device_number = String(record.device_number);
  if (record.device_model !== undefined) payload.device_model = String(record.device_model);
  if (record.cell_home_mcc !== undefined) payload.cell_home_mcc = String(record.cell_home_mcc);
  if (record.cell_home_mnc !== undefined) payload.cell_home_mnc = String(record.cell_home_mnc);
  validateHttpsPayload(payload);
  return payload;
}

export function validateHttpsPayload(payload: HttpsAmlPayload): void {
  if (!Number.isInteger(payload.v) || payload.v < 1) throw new AmlFormatError("v must be >= 1");
  if (payload.location_latitude < -90 || payload.location_latitude > 90) {
    throw new AmlFormatError("location_latitude outside ±90");
  }
  if (payload.location_longitude < -180 || payload.location_longitude > 180) {
    throw new AmlFormatError("location_longitude outside ±180");
  }
  if (payload.location_accuracy < 0) throw new AmlFormatError("location_accuracy must be >= 0");
  if (!(payload.location_time > 0)) throw new AmlFormatError("location_time must be unix milliseconds");
  if (payload.location_confidence < 0 || payload.location_confidence > 1) {
    throw new AmlFormatError("location_confidence must be a fraction in 0..1");
  }
  if (!["gps", "wifi", "cell", "unknown"].includes(payload.location_source)) {
    throw new AmlFormatError("location_source must be gps, wifi, cell, or unknown");
  }
  if (!/^\d{1,16}$/.test(payload.device_imsi)) throw new AmlFormatError("device_imsi must be digits");
  if (!/^\d{1,16}$/.test(payload.device_imei)) throw new AmlFormatError("device_imei must be digits");
  if (!/^\d{3}$/.test(payload.cell_network_mcc)) throw new AmlFormatError("cell_network_mcc must be 3 digits");
  if (!/^\d{2,3}$/.test(payload.cell_network_mnc)) throw new AmlFormatError("cell_network_mnc must be 2 or 3 digits");
}
