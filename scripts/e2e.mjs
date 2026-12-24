#!/usr/bin/env node
/**
 * End-to-end: create AML link -> open capture page -> submit location ->
 * mock PSAP validates ETSI SMS, HTTPS JSON, and PIDF-LO -> token expiry.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const psapPort = 43125;
const backendPort = Number(process.env.AML_E2E_BACKEND_PORT ?? 43127);
const smtpPort = 2525;

function run(command, args, env = {}) {
  return spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function listen(server) {
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

async function waitFor(url, attempts = 40) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // still starting
    }
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const failingHttps = createServer((_req, res) => {
    res.writeHead(503);
    res.end("unavailable");
  });
  const failingPort = await listen(failingHttps);
  const config = JSON.parse(readFileSync(resolve(root, "config/aml-countries.json"), "utf8"));
  const germany = config.profiles.find((profile) => profile.id === "de");
  germany.endpoints.kind = "production";
  germany.endpoints.httpsUrl = `http://127.0.0.1:${failingPort}/aml`;
  germany.protocol.httpsTimeoutMs = 1000;
  germany.protocol.httpsMaxRetries = 0;
  const configDir = mkdtempSync(join(tmpdir(), "aml-e2e-"));
  const configPath = join(configDir, "aml-countries.json");
  writeFileSync(configPath, JSON.stringify(config));

  const psap = run("node", ["test-kit/dist/src/cli.js", "serve"], {
    AML_PSAP_PORT: String(psapPort),
    AML_SMTP_CAPTURE_PORT: String(smtpPort),
  });
  const backend = run("node", ["web-telecom-aml/backend/dist/src/server.js"], {
    AML_BACKEND_PORT: String(backendPort),
    AML_LINK_SECRET: "e2e-secret",
    AML_LINK_TTL_SECONDS: "900",
    AML_PUBLIC_BASE_URL: `http://127.0.0.1:${backendPort}`,
    AML_SMS_SINK_URL: `http://127.0.0.1:${psapPort}/v1/aml/sms`,
    AML_PIDF_SINK_URL: `http://127.0.0.1:${psapPort}/v1/aml/pidf`,
    AML_COUNTRIES_PATH: configPath,
    AML_SMTP_HOST: "127.0.0.1",
    AML_SMTP_PORT: String(smtpPort),
    AML_EMAIL_FROM: "aml-e2e@number.local",
    AML_EMERGENCY_EMAIL_TO: "",
    AML_EMERGENCY_SMS_TO: "",
    AML_ZA_SMS_TO: "",
    AML_ZA_EMAIL_TO: "",
    AML_FALLBACK_SMS_TO: "+27834337276",
    AML_FALLBACK_EMAIL_TO: "kebba@number.web.za",
    AML_SMS_PROVIDER_URL: "",
    AML_SMS_API_KEY: "",
    AML_SMTP_USER: "",
    AML_SMTP_PASS: "",
  });

  const logs = [];
  for (const child of [psap, backend]) {
    child.stdout.on("data", (chunk) => logs.push(String(chunk)));
    child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  }

  try {
    await waitFor(`http://127.0.0.1:${psapPort}/health`);
    await waitFor(`http://127.0.0.1:${backendPort}/health`);

    const created = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        emergencyNumber: "112",
        mcc: "999",
        mnc: "01",
        profileId: "test",
        msisdn: "+27820000000",
        sipCallId: "e2e-call@number",
      }),
    });
    if (created.status !== 201) throw new Error(`link creation failed: ${created.status} ${await created.text()}`);
    const link = await created.json();

    const page = await fetch(link.url);
    const html = await page.text();
    if (page.status !== 200) throw new Error(`capture page status ${page.status}`);
    if (!html.includes("Approximate region:") || /<button|<script/i.test(html) || !html.includes("#121212")) {
      throw new Error("Expected a display-only region page with Number styling");
    }

    const located = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links/${link.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        latitude: 52.520008,
        longitude: 13.404954,
        accuracyMeters: 14,
        method: "G",
        timeUtcMillis: Date.now(),
      }),
    });
    if (located.status !== 200) throw new Error(`location submit failed: ${located.status} ${await located.text()}`);
    const locatedBody = await located.json();
    if (locatedBody.message !== "Location received") {
      throw new Error("missing caller confirmation");
    }
    if (locatedBody.sip?.headers?.["Geolocation-Routing"] !== "yes") {
      throw new Error("missing SIP Geolocation-Routing header");
    }
    if (locatedBody.delivery?.smsTo !== "+27834337276") {
      throw new Error(`SMS destination was ${locatedBody.delivery?.smsTo ?? "missing"}`);
    }
    if (locatedBody.delivery?.emailTo !== "kebba@number.web.za" || locatedBody.delivery?.emailSent !== true) {
      throw new Error("test email was not delivered to the local SMTP capture server");
    }

    const pidfCheck = await fetch(`http://127.0.0.1:${psapPort}/v1/aml/pidf`, {
      method: "POST",
      headers: { "content-type": "application/pidf+xml" },
      body: locatedBody.sip.body,
    });
    if (!pidfCheck.ok) throw new Error(`PIDF validation failed: ${await pidfCheck.text()}`);

    const reportResponse = await fetch(`http://127.0.0.1:${psapPort}/v1/report`);
    const report = await reportResponse.json();
    const kinds = new Set(report.messages.map((message) => message.kind));
    for (const kind of ["https", "sms", "pidf", "email"]) {
      if (!kinds.has(kind)) throw new Error(`mock PSAP did not receive ${kind}`);
    }
    const smsReport = report.messages.find((message) => message.kind === "sms");
    if (!smsReport?.result?.checks?.some((check) => check.name === "sms-destination" && check.ok)) {
      throw new Error("SMS was not addressed to +27834337276 / 0834337276");
    }
    if (!report.ok) {
      throw new Error(`mock PSAP compliance failed:\n${report.messages.map((message) => message.report).join("\n")}`);
    }

    const shortLived = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        emergencyNumber: "112",
        mcc: "001",
        mnc: "01",
        ttlSeconds: 1,
      }),
    });
    const shortLink = await shortLived.json();
    await delay(1200);
    const expiredPage = await fetch(shortLink.url);
    if (expiredPage.status !== 410) throw new Error(`expected expired link to return 410, got ${expiredPage.status}`);
    const expiredPost = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links/${shortLink.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: 1, longitude: 2, accuracyMeters: 3 }),
    });
    if (expiredPost.status !== 410) throw new Error(`expired link accepted location: ${expiredPost.status}`);

    const closed = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links/${link.token}`, { method: "DELETE" });
    if (!closed.ok) throw new Error("failed to close link");

    const zaCreated = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emergencyNumber: "10177", mcc: "655", mnc: "01", msisdn: "+27820000000" }),
    });
    if (zaCreated.status !== 201) throw new Error(`ZA link creation failed: ${zaCreated.status}`);
    const zaLink = await zaCreated.json();
    if (zaLink.profileId !== "za") throw new Error(`expected ZA profile, got ${zaLink.profileId}`);
    const zaStarted = Date.now();
    const zaLocated = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links/${zaLink.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: -33.92487, longitude: 18.424055, accuracyMeters: 11, method: "G" }),
    });
    if (Date.now() - zaStarted > 2000) throw new Error("South Africa fallback waited on the national 112 endpoint");
    const zaBody = await zaLocated.json();
    if (zaLocated.status !== 200) throw new Error(`ZA location failed: ${zaLocated.status}`);
    if (zaBody.delivery?.fallbackTriggered !== true) throw new Error("ZA did not trigger SMS and email fallback");
    if (zaBody.delivery?.primary?.https?.attempted !== false) throw new Error("ZA contacted the national HTTPS endpoint");
    if (zaBody.delivery?.smsTo !== "+27834337276" || zaBody.delivery?.emailSent !== true) {
      throw new Error("ZA fallback did not deliver SMS and email to the local sinks");
    }
    if (zaBody.sip?.headers?.["Geolocation-Routing"] !== "yes") throw new Error("ZA fallback missing PIDF-LO");

    const deCreated = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emergencyNumber: "112", mcc: "262", mnc: "01" }),
    });
    const deLink = await deCreated.json();
    const deLocated = await fetch(`http://127.0.0.1:${backendPort}/v1/aml/links/${deLink.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: 52.520008, longitude: 13.404954, accuracyMeters: 10, method: "G" }),
    });
    const deBody = await deLocated.json();
    if (deBody.delivery?.fallbackTriggered !== true) throw new Error("Germany HTTPS failure did not trigger fallback");
    if (deBody.delivery?.primary?.https?.ok !== false) throw new Error("Germany primary HTTPS was not recorded as failed");
    if (deBody.delivery?.fallback?.sms?.to !== "+27834337276" || deBody.delivery?.fallback?.email?.ok !== true) {
      throw new Error("Germany fallback did not deliver SMS and email to the local sinks");
    }

    process.stdout.write("E2E PASS: link -> capture page -> location -> ETSI SMS/HTTPS + PIDF-LO + email -> ZA fallback -> DE HTTPS fallback -> expiry\n");
    process.stdout.write(report.messages.map((message) => message.report).join("\n") + "\n");
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
    process.stderr.write(logs.join(""));
    process.exitCode = 1;
  } finally {
    psap.kill("SIGTERM");
    backend.kill("SIGTERM");
    failingHttps.close();
  }
}

await main();
