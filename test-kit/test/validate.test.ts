import assert from "node:assert/strict";
import test from "node:test";
import {
  TEST_EMERGENCY_EMAIL,
  TEST_SMS_E164,
  TEST_SMS_LOCAL,
  validateEmergencyEmail,
  validateHttps,
  validatePidf,
  validateSms,
  validateSmsDelivery,
} from "../src/validate.js";

test("rejects SMS with wrong message length", () => {
  const sms = 'A"ML=1;lt=+52.52001;lg=+13.40495;rd=18;top=20261223041530;lc=68;pm=G;si=262010000000000;ei=356708041746734;mcc=262;mnc=01;ml=1';
  const result = validateSms(sms);
  assert.equal(result.ok, false);
});

test("accepts a well-formed HTTPS JSON payload", () => {
  const body = JSON.stringify({
    v: 1,
    location_latitude: 52.52,
    location_longitude: 13.405,
    location_accuracy: 12,
    location_time: Date.now(),
    location_confidence: 0.68,
    location_source: "gps",
    device_imsi: "262010000000000",
    device_imei: "000000000000000",
    cell_network_mcc: "262",
    cell_network_mnc: "01",
  });
  assert.equal(validateHttps(body, "application/json").ok, true);
});

test("accepts SMS addressed to the South African test endpoint", () => {
  const payload = finalizeMl(
    'A"ML=1;lt=-33.92487;lg=+018.42406;rd=9;top=20261223041530;lc=68;pm=G;si=655010000000000;ei=356708041746734;mcc=655;mnc=01;ml=PLACEHOLDER',
  );
  assert.equal(validateSms(payload).ok, true);
  assert.equal(validateSmsDelivery({ sms: payload, to: TEST_SMS_E164 }).ok, true);
  assert.equal(validateSmsDelivery({ sms: payload, to: TEST_SMS_LOCAL }).ok, true);
  assert.equal(validateSmsDelivery({ sms: payload, localFormat: TEST_SMS_LOCAL }).ok, true);
  assert.equal(validateSmsDelivery({ sms: payload, to: "112" }).ok, false);
});

test("accepts a captured emergency email for the test mailbox", () => {
  const raw = [
    "From: aml-test@number.local",
    `To: ${TEST_EMERGENCY_EMAIL}`,
    "Subject: AML emergency location",
    "Content-Type: multipart/mixed; boundary=aml",
    "",
    "--aml",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Latitude: -33.92487",
    "Longitude: 18.424055",
    "Accuracy metres: 9",
    "UTC timestamp: 2026-12-23T04:15:30.000Z",
    "Google Maps: https://maps.google.com/?q=-33.92487,18.424055",
    "OpenStreetMap: https://www.openstreetmap.org/?mlat=-33.92487&mlon=18.424055",
    'A"ML=1;lt=-33.92487',
    '{"location_latitude":-33.92487}',
    "",
    "--aml",
    "Content-Type: application/pidf+xml; charset=utf-8",
    "",
    '<presence xmlns="urn:ietf:params:xml:ns:pidf"><gml:pos>-33.92487 18.424055</gml:pos></presence>',
    "--aml--",
  ].join("\r\n");
  assert.equal(validateEmergencyEmail(raw).ok, true);
});

function finalizeMl(template: string): string {
  const prefix = template.replace(/ml=PLACEHOLDER$/, "ml=");
  let length = prefix.length + 1;
  for (let i = 0; i < 4; i += 1) {
    length = prefix.length + String(length).length;
  }
  return `${prefix}${length}`;
}

test("accepts PIDF-LO circle XML", () => {
  const xml = `<?xml version="1.0"?>
<presence xmlns="urn:ietf:params:xml:ns:pidf" xmlns:gp="urn:ietf:params:xml:ns:pidf:geopriv10" xmlns:gml="http://www.opengis.net/gml" xmlns:gs="http://www.opengis.net/pidflo/1.0" entity="pres:test@number.local">
  <tuple id="aml"><status><gp:geopriv><gp:location-info>
    <gs:Circle srsName="urn:ogc:def:crs:EPSG::4326"><gml:pos>52.52001 13.40495</gml:pos><gs:radius uom="urn:ogc:def:uom:EPSG::9001">12.0</gs:radius></gs:Circle>
  </gp:location-info></gp:geopriv></status></tuple>
</presence>`;
  assert.equal(validatePidf(xml).ok, true);
});
