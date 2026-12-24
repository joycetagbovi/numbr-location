import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadCountryConfig } from "../src/config.js";
import { createBackend } from "../src/server.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

test("link creation, capture page, location dispatch, and expiry", async () => {
  const received: Array<{ path: string; body: string; type: string }> = [];
  const psap = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        body: Buffer.concat(chunks).toString("utf8"),
        type: String(req.headers["content-type"] ?? ""),
      });
      res.writeHead(200);
      res.end("ok");
    });
  });
  const psapPort = await listen(psap);
  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${psapPort}/sms`;
  process.env.AML_PIDF_SINK_URL = `http://127.0.0.1:${psapPort}/pidf`;

  const config = loadCountryConfig();
  const testProfile = config.profiles.find((profile) => profile.id === "test-local");
  assert.ok(testProfile);
  testProfile.endpoints.httpsUrl = `http://127.0.0.1:${psapPort}/https`;

  const backend = createBackend({
    config,
    linkSecret: "test-secret",
    linkTtlSeconds: 900,
    publicBaseUrl: "http://127.0.0.1",
  });
  const port = await listen(backend.server);
  const base = `http://127.0.0.1:${port}`;

  try {
    const created = await fetch(`${base}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        emergencyNumber: "112",
        mcc: "001",
        mnc: "01",
        msisdn: "+15555550100",
        sipCallId: "call-1@number",
        ttlSeconds: 900,
      }),
    });
    assert.equal(created.status, 201);
    const link = (await created.json()) as { token: string; url: string };
    assert.match(link.token, /^[A-Za-z0-9_-]+\.\d+\.[A-Za-z0-9_-]+$/);

    const page = await fetch(`${base}/aml/${link.token}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /#121212/);
    assert.match(html, /Approximate region: not available for this connection/);
    assert.doesNotMatch(html, /<button|<script/);

    const located = await fetch(`${base}/v1/aml/links/${link.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        latitude: 52.520008,
        longitude: 13.404954,
        accuracyMeters: 12,
        method: "G",
      }),
    });
    assert.equal(located.status, 200);
    const locatedBody = (await located.json()) as { message: string; sip: { headers: Record<string, string>; body: string } };
    assert.equal(locatedBody.message, "Location received");
    assert.equal(locatedBody.sip.headers["Geolocation-Routing"], "yes");
    assert.match(locatedBody.sip.body, /pidf/);

    assert.equal(received.some((item) => item.path === "/https" && item.body.includes("location_latitude")), true);
    assert.equal(received.some((item) => item.path === "/sms" && item.body.includes('A\\"ML=1')), true);
    assert.equal(received.some((item) => item.path === "/pidf" && item.body.includes("gs:Circle")), true);

    backend.store.forceExpire(link.token);
    const expiredPage = await fetch(`${base}/aml/${link.token}`);
    assert.equal(expiredPage.status, 410);
    const expiredPost = await fetch(`${base}/v1/aml/links/${link.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: 1, longitude: 2, accuracyMeters: 3 }),
    });
    assert.equal(expiredPost.status, 410);
  } finally {
    backend.server.close();
    psap.close();
    delete process.env.AML_SMS_SINK_URL;
    delete process.env.AML_PIDF_SINK_URL;
  }
});
