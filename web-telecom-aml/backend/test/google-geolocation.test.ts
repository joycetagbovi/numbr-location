import assert from "node:assert/strict";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import test from "node:test";
import { loadCountryConfig } from "../src/config.js";
import {
  buildGoogleGeolocationRequestBody,
  geolocateWithGoogle,
  googleGeolocationEnabled,
  parseGoogleGeolocationObservation,
  redactGoogleGeolocationSecrets,
} from "../src/google-geolocation.js";
import { locationProviderPriority, resolveLocationSubmission } from "../src/location-providers.js";
import { createBackend } from "../src/server.js";

const TEST_KEY = "test-google-geolocation-key-do-not-leak";

const CELL_TOWER = {
  cellId: 170402199,
  locationAreaCode: 35632,
  mobileCountryCode: 310,
  mobileNetworkCode: 410,
  age: 0,
  signalStrength: -60,
  timingAdvance: 15,
};

const WIFI_APS = [
  { macAddress: "3c:37:86:5d:75:d4", signalStrength: -35, signalToNoiseRatio: 0, channel: 11, age: 0 },
  { macAddress: "30:86:2d:c4:29:d0", signalStrength: -40, signalToNoiseRatio: 4, channel: 6, age: 0 },
];

async function listen(server: { listen: (port: number, host: string, cb: () => void) => void; address: () => unknown }): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return (address as { port: number }).port;
}

function snapshotEnv(): Record<string, string | undefined> {
  const names = [
    "GOOGLE_GEOLOCATION_API_KEY",
    "GOOGLE_GEOLOCATION_API_URL",
    "GOOGLE_GEOLOCATION_TIMEOUT_MS",
    "GOOGLE_GEOLOCATION_ENABLED",
    "LOCATION_PROVIDER_PRIORITY",
    "AML_SMS_SINK_URL",
    "AML_PIDF_SINK_URL",
  ];
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}

function restoreEnv(previous: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

interface MockGoogle {
  port: number;
  hits: number;
  bodies: unknown[];
  urls: string[];
  close: () => void;
}

async function startMockGoogle(handler: (req: IncomingMessage, body: unknown, res: ServerResponse) => void): Promise<MockGoogle> {
  const state: MockGoogle = {
    port: 0,
    hits: 0,
    bodies: [],
    urls: [],
    close: () => undefined,
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      state.hits += 1;
      state.urls.push(req.url ?? "");
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsed: unknown = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = raw;
      }
      state.bodies.push(parsed);
      handler(req, parsed, res);
    });
  });
  state.port = await listen(server);
  state.close = () => server.close();
  return state;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function startPsap(): Promise<{ port: number; received: Array<{ path: string; body: string }>; close: () => void }> {
  const received: Array<{ path: string; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      received.push({ path: req.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(200);
      res.end("ok");
    });
  });
  const port = await listen(server);
  return { port, received, close: () => server.close() };
}

