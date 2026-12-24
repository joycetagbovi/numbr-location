export type PositioningMethod = "G" | "W" | "C" | "N";

export interface AmlLocationFix {
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  altitudeMeters?: number | null;
  confidence: number;
  method: PositioningMethod;
  timeUtcMillis: number;
}

export interface AmlIdentity {
  imsi?: string | null;
  imei?: string | null;
  msisdn?: string | null;
  homeMcc?: string | null;
  homeMnc?: string | null;
  networkMcc: string;
  networkMnc: string;
  deviceModel?: string | null;
}

export interface HttpsAmlPayload {
  v: number;
  location_latitude: number;
  location_longitude: number;
  location_accuracy: number;
  location_time: number;
  location_confidence: number;
  location_source: "gps" | "wifi" | "cell" | "unknown";
  device_imsi: string;
  device_imei: string;
  cell_network_mcc: string;
  cell_network_mnc: string;
  location_altitude?: number;
  time?: number;
  emergency_number?: string;
  source?: string;
  device_number?: string;
  device_model?: string;
  cell_home_mcc?: string;
  cell_home_mnc?: string;
}

export const UNKNOWN_LATITUDE = "+00.00000";
export const UNKNOWN_LONGITUDE = "+000.00000";
export const NORMATIVE_SMS_HEADER = 'A"ML';
