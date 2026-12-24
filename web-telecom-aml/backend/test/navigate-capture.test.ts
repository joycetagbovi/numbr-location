import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadCountryConfig, splitEmailRecipients } from "../src/config.js";
import { createBackend, lookupPreviewRegion } from "../src/server.js";
import { renderCapturePage } from "../src/capture-page.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

test("comma-separated AML_EMERGENCY_EMAIL_TO splits cleanly", () => {
  assert.deepEqual(splitEmailRecipients(" kebba@number.web.za , ceo@enumbr.com ,,"), [
    "kebba@number.web.za",
    "ceo@enumbr.com",
  ]);
  assert.deepEqual(splitEmailRecipients("kebba@number.web.za"), ["kebba@number.web.za"]);
  assert.deepEqual(splitEmailRecipients(""), []);
});

test("capture page displays only the approximate region with three decimal places", () => {
  const html = renderCapturePage({
    city: "Accra", region: "Greater Accra Region", country: "Ghana",
    latitude: 5.5541, longitude: -0.19,
  });
  assert.ok(html.includes("<main>Approximate region: Accra, Greater Accra Region, Ghana (about 5.554, -0.190).</main>"));
  assert.doesNotMatch(html, /<script|<button|<form|geolocation|consent/i);
});

test("region names are escaped before display", () => {
  const html = renderCapturePage({
    city: "<script>", region: null, country: null, latitude: 0, longitude: 0,
  });
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("default approximate storage is consented, uses edge viewer headers, and never dispatches on page load", async () => {
  const smsHits: string[] = [];
  const sink = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      smsHits.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200);
      res.end("ok");
    });
  });
  const sinkPort = await listen(sink);
  const prevSink = process.env.AML_SMS_SINK_URL;
  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${sinkPort}/sms`;
  const saves: unknown[] = [];
  let fail = false;
  const backend = createBackend({
    saveLocation: async (id, region) => {
      if (fail) throw new Error("private details");
      saves.push({ id, region });
    },
    config: loadCountryConfig(), linkSecret: "navigate-test", linkTtlSeconds: 900 });
  const port = await listen(backend.server);
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(base + "/preview")).status, 404);
    const created = await fetch(`${base}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emergencyNumber: "112", mcc: "655", mnc: "10" }),
    });
    assert.equal(created.status, 201);
    const { token, id } = (await created.json()) as { token: string; id: string };

    const viewer = {
      "cloudfront-viewer-latitude": "-29.858",
      "cloudfront-viewer-longitude": "31.021",
      "cloudfront-viewer-city": "Durban",
      "cloudfront-viewer-country-name": "South Africa",
    };
    const page = await fetch(`${base}/aml/${token}`, { headers: viewer });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Approximate region: Durban, South Africa/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(smsHits.length, 0, "page load must not dispatch");

    const partial = {
      "cloudfront-viewer-country-region-name": "Greater%20Accra%20Region",
      "cloudfront-viewer-country-name": "Ghana",
      "cloudfront-viewer-latitude": "5.554",
    };
    const partialPage = await fetch(`${base}/aml/${token}`, { headers: partial });
    assert.ok((await partialPage.text()).includes("<main>Approximate region: Greater Accra Region, Ghana.</main>"));
    const noRegion = await fetch(`${base}/v1/aml/links/${token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json", ...partial },
      body: JSON.stringify({ saveApproximate: true }),
    });
    assert.equal(noRegion.status, 422);
    assert.equal(smsHits.length, 0);

    const submit = (body: object) => fetch(`${base}/v1/aml/links/${token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json", ...viewer },
      body: JSON.stringify(body),
    });
    assert.equal((await submit({ shareApproximate: true })).status, 400);
    assert.equal((await submit({ saveApproximate: false })).status, 400);
    assert.equal(saves.length, 0);
    fail = true;
    const unavailable = await submit({ saveApproximate: true });
    assert.equal(unavailable.status, 503);
    assert.doesNotMatch(await unavailable.text(), /private details/);
    fail = false;
    const saved = await submit({ saveApproximate: true });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { ok: true, saved: true, approximate: true });
    assert.deepEqual(saves, [{ id, region: {
      latitude: -29.858, longitude: 31.021, city: "Durban", region: null, country: "South Africa",
    } }]);
    const deviceLocation = { latitude: 1.23456, longitude: 7.89123, accuracyMeters: 4 };
    assert.equal((await submit({ deviceLocation })).status, 400);
    assert.equal((await submit({ saveDevice: false, deviceLocation })).status, 400);
    assert.equal((await submit({ saveDevice: true, saveApproximate: true, deviceLocation })).status, 400);
    assert.equal((await submit({ saveDevice: true, deviceLocation: { ...deviceLocation, latitude: 91 } })).status, 422);
    assert.equal(saves.length, 1);
    assert.equal((await submit({ saveDevice: true, deviceLocation })).status, 200);
    assert.deepEqual(saves[1], { id, region: deviceLocation });
    assert.equal(smsHits.length, 0);
  } finally {
    backend.server.close();
    sink.close();
    if (prevSink === undefined) delete process.env.AML_SMS_SINK_URL; else process.env.AML_SMS_SINK_URL = prevSink;
  }
});

