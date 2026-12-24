import assert from "node:assert/strict";
import test from "node:test";
import { decodeHttpsForm, decodeHttpsJson, encodeHttpsForm, encodeHttpsJson, buildHttpsPayload } from "../src/protocol/https.js";
import { buildPidfLo, validatePidfLo } from "../src/protocol/pidf.js";
import { encodeSms, parseSms } from "../src/protocol/sms.js";

const identity = {
  imsi: "262011234567890",
  imei: "356708041746734",
  msisdn: "+4915112345678",
  homeMcc: "262",
  homeMnc: "01",
  networkMcc: "262",
  networkMnc: "01",
};

const location = {
  latitude: 52.520008,
  longitude: 13.404954,
  accuracyMeters: 18.4,
  altitudeMeters: 34,
  confidence: 0.68,
  method: "G" as const,
  timeUtcMillis: Date.UTC(2026, 11, 23, 4, 15, 30),
};

test("SMS encoder emits normative header and exact ml", () => {
  const sms = encodeSms({ location, identity, includeAltitude: true, timeOfCommunicationUtcMillis: location.timeUtcMillis });
  assert.equal(sms.startsWith('A"ML=1;'), true);
  assert.match(sms, /;lt=\+52\.52001;/);
  assert.match(sms, /;si=262010000000000;/);
  const parsed = parseSms(sms);
  assert.equal(parsed.fields.ml, String(sms.length));
});

test("HTTPS JSON and form round-trip Annex B fields", () => {
  const payload = buildHttpsPayload({
    location,
    identity,
    emergencyNumber: "112",
    callStartUtcMillis: location.timeUtcMillis,
  });
  const json = decodeHttpsJson(encodeHttpsJson(payload));
  const form = decodeHttpsForm(encodeHttpsForm(payload));
  assert.equal(json.location_source, "gps");
  assert.equal(form.emergency_number, "112");
  assert.equal(json.cell_network_mcc, "262");
});

test("PIDF-LO circle validates and SIP headers request routing", () => {
  const pidf = buildPidfLo({ location, entity: "pres:+4915112345678@number.local" });
  assert.deepEqual(validatePidfLo(pidf.xml), []);
  assert.equal(pidf.headers["Geolocation-Routing"], "yes");
  assert.match(pidf.headers.Geolocation, /^<cid:/);
  assert.match(pidf.xml, /gs:Sphere|gs:Circle/);
});
