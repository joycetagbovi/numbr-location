import { AmlLocationFix } from "./types.js";

export interface PidfLoDocument {
  contentType: "application/pidf+xml";
  xml: string;
  headers: {
    Geolocation: string;
    "Geolocation-Routing": "yes";
  };
  contentId: string;
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function methodName(method: AmlLocationFix["method"]): string {
  switch (method) {
    case "G":
      return "GPS";
    case "W":
      return "WLAN";
    case "C":
      return "CELL";
    default:
      return "Manual";
  }
}

/**
 * RFC 4119 / RFC 5491 PIDF-LO circle, ready for RFC 6442 SIP conveyance.
 */
export function buildPidfLo(options: {
  location: AmlLocationFix;
  entity: string;
  contentId?: string;
  retentionSeconds?: number;
}): PidfLoDocument {
  const located =
    options.location.latitude != null &&
    options.location.longitude != null &&
    options.location.method !== "N";
  const lat = located ? options.location.latitude! : 0;
  const lon = located ? options.location.longitude! : 0;
  const radius = located ? Math.max(0, options.location.accuracyMeters ?? 0) : 0;
  const contentId = options.contentId ?? `aml-${Date.now()}@number.local`;
  const timestamp = new Date(options.location.timeUtcMillis).toISOString().replace(/\.\d{3}Z$/, "Z");
  const retention = new Date(Date.now() + (options.retentionSeconds ?? 3600) * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const altitude =
    located && options.location.altitudeMeters != null
      ? `\n            <gs:Sphere srsName="urn:ogc:def:crs:EPSG::4979">\n              <gml:pos>${lat.toFixed(5)} ${lon.toFixed(5)} ${options.location.altitudeMeters.toFixed(1)}</gml:pos>\n              <gs:radius uom="urn:ogc:def:uom:EPSG::9001">${radius.toFixed(1)}</gs:radius>\n            </gs:Sphere>`
      : "";

  const shape = altitude
    ? altitude
    : `
            <gs:Circle srsName="urn:ogc:def:crs:EPSG::4326">
              <gml:pos>${lat.toFixed(5)} ${lon.toFixed(5)}</gml:pos>
              <gs:radius uom="urn:ogc:def:uom:EPSG::9001">${radius.toFixed(1)}</gs:radius>
            </gs:Circle>`;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<presence xmlns="urn:ietf:params:xml:ns:pidf"
          xmlns:gp="urn:ietf:params:xml:ns:pidf:geopriv10"
          xmlns:gml="http://www.opengis.net/gml"
          xmlns:gs="http://www.opengis.net/pidflo/1.0"
          entity="${xmlEscape(options.entity)}">
  <tuple id="aml">
    <status>
      <gp:geopriv>
        <gp:location-info>${shape}
        </gp:location-info>
        <gp:usage-rules>
          <gp:retransmission-allowed>true</gp:retransmission-allowed>
          <gp:retention-expiry>${retention}</gp:retention-expiry>
        </gp:usage-rules>
        <gp:method>${methodName(located ? options.location.method : "N")}</gp:method>
      </gp:geopriv>
    </status>
    <timestamp>${timestamp}</timestamp>
  </tuple>
</presence>
`;

  return {
    contentType: "application/pidf+xml",
    xml,
    contentId,
    headers: {
      Geolocation: `<cid:${contentId}>`,
      "Geolocation-Routing": "yes",
    },
  };
}

export function validatePidfLo(xml: string): string[] {
  const errors: string[] = [];
  if (!xml.includes('xmlns="urn:ietf:params:xml:ns:pidf"')) errors.push("missing PIDF namespace");
  if (!xml.includes("urn:ietf:params:xml:ns:pidf:geopriv10")) errors.push("missing GeoPriv namespace");
  if (!xml.includes("<gp:geopriv>")) errors.push("missing geopriv element");
  if (!xml.includes("<gml:pos>")) errors.push("missing gml:pos");
  if (!xml.includes("<gs:Circle") && !xml.includes("<gs:Sphere")) errors.push("missing Circle or Sphere shape");
  if (!xml.includes("<gs:radius")) errors.push("missing radius");
  if (!xml.includes("EPSG::4326") && !xml.includes("EPSG::4979")) errors.push("missing WGS84 CRS");
  const pos = xml.match(/<gml:pos>([^<]+)<\/gml:pos>/);
  if (!pos) {
    errors.push("gml:pos is empty");
  } else {
    const parts = pos[1].trim().split(/\s+/).map(Number);
    if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) errors.push("gml:pos is not numeric");
    else {
      if (parts[0] < -90 || parts[0] > 90) errors.push("PIDF latitude outside ±90");
      if (parts[1] < -180 || parts[1] > 180) errors.push("PIDF longitude outside ±180");
    }
  }
  return errors;
}