test("local preview stores each visit separately without GPS", async () => {
  const saves: { id: string; source?: string; mode?: string }[] = [];
  let lookups = 0;
  const { server } = createBackend({
    localPreview: true, saveLocation: async (id, region, mode, source) => { saves.push({ id, mode, source }); },
    previewLookup: () => lookupPreviewRegion(async url => {
      lookups++;
      assert.equal(new URL(String(url)).hostname, "ipwho.is");
      return Response.json({ success: true, city: "Kumasi", latitude: 6.68851, longitude: -1.6244 });
    }),
  });
  const port = await listen(server);
  try {
    const url = `http://127.0.0.1:${port}/preview`;
    const response = await fetch(url, { headers: {
      "cloudfront-viewer-city": "Cape%20Town",
      "cloudfront-viewer-country-name": "South Africa",
      "cloudfront-viewer-latitude": "-33.92487",
      "cloudfront-viewer-longitude": "18.42405",
    } });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal(html, renderCapturePage({
      city: "Cape Town", region: null, country: "South Africa", latitude: -33.92487, longitude: 18.42405,
    }, { storage: "preview" }));
    assert.doesNotMatch(html, /<button|<script|geolocation|grouped totals/i);
    const partial = await fetch(url, { headers: { "cloudfront-viewer-country": "GH" } });
    assert.match(await partial.text(), /Approximate region: GH\./);
    assert.equal(lookups, 0);
    const local = await fetch(url);
    assert.match(await local.text(), /Approximate region: Kumasi .*6.689, -1.624/);
    assert.equal(lookups, 1);
    assert.deepEqual(saves.map(s => s.source), ["CloudFront", "CloudFront", "ipwho.is"]);
    assert.ok(saves.every(s => s.id.startsWith("preview_") && s.mode === "automatic"));
    assert.equal(new Set(saves.map(s => s.id)).size, 3);
  } finally {
    server.close();
  }
});

test("automatic emergency regions respect privacy signals and survive database failures", async () => {
  const saves: unknown[] = [];
  const { server } = createBackend({
    autoSaveApproximate: true, localPreview: true,
    saveLocation: async (id, region, mode) => {
      if (saves.length) throw new Error("private details");
      saves.push({ id, region, mode });
    },
  });
  const base = "http://127.0.0.1:" + await listen(server);
  try {
    const create = async (emergencyNumber: string) => (await fetch(base + "/v1/aml/links", {
      method: "POST", body: JSON.stringify({ emergencyNumber, mcc: "999", mnc: "01", profileId: "test" }),
    })).json() as Promise<{ id: string; url: string }>;
    const { id, url } = await create("112");
    const headers = { "cloudfront-viewer-country-region-name": "Greater%20Accra", "cloudfront-viewer-latitude": "5" };
    const visit = async (path: string, extra = {}) => (await fetch(new URL(path, base), {
      headers: { ...headers, ...extra },
    })).text();

    await visit("/aml/invalid");
    await visit((await create("12345")).url);
    await visit(url, { "sec-gpc": "1" });
    await visit(url, { dnt: "1" });
    await visit(url, { "sec-purpose": "prefetch" });
    await visit(url, { "cloudfront-viewer-country-region-name": "" });
    assert.equal(saves.length, 0);
    assert.match(await visit(url), /automatically store/);
    assert.deepEqual(saves, [{ id, region: { city: null, region: "Greater Accra", country: null }, mode: "automatic" }]);
    const failed = await visit(url);
    assert.match(failed, /Approximate region: Greater Accra/);
    assert.match(failed, /could not confirm/);
    assert.doesNotMatch(failed, /private details/);
  } finally {
    server.close();
  }
});


test("local IP lookup handles failures and partial locations", async () => {
  assert.equal(await lookupPreviewRegion(async () => { throw new Error("offline"); }), null);
  assert.equal(await lookupPreviewRegion(async () => Response.json({ success: false })), null);
  assert.deepEqual(await lookupPreviewRegion(async () => Response.json({
    success: true, country: "Ghana", latitude: 91, longitude: 0,
  })), { city: null, region: null, country: "Ghana" });
});