async function createTestLink(base: string): Promise<string> {
  const created = await fetch(`${base}/v1/aml/links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      emergencyNumber: "112",
      mcc: "001",
      mnc: "01",
      msisdn: "+15555550100",
    }),
  });
  assert.equal(created.status, 201);
  const link = (await created.json()) as { token: string };
  return link.token;
}

test("observation parser keeps valid cell and Wi-Fi fields and drops unusable MACs", () => {
  const observation = parseGoogleGeolocationObservation({
    homeMobileCountryCode: 310,
    homeMobileNetworkCode: 410,
    radioType: "lte",
    carrier: "Vodafone",
    considerIp: true,
    cellTowers: [CELL_TOWER, { cellId: "bad" }],
    wifiAccessPoints: [
      ...WIFI_APS,
      { macAddress: "ff:ff:ff:ff:ff:ff" },
      { macAddress: "00:00:5e:00:00:01" },
      { macAddress: "02:00:00:00:00:01" },
    ],
  });
  assert.equal(observation.cellTowers.length, 1);
  assert.equal(observation.wifiAccessPoints.length, 2);
  assert.equal(observation.radioType, "lte");
  const body = buildGoogleGeolocationRequestBody(observation);
  assert.equal(body.considerIp, false);
});

test("cell-only Google fix maps to pm=C", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, body, res) => {
    assert.equal((body as { considerIp: boolean }).considerIp, false);
    json(res, 200, { location: { lat: 37.7801129, lng: -122.4168229 }, accuracy: 180.052 });
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  delete process.env.GOOGLE_GEOLOCATION_ENABLED;
  try {
    const result = await geolocateWithGoogle(parseGoogleGeolocationObservation({ radioType: "lte", cellTowers: [CELL_TOWER] }));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.method, "C");
      assert.equal(result.latitude, 37.7801129);
      assert.equal(result.accuracyMeters, 180.052);
    }
    assert.equal(google.hits, 1);
    assert.match(google.urls[0], /key=/);
  } finally {
    google.close();
    restoreEnv(previous);
  }
});

test("Wi-Fi Google fix maps to pm=W", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, body, res) => {
    assert.equal((body as { considerIp: boolean }).considerIp, false);
    json(res, 200, { location: { lat: 37.4241173, lng: -122.0915717 }, accuracy: 20 });
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  try {
    const result = await geolocateWithGoogle(parseGoogleGeolocationObservation({ wifiAccessPoints: WIFI_APS }));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.method, "W");
  } finally {
    google.close();
    restoreEnv(previous);
  }
});

test("mixed cell and Wi-Fi observations map to pm=W", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, _body, res) => {
    json(res, 200, { location: { lat: 52.52, lng: 13.405 }, accuracy: 25 });
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  try {
    const result = await geolocateWithGoogle(
      parseGoogleGeolocationObservation({ radioType: "lte", cellTowers: [CELL_TOWER], wifiAccessPoints: WIFI_APS }),
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.method, "W");
  } finally {
    google.close();
    restoreEnv(previous);
  }
});

test("empty signal skips the billable Google call and keeps considerIp false", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, _body, res) => {
    json(res, 200, { location: { lat: 1, lng: 2 }, accuracy: 3 });
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  try {
    const observation = parseGoogleGeolocationObservation({ considerIp: true, cellTowers: [], wifiAccessPoints: [] });
    const body = buildGoogleGeolocationRequestBody(observation);
    assert.equal(body.considerIp, false);
    const result = await geolocateWithGoogle(observation);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "insufficient_signal");
    assert.equal(google.hits, 0);
  } finally {
    google.close();
    restoreEnv(previous);
  }
});

test("missing API key returns a clean fallback result", async () => {
  const previous = snapshotEnv();
  delete process.env.GOOGLE_GEOLOCATION_API_KEY;
  process.env.GOOGLE_GEOLOCATION_ENABLED = "true";
  try {
    assert.equal(googleGeolocationEnabled(), true);
    const result = await geolocateWithGoogle(parseGoogleGeolocationObservation({ cellTowers: [CELL_TOWER], radioType: "lte" }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "missing_key");
      assert.equal(result.message.includes(TEST_KEY), false);
    }
  } finally {
    restoreEnv(previous);
  }
});

for (const status of [400, 403, 404, 429, 500]) {
  test(`HTTP ${status} from Google becomes a fallback result`, async () => {
    const previous = snapshotEnv();
    const google = await startMockGoogle((_req, _body, res) => {
      json(res, status, { error: { message: `denied ${TEST_KEY}` } });
    });
    process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
    process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
    try {
      const result = await geolocateWithGoogle(parseGoogleGeolocationObservation({ radioType: "lte", cellTowers: [CELL_TOWER] }));
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.status, status);
        assert.equal(result.message.includes(TEST_KEY), false);
        assert.equal(result.message.includes("key="), false);
      }
    } finally {
      google.close();
      restoreEnv(previous);
    }
  });
}

test("timeout falls back without leaking the API key", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, _body, res) => {
    setTimeout(() => json(res, 200, { location: { lat: 1, lng: 2 }, accuracy: 3 }), 250);
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  process.env.GOOGLE_GEOLOCATION_TIMEOUT_MS = "40";
  try {
    const result = await geolocateWithGoogle(parseGoogleGeolocationObservation({ radioType: "lte", cellTowers: [CELL_TOWER] }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "timeout");
      assert.equal(result.message.includes(TEST_KEY), false);
    }
  } finally {
    google.close();
    restoreEnv(previous);
  }
});

test("invalid JSON falls back cleanly", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, _body, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{not-json");
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  try {
    const result = await geolocateWithGoogle(parseGoogleGeolocationObservation({ radioType: "lte", cellTowers: [CELL_TOWER] }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "invalid_json");
  } finally {
    google.close();
    restoreEnv(previous);
  }
});

test("API key and query string are redacted from error text", () => {
  const leaked = `POST https://www.googleapis.com/geolocation/v1/geolocate?key=${TEST_KEY} failed`;
  const redacted = redactGoogleGeolocationSecrets(leaked, TEST_KEY);
  assert.equal(redacted.includes(TEST_KEY), false);
  assert.equal(redacted.includes("key=" + TEST_KEY), false);
  assert.match(redacted, /key=\[redacted\]/);
});

