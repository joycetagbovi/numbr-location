import {
  AmlIdentity,
  AmlLocationFix,
  NORMATIVE_SMS_HEADER,
  UNKNOWN_LATITUDE,
  UNKNOWN_LONGITUDE,
} from "./types.js";

export class AmlFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AmlFormatError";
  }
}

export function formatLatitude(value: number): string {
  if (value < -90 || value > 90) throw new AmlFormatError(`Latitude ${value} is outside ±90`);
  return formatSigned(value, 2);
}

export function formatLongitude(value: number): string {
  if (value < -180 || value > 180) throw new AmlFormatError(`Longitude ${value} is outside ±180`);
  return formatSigned(value, 1);
}

function formatSigned(value: number, integerDigitsMin: number): string {
  const sign = value < 0 ? "-" : "+";
  const scaled = Math.abs(value).toFixed(5);
  const [integer, fraction] = scaled.split(".");
  return `${sign}${integer.padStart(integerDigitsMin, "0")}.${fraction}`;
}

export function formatTop(utcMillis: number): string {
  const date = new Date(utcMillis);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export function partialImsi(imsi: string | null | undefined, homeMcc?: string | null, homeMnc?: string | null): string {
  let prefix = "00000";
  if (imsi && /^\d{5,}$/.test(imsi)) {
    const mncLength = homeMnc && homeMnc.length >= 2 ? Math.min(3, Math.max(2, homeMnc.length)) : 2;
    prefix = imsi.slice(0, 3 + mncLength);
  } else if (homeMcc && homeMnc) {
    prefix = `${homeMcc}${homeMnc}`;
  }
  return prefix.replace(/\D/g, "").padEnd(15, "0").slice(0, 15);
}

export function digitsOrFallback(value: string | null | undefined, width: number): string {
  const digits = (value ?? "").replace(/\D/g, "");
  if (digits.length >= 14 && digits.length <= 16) return digits;
  if (!digits) return "0".repeat(width);
  return digits.padEnd(width, "0").slice(0, 16);
}

export function appendMessageLength(withoutLength: string): string {
  let digits = 1;
  while (true) {
    const total = withoutLength.length + ";ml=".length + digits;
    const needed = String(total).length;
    if (needed === digits) return `${withoutLength};ml=${total}`;
    digits = needed;
  }
}

export function encodeSms(options: {
  location: AmlLocationFix;
  identity: AmlIdentity;
  version?: number;
  includeAltitude?: boolean;
  timeOfCommunicationUtcMillis?: number;
  headerName?: string;
}): string {
  const version = options.version ?? 1;
  const header = options.headerName ?? NORMATIVE_SMS_HEADER;
  const located =
    options.location.latitude != null &&
    options.location.longitude != null &&
    options.location.method !== "N";
  const fields: Array<[string, string]> = [
    [header, String(version)],
    ["lt", located ? formatLatitude(options.location.latitude!) : UNKNOWN_LATITUDE],
    ["lg", located ? formatLongitude(options.location.longitude!) : UNKNOWN_LONGITUDE],
    ["rd", located && options.location.accuracyMeters != null ? String(Math.min(99999, Math.max(0, Math.round(options.location.accuracyMeters)))) : "N"],
    ["top", formatTop(options.location.timeUtcMillis)],
    ["lc", located ? String(Math.min(99, Math.max(1, Math.round(options.location.confidence * 100)))) : "0"],
    ["pm", located ? options.location.method : "N"],
    ["si", partialImsi(options.identity.imsi, options.identity.homeMcc, options.identity.homeMnc)],
    ["ei", digitsOrFallback(options.identity.imei, 15)],
    ["mcc", options.identity.networkMcc],
    ["mnc", options.identity.networkMnc],
  ];
  if (options.includeAltitude) {
    const altitude = located ? options.location.altitudeMeters ?? 0 : 0;
    fields.push(["al", altitude.toFixed(1)]);
  }
  if (options.timeOfCommunicationUtcMillis != null) {
    fields.push(["toc", formatTop(options.timeOfCommunicationUtcMillis)]);
  }
  return appendMessageLength(fields.map(([k, v]) => `${k}=${v}`).join(";"));
}

export interface ParsedSms {
  headerName: string;
  version: number;
  fields: Record<string, string>;
  raw: string;
}

export function parseSms(raw: string): ParsedSms {
  const text = raw.trim();
  if (!text) throw new AmlFormatError("Empty AML SMS");
  const fields: Record<string, string> = {};
  for (const pair of text.split(";")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new AmlFormatError(`Malformed AML attribute '${pair}'`);
    fields[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const headerName = fields[NORMATIVE_SMS_HEADER] != null ? NORMATIVE_SMS_HEADER : fields.AML != null ? "AML" : "";
  if (!headerName) throw new AmlFormatError('AML SMS must include A"ML or AML header');
  for (const required of ["lt", "lg", "rd", "top", "lc", "pm", "si", "ei", "mcc", "mnc", "ml"]) {
    if (fields[required] == null) throw new AmlFormatError(`Missing mandatory SMS field '${required}'`);
  }
  const version = Number(fields[headerName]);
  if (!Number.isInteger(version) || version < 1) throw new AmlFormatError("AML version must be a positive integer");
  validateSmsFields(fields, text);
  return { headerName, version, fields, raw: text };
}

export function validateSmsFields(fields: Record<string, string>, raw?: string): void {
  const lat = Number(fields.lt);
  const lon = Number(fields.lg);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new AmlFormatError("Invalid lt");
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw new AmlFormatError("Invalid lg");
  if (fields.lt.length > 9) throw new AmlFormatError("lt exceeds 9 characters");
  if (fields.lg.length > 10) throw new AmlFormatError("lg exceeds 10 characters");
  if (fields.rd !== "N" && !/^\d+(\.\d+)?$/.test(fields.rd)) throw new AmlFormatError("rd must be metres or N");
  if (!/^\d{14}$/.test(fields.top)) throw new AmlFormatError("top must be yyyyMMddHHmmss");
  if (!/^\d{1,2}$/.test(fields.lc) || Number(fields.lc) > 99) throw new AmlFormatError("lc must be 0..99");
  if (!/^[GWCN]$/.test(fields.pm)) throw new AmlFormatError("pm must be G, W, C, or N");
  if (!/^\d{1,15}$/.test(fields.si)) throw new AmlFormatError("si must be 1-15 digits");
  if (!/^\d{1,16}$/.test(fields.ei)) throw new AmlFormatError("ei must be 1-16 digits");
  if (!/^\d{3}$/.test(fields.mcc)) throw new AmlFormatError("mcc must be 3 digits");
  if (!/^\d{2,3}$/.test(fields.mnc)) throw new AmlFormatError("mnc must be 2 or 3 digits");
  if (raw != null && Number(fields.ml) !== raw.length) {
    throw new AmlFormatError(`ml=${fields.ml} does not equal SMS length ${raw.length}`);
  }
}
