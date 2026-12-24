import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ProtocolDefaults {
  amlVersion: number;
  smsHeader: string;
  httpsBodyFormat: "form" | "json";
  locationConfidence: number;
  sendOffsetsSeconds: number[];
  maxWindowSeconds: number;
  t1TimeoutSeconds: number;
  httpsTimeoutMs: number;
  httpsMaxRetries: number;
}

export interface CountryProfile {
  id: string;
  countryIso: string;
  name: string;
  mcc: string[];
  emergencyNumbers: string[];
  protocol: {
    amlVersion?: number;
    transports?: string[];
    httpsBodyFormat?: "form" | "json";
    locationConfidence?: number;
    sendOffsetsSeconds?: number[];
    maxWindowSeconds?: number;
    t1TimeoutSeconds?: number;
    httpsTimeoutMs?: number;
    httpsMaxRetries?: number;
    smsPartialImsi?: boolean;
    includeAltitude?: boolean;
    includeTimeOfCommunication?: boolean;
  };
  endpoints: {
    kind: "placeholder" | "test" | "production";
    httpsUrl: string | null;
    smsDestination: string | null;
    smsLocalFormat?: string | null;
    emergencyEmail?: string | null;
    nationalEndpointResponsive?: boolean;
    fallbackTransports?: string[];
    fallbackSmsEnv?: string | null;
    fallbackEmailEnv?: string | null;
    fallbackSmsRecipient?: string | null;
    fallbackEmailRecipient?: string | null;
    notes: string;
  };
}

export interface AmlCountryConfig {
  schemaVersion: string;
  defaults: ProtocolDefaults;
  profiles: CountryProfile[];
}

export interface ResolvedProfile {
  profile: CountryProfile;
  amlVersion: number;
  httpsBodyFormat: "form" | "json";
  locationConfidence: number;
  sendOffsetsSeconds: number[];
  maxWindowSeconds: number;
  transports: string[];
  includeAltitude: boolean;
  includeTimeOfCommunication: boolean;
  httpsTimeoutMs: number;
  httpsMaxRetries: number;
}

export function defaultConfigPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../../config/aml-countries.json"),
    resolve(here, "../../../../config/aml-countries.json"),
    resolve(process.cwd(), "config/aml-countries.json"),
    resolve(process.cwd(), "../../config/aml-countries.json"),
  ];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      // try the next layout (source tree vs compiled dist)
    }
  }
  return candidates[0];
}

export function loadCountryConfig(path = process.env.AML_COUNTRIES_PATH ?? defaultConfigPath()): AmlCountryConfig {
  return JSON.parse(readFileSync(path, "utf8")) as AmlCountryConfig;
}

export function resolveProfile(config: AmlCountryConfig, profile: CountryProfile): ResolvedProfile {
  const defaults = config.defaults;
  const protocol = profile.protocol ?? {};
  return {
    profile,
    amlVersion: protocol.amlVersion ?? defaults.amlVersion,
    httpsBodyFormat: protocol.httpsBodyFormat ?? defaults.httpsBodyFormat,
    locationConfidence: protocol.locationConfidence ?? defaults.locationConfidence,
    sendOffsetsSeconds: protocol.sendOffsetsSeconds ?? defaults.sendOffsetsSeconds,
    maxWindowSeconds: protocol.maxWindowSeconds ?? defaults.maxWindowSeconds,
    transports: protocol.transports ?? ["sms", "https"],
    includeAltitude: protocol.includeAltitude ?? false,
    includeTimeOfCommunication: protocol.includeTimeOfCommunication ?? true,
    httpsTimeoutMs: protocol.httpsTimeoutMs ?? defaults.httpsTimeoutMs,
    httpsMaxRetries: protocol.httpsMaxRetries ?? defaults.httpsMaxRetries,
  };
}

export function selectProfile(
  config: AmlCountryConfig,
  visitedMcc: string | undefined,
  homeMcc: string | undefined,
  emergencyNumber: string,
): ResolvedProfile | null {
  const number = emergencyNumber.replace(/\D/g, "");
  for (const mcc of [visitedMcc, homeMcc].filter((value): value is string => Boolean(value))) {
    const match = config.profiles.find(
      (profile) => profile.id !== "test" && profile.mcc.includes(mcc) && profile.emergencyNumbers.includes(number),
    );
    if (match) return resolveProfile(config, match);
  }
  const eu = config.profiles.find((profile) => profile.id === "eu-112" && profile.emergencyNumbers.includes(number));
  return eu ? resolveProfile(config, eu) : null;
}