test("network errors redact the API key", async () => {
  const previous = snapshotEnv();
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  try {
    const result = await geolocateWithGoogle(parseGoogleGeolocationObservation({ radioType: "lte", cellTowers: [CELL_TOWER] }), {
      apiKey: TEST_KEY,
      apiUrl: "http://127.0.0.1:1/geolocate",
      timeoutMs: 200,
      fetchImpl: (async () => {
        throw new Error(`connect ECONNREFUSED https://www.googleapis.com/geolocation/v1/geolocate?key=${TEST_KEY}`);
      }) as typeof fetch,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.message.includes(TEST_KEY), false);
      assert.match(result.message, /\[redacted\]/);
    }
  } finally {
    restoreEnv(previous);
  }
});

test("default priority is Google then GNSS", () => {
  const previous = snapshotEnv();
  delete process.env.LOCATION_PROVIDER_PRIORITY;
  try {
    assert.deepEqual(locationProviderPriority(), ["google", "gnss"]);
  } finally {
    restoreEnv(previous);
  }
});

test("Google Geolocation is primary before GNSS when cell observations are present", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, body, res) => {
    assert.equal((body as { considerIp: boolean }).considerIp, false);
    json(res, 200, { location: { lat: 48.8566, lng: 2.3522 }, accuracy: 120 });
  });
  const psap = await startPsap();
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${psap.port}/sms`;
  process.env.AML_PIDF_SINK_URL = `http://127.0.0.1:${psap.port}/pidf`;
  delete process.env.LOCATION_PROVIDER_PRIORITY;

  const config = loadCountryConfig();
  const testProfile = config.profiles.find((profile) => profile.id === "test-local");
  assert.ok(testProfile);
  testProfile.endpoints.httpsUrl = `http://127.0.0.1:${psap.port}/https`;

  const backend = createBackend({ config, linkSecret: "geo-secret", publicBaseUrl: "http://127.0.0.1" });
  const port = await listen(backend.server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const token = await createTestLink(base);
    const located = await fetch(`${base}/v1/aml/links/${token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        latitude: 52.520008,
        longitude: 13.404954,
        accuracyMeters: 12,
        method: "G",
        radioType: "lte",
        carrier: "Lab",
        homeMobileCountryCode: 310,
        homeMobileNetworkCode: 410,
        cellTowers: [CELL_TOWER],
      }),
    });
    assert.equal(located.status, 200);
    const payload = (await located.json()) as {
      provider: string;
      method: string;
      sip: { body: string };
    };
    assert.equal(payload.provider, "google-geolocation");
    assert.equal(payload.method, "C");
    assert.equal(google.hits, 1);
    assert.match(payload.sip.body, /48\.8566/);
    assert.match(payload.sip.body, /CELL/);
    const https = psap.received.find((item) => item.path === "/https");
    assert.ok(https);
    assert.match(https.body, /location_source=cell|\"location_source\":\"cell\"/);
    const sms = psap.received.find((item) => item.path === "/sms");
    assert.ok(sms);
    assert.match(sms.body, /pm=C/);
  } finally {
    backend.server.close();
    google.close();
    psap.close();
    restoreEnv(previous);
  }
});

test("browser GNSS submission still works when no cell or Wi-Fi payload is supplied", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, _body, res) => {
    json(res, 500, { error: "should not be called" });
  });
  const psap = await startPsap();
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${psap.port}/sms`;
  process.env.AML_PIDF_SINK_URL = `http://127.0.0.1:${psap.port}/pidf`;

  const config = loadCountryConfig();
  const testProfile = config.profiles.find((profile) => profile.id === "test-local");
  assert.ok(testProfile);
  testProfile.endpoints.httpsUrl = `http://127.0.0.1:${psap.port}/https`;

  const backend = createBackend({ config, linkSecret: "geo-secret", publicBaseUrl: "http://127.0.0.1" });
  const port = await listen(backend.server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const token = await createTestLink(base);
    const located = await fetch(`${base}/v1/aml/links/${token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: 52.520008, longitude: 13.404954, accuracyMeters: 12, method: "G" }),
    });
    assert.equal(located.status, 200);
    const payload = (await located.json()) as { provider: string; method: string; message: string };
    assert.equal(payload.provider, "gnss");
    assert.equal(payload.method, "G");
    assert.equal(payload.message, "Location received");
    assert.equal(google.hits, 0);
  } finally {
    backend.server.close();
    google.close();
    psap.close();
    restoreEnv(previous);
  }
});

test("Google HTTP failure falls back to GNSS coordinates", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, _body, res) => {
    json(res, 403, { error: { message: TEST_KEY } });
  });
  const psap = await startPsap();
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${psap.port}/sms`;
  process.env.AML_PIDF_SINK_URL = `http://127.0.0.1:${psap.port}/pidf`;

  const config = loadCountryConfig();
  const testProfile = config.profiles.find((profile) => profile.id === "test-local");
  assert.ok(testProfile);
  testProfile.endpoints.httpsUrl = `http://127.0.0.1:${psap.port}/https`;

  const backend = createBackend({ config, linkSecret: "geo-secret", publicBaseUrl: "http://127.0.0.1" });
  const port = await listen(backend.server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const token = await createTestLink(base);
    const located = await fetch(`${base}/v1/aml/links/${token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        latitude: 52.520008,
        longitude: 13.404954,
        accuracyMeters: 12,
        method: "G",
        radioType: "lte",
        cellTowers: [CELL_TOWER],
      }),
    });
    assert.equal(located.status, 200);
    const payload = (await located.json()) as { provider: string; method: string; google: { reason: string }; sip: { body: string } };
    assert.equal(payload.provider, "gnss");
    assert.equal(payload.method, "G");
    assert.equal(payload.google.reason, "http_403");
    assert.match(payload.sip.body, /52\.52001/);
    assert.match(payload.sip.body, /GPS/);
    const text = JSON.stringify(payload);
    assert.equal(text.includes(TEST_KEY), false);
  } finally {
    backend.server.close();
    google.close();
    psap.close();
    restoreEnv(previous);
  }
});

test("token-gated geolocate endpoint resolves Wi-Fi without leaking the key", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, body, res) => {
    assert.equal((body as { considerIp: boolean }).considerIp, false);
    json(res, 200, { location: { lat: 37.4241173, lng: -122.0915717 }, accuracy: 20 });
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;

  const backend = createBackend({ config: loadCountryConfig(), linkSecret: "geo-secret", publicBaseUrl: "http://127.0.0.1" });
  const port = await listen(backend.server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const token = await createTestLink(base);
    const resolved = await fetch(`${base}/v1/aml/links/${token}/geolocate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wifiAccessPoints: WIFI_APS }),
    });
    assert.equal(resolved.status, 200);
    const payload = (await resolved.json()) as { provider: string; method: string; latitude: number };
    assert.equal(payload.provider, "google-geolocation");
    assert.equal(payload.method, "W");
    assert.equal(payload.latitude, 37.4241173);
    assert.equal(JSON.stringify(payload).includes(TEST_KEY), false);

    const unauth = await fetch(`${base}/v1/aml/geolocate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "not-a-real-token", wifiAccessPoints: WIFI_APS }),
    });
    assert.equal(unauth.status, 404);
  } finally {
    backend.server.close();
    google.close();
    restoreEnv(previous);
  }
});

test("resolveLocationSubmission prefers Google over GNSS", async () => {
  const previous = snapshotEnv();
  const google = await startMockGoogle((_req, _body, res) => {
    json(res, 200, { location: { lat: 1.23, lng: 4.56 }, accuracy: 30 });
  });
  process.env.GOOGLE_GEOLOCATION_API_KEY = TEST_KEY;
  process.env.GOOGLE_GEOLOCATION_API_URL = `http://127.0.0.1:${google.port}/geolocate`;
  try {
    const resolved = await resolveLocationSubmission({
      latitude: 9,
      longitude: 8,
      accuracyMeters: 7,
      method: "G",
      wifiAccessPoints: WIFI_APS,
    });
    assert.ok(resolved.submission);
    assert.equal(resolved.provider, "google-geolocation");
    assert.equal(resolved.submission?.latitude, 1.23);
    assert.equal(resolved.submission?.method, "W");
  } finally {
    google.close();
    restoreEnv(previous);
  }
});
