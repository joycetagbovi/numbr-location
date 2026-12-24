export interface CheckResult {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

function add(checks: CheckResult["checks"], name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
}

export function validateSms(raw: string): CheckResult {
  const checks: CheckResult["checks"] = [];
  const text = raw.trim();
  const fields: Record<string, string> = {};
  for (const pair of text.split(";")) {
    const eq = pair.indexOf("=");
    if (eq > 0) fields[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const header = fields['A"ML'] ?? fields.AML;
  add(checks, "header", header != null, 'SMS starts with A"ML or AML');
  add(checks, "version", header === "1" || Number(header) >= 1, `version=${header ?? "missing"}`);
  for (const key of ["lt", "lg", "rd", "top", "lc", "pm", "si", "ei", "mcc", "mnc", "ml"]) {
    add(checks, `field:${key}`, fields[key] != null, fields[key] ?? "missing");
  }
  const lat = Number(fields.lt);
  const lon = Number(fields.lg);
  add(checks, "latitude-range", Number.isFinite(lat) && lat >= -90 && lat <= 90, fields.lt ?? "");
  add(checks, "longitude-range", Number.isFinite(lon) && lon >= -180 && lon <= 180, fields.lg ?? "");
  add(checks, "top-format", /^\d{14}$/.test(fields.top ?? ""), fields.top ?? "");
  add(checks, "pm", /^[GWCN]$/.test(fields.pm ?? ""), fields.pm ?? "");
  add(checks, "mcc", /^\d{3}$/.test(fields.mcc ?? ""), fields.mcc ?? "");
  add(checks, "mnc", /^\d{2,3}$/.test(fields.mnc ?? ""), fields.mnc ?? "");
  add(checks, "ml", Number(fields.ml) === text.length, `ml=${fields.ml} length=${text.length}`);
  return { ok: checks.every((check) => check.ok), checks };
}

export function validateHttps(body: string, contentType: string): CheckResult {
  const checks: CheckResult["checks"] = [];
  let record: Record<string, unknown> = {};
  try {
    if (contentType.includes("json") || body.trim().startsWith("{")) {
      record = JSON.parse(body) as Record<string, unknown>;
      add(checks, "json-parse", true, "JSON object");
    } else {
      for (const pair of body.split("&")) {
        const eq = pair.indexOf("=");
        if (eq >= 0) record[decodeURIComponent(pair.slice(0, eq))] = decodeURIComponent(pair.slice(eq + 1));
      }
      add(checks, "form-parse", true, "form body");
    }
  } catch (error) {
    add(checks, "parse", false, error instanceof Error ? error.message : "parse failed");
    return { ok: false, checks };
  }
  for (const key of [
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
  ]) {
    add(checks, `field:${key}`, record[key] !== undefined && record[key] !== "", String(record[key] ?? "missing"));
  }
  const lat = Number(record.location_latitude);
  const lon = Number(record.location_longitude);
  const confidence = Number(record.location_confidence);
  add(checks, "latitude-range", lat >= -90 && lat <= 90, String(record.location_latitude));
  add(checks, "longitude-range", lon >= -180 && lon <= 180, String(record.location_longitude));
  add(checks, "confidence-fraction", confidence >= 0 && confidence <= 1, String(record.location_confidence));
  add(
    checks,
    "location_source",
    ["gps", "wifi", "cell", "unknown"].includes(String(record.location_source)),
    String(record.location_source),
  );
  return { ok: checks.every((check) => check.ok), checks };
}

export function validatePidf(xml: string): CheckResult {
  const checks: CheckResult["checks"] = [];
  add(checks, "pidf-ns", xml.includes('xmlns="urn:ietf:params:xml:ns:pidf"'), "PIDF namespace");
  add(checks, "geopriv-ns", xml.includes("urn:ietf:params:xml:ns:pidf:geopriv10"), "GeoPriv namespace");
  add(checks, "gml-pos", xml.includes("<gml:pos>"), "gml:pos");
  add(checks, "shape", xml.includes("<gs:Circle") || xml.includes("<gs:Sphere"), "Circle or Sphere");
  add(checks, "radius", xml.includes("<gs:radius"), "radius");
  add(checks, "crs", xml.includes("EPSG::4326") || xml.includes("EPSG::4979"), "WGS84 CRS");
  const pos = xml.match(/<gml:pos>([^<]+)<\/gml:pos>/);
  if (!pos) {
    add(checks, "pos-parse", false, "missing position");
  } else {
    const parts = pos[1].trim().split(/\s+/).map(Number);
    add(checks, "pos-parse", parts.length >= 2 && parts.every((n) => Number.isFinite(n)), pos[1]);
    if (parts.length >= 2) {
      add(checks, "pos-lat", parts[0] >= -90 && parts[0] <= 90, String(parts[0]));
      add(checks, "pos-lon", parts[1] >= -180 && parts[1] <= 180, String(parts[1]));
    }
  }
  return { ok: checks.every((check) => check.ok), checks };
}

export const TEST_EMERGENCY_EMAIL = "kebba@number.web.za";
export const TEST_SMS_E164 = "+27834337276";
export const TEST_SMS_LOCAL = "0834337276";

export function smsDestinationMatches(raw: string | undefined): boolean {
  if (!raw) return false;
  const digits = raw.replace(/\D/g, "");
  return raw.trim() === TEST_SMS_E164 || digits === "27834337276" || digits === "0834337276";
}

export function validateSmsDelivery(input: { sms: string; to?: string; localFormat?: string }): CheckResult {
  const payload = validateSms(input.sms);
  const checks = [...payload.checks];
  const destinationOk = smsDestinationMatches(input.to) || smsDestinationMatches(input.localFormat);
  add(
    checks,
    "sms-destination",
    destinationOk,
    input.to ?? input.localFormat ?? "missing destination",
  );
  return { ok: checks.every((check) => check.ok), checks };
}

export function validateEmergencyEmail(raw: string, expectedTo = TEST_EMERGENCY_EMAIL): CheckResult {
  const checks: CheckResult["checks"] = [];
  add(checks, "recipient", raw.toLowerCase().includes(expectedTo.toLowerCase()), expectedTo);
  add(checks, "latitude", /Latitude:\s*-?\d+(\.\d+)?/.test(raw), "latitude line");
  add(checks, "longitude", /Longitude:\s*-?\d+(\.\d+)?/.test(raw), "longitude line");
  add(checks, "accuracy", /Accuracy metres:\s*\d+(\.\d+)?/.test(raw), "accuracy line");
  add(checks, "utc", /UTC timestamp:\s*\d{4}-\d{2}-\d{2}T/.test(raw), "UTC timestamp");
  add(checks, "google-maps", raw.includes("https://maps.google.com/?q="), "Google Maps link");
  add(checks, "openstreetmap", raw.includes("https://www.openstreetmap.org/?mlat="), "OpenStreetMap link");
  add(checks, "etsi-sms", raw.includes('A"ML=') || raw.includes("AML="), "ETSI SMS payload");
  add(checks, "etsi-https-json", raw.includes("location_latitude"), "ETSI HTTPS JSON");
  add(checks, "pidf-content-type", raw.includes("application/pidf+xml"), "PIDF-LO content type");
  add(checks, "pidf-xml", raw.includes("urn:ietf:params:xml:ns:pidf") && raw.includes("<gml:pos>"), "PIDF-LO XML");
  return { ok: checks.every((check) => check.ok), checks };
}

export function formatReport(kind: string, result: CheckResult): string {
  const lines = [`${result.ok ? "PASS" : "FAIL"} ${kind}`];
  for (const check of result.checks) {
    lines.push(`  ${check.ok ? "PASS" : "FAIL"} ${check.name}: ${check.detail}`);
  }
  return lines.join("\n");
}