/** Explicit lab selection. Dialing 112 never selects the `test` profile. */
export function selectProfileById(config: AmlCountryConfig, id: string): ResolvedProfile | null {
  const profile = config.profiles.find((item) => item.id === id);
  return profile ? resolveProfile(config, profile) : null;
}

export const TEST_EMERGENCY_EMAIL = "kebba@number.web.za";
export const TEST_SMS_E164 = "+27834337276";
export const TEST_SMS_LOCAL = "0834337276";

export function normalizeTestSmsDestination(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits === "0834337276" || digits === "27834337276") return TEST_SMS_E164;
  return raw.trim();
}

export function testSmsDestination(profile: ResolvedProfile): string | null {
  if (profile.profile.id !== "test") return profile.profile.endpoints.smsDestination;
  const override = process.env.AML_EMERGENCY_SMS_TO;
  return normalizeTestSmsDestination(override && override.trim() ? override : profile.profile.endpoints.smsDestination ?? TEST_SMS_E164);
}

/**
 * Split a comma-separated recipient list (AML_EMERGENCY_EMAIL_TO may hold
 * several addresses, e.g. "kebba@number.web.za,ceo@enumbr.com").
 */
export function splitEmailRecipients(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(/[,;]/)) {
    const value = part.trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

export function testEmailDestination(profile: ResolvedProfile): string | null {
  if (profile.profile.id !== "test") return profile.profile.endpoints.emergencyEmail ?? null;
  const override = process.env.AML_EMERGENCY_EMAIL_TO;
  return (override && override.trim() ? override : profile.profile.endpoints.emergencyEmail ?? TEST_EMERGENCY_EMAIL).trim();
}

export function nationalEndpointResponsive(profile: ResolvedProfile): boolean {
  return profile.profile.endpoints.nationalEndpointResponsive !== false;
}

export function fallbackTransports(profile: ResolvedProfile): string[] {
  return profile.profile.endpoints.fallbackTransports ?? [];
}

function envValue(name: string | null | undefined): string | null {
  if (!name) return null;
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/**
 * Fallback SMS recipient.
 * South Africa checks AML_ZA_SMS_TO, then AML_EMERGENCY_SMS_TO, then the
 * temporary profile default +27834337276.
 */
export function fallbackSmsDestination(profile: ResolvedProfile): string | null {
  const endpoints = profile.profile.endpoints;
  const configured =
    profile.profile.id === "za"
      ? envValue(endpoints.fallbackSmsEnv) ??
        envValue("AML_EMERGENCY_SMS_TO") ??
        endpoints.fallbackSmsRecipient ??
        null
      : envValue(endpoints.fallbackSmsEnv) ??
        envValue("AML_FALLBACK_SMS_TO") ??
        envValue("AML_EMERGENCY_SMS_TO") ??
        endpoints.fallbackSmsRecipient ??
        null;
  return configured ? normalizeTestSmsDestination(configured) : null;
}

/**
 * Fallback email recipient.
 * South Africa checks AML_ZA_EMAIL_TO, then AML_EMERGENCY_EMAIL_TO, then the
 * temporary profile default kebba@number.web.za.
 */
export function fallbackEmailDestination(profile: ResolvedProfile): string | null {
  const endpoints = profile.profile.endpoints;
  if (profile.profile.id === "za") {
    return (
      envValue(endpoints.fallbackEmailEnv) ??
      envValue("AML_EMERGENCY_EMAIL_TO") ??
      endpoints.fallbackEmailRecipient ??
      null
    );
  }
  return (
    envValue(endpoints.fallbackEmailEnv) ??
    envValue("AML_FALLBACK_EMAIL_TO") ??
    envValue("AML_EMERGENCY_EMAIL_TO") ??
    endpoints.fallbackEmailRecipient ??
    null
  );
}

export function primaryHttpsAttemptAllowed(profile: ResolvedProfile): boolean {
  if (!nationalEndpointResponsive(profile)) return false;
  const url = profile.profile.endpoints.httpsUrl;
  if (!url || !profile.transports.includes("https")) return false;
  if (profile.profile.endpoints.kind === "placeholder") return false;
  return true;
}
