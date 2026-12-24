import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createNetServer, Socket } from "node:net";
import test from "node:test";
import {
  loadCountryConfig,
  normalizeTestSmsDestination,
  selectProfile,
  selectProfileById,
  TEST_EMERGENCY_EMAIL,
  TEST_SMS_E164,
  TEST_SMS_LOCAL,
} from "../src/config.js";
import { buildEmergencyEmail } from "../src/email.js";
import { createBackend } from "../src/server.js";

async function listen(server: { listen: (port: number, host: string, cb: () => void) => void; address: () => unknown }): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return (address as { port: number }).port;
}

function startSmtpCapture(): Promise<{ port: number; messages: string[]; close: () => void }> {
  const messages: string[] = [];
  const server = createNetServer((socket: Socket) => {
    let buffer = "";
    let dataMode = false;
    let data = "";
    socket.write("220 test smtp\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (dataMode) {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        data += buffer.slice(0, end);
        buffer = "";
        dataMode = false;
        messages.push(data);
        socket.write("250 captured\r\n");
        return;
      }
      let index = buffer.indexOf("\r\n");
      while (index >= 0 && !dataMode) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) socket.write("250 mock\r\n");
        else if (upper === "DATA") {
          dataMode = true;
          data = "";
          socket.write("354 end\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 ok\r\n");
        index = buffer.indexOf("\r\n");
      }
    });
  });
  return listen(server).then((port) => ({
    port,
    messages,
    close: () => server.close(),
  }));
}

test("test profile is explicit and keeps national 112 destinations", () => {
  const config = loadCountryConfig();
  assert.equal(selectProfile(config, "262", "262", "112")?.profile.id, "de");
  assert.equal(selectProfile(config, "655", "655", "112")?.profile.id, "za");
  assert.equal(selectProfile(config, "999", "999", "112")?.profile.id, "eu-112");
  const testProfile = selectProfileById(config, "test");
  assert.equal(testProfile?.profile.endpoints.emergencyEmail, TEST_EMERGENCY_EMAIL);
  assert.equal(testProfile?.profile.endpoints.smsDestination, TEST_SMS_E164);
  assert.equal(testProfile?.profile.endpoints.smsLocalFormat, TEST_SMS_LOCAL);
  assert.equal(normalizeTestSmsDestination("0834337276"), TEST_SMS_E164);
  assert.equal(normalizeTestSmsDestination("+27834337276"), TEST_SMS_E164);
});

test("emergency email contains location, map links, ETSI payloads, and PIDF-LO", () => {
  const raw = buildEmergencyEmail({
    to: TEST_EMERGENCY_EMAIL,
    from: "aml-test@number.local",
    latitude: 52.520008,
    longitude: 13.404954,
    accuracyMeters: 12,
    timeUtcMillis: Date.UTC(2026, 11, 23, 4, 15, 30),
    sms: 'A"ML=1;lt=+52.52001;lg=+013.40495;rd=12;top=20261223041530;lc=68;pm=G;si=999010000000000;ei=000000000000000;mcc=999;mnc=01;ml=140',
    httpsJson: JSON.stringify({ location_latitude: 52.520008 }),
    pidfXml: '<presence xmlns="urn:ietf:params:xml:ns:pidf"><gml:pos>52.520008 13.404954</gml:pos></presence>',
  });
  assert.match(raw, /kebba@number\.web\.za/);
  assert.match(raw, /Latitude: 52\.520008/);
  assert.match(raw, /Accuracy metres: 12/);
  assert.match(raw, /UTC timestamp: 2026-12-23T04:15:30/);
  assert.match(raw, /https:\/\/maps\.google\.com\/\?q=52\.520008,13\.404954/);
  assert.match(raw, /openstreetmap\.org/);
  assert.match(raw, /A"ML=1/);
  assert.match(raw, /location_latitude/);
  assert.match(raw, /application\/pidf\+xml/);
});

test("test profile delivers SMS to the mock sink and email to local SMTP, without a provider", async () => {
  const smsBodies: string[] = [];
  let providerHits = 0;
  const psap = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if ((req.url ?? "").includes("sms")) smsBodies.push(body);
      res.writeHead(200);
      res.end("ok");
    });
  });
  const provider = createServer((_req, res) => {
    providerHits += 1;
    res.writeHead(500);
    res.end("provider must not be called");
  });
  const psapPort = await listen(psap);
  const providerPort = await listen(provider);
  const smtp = await startSmtpCapture();

  const previous = {
    sink: process.env.AML_SMS_SINK_URL,
    provider: process.env.AML_SMS_PROVIDER_URL,
    key: process.env.AML_SMS_API_KEY,
    smsTo: process.env.AML_EMERGENCY_SMS_TO,
    emailTo: process.env.AML_EMERGENCY_EMAIL_TO,
    smtpHost: process.env.AML_SMTP_HOST,
    smtpPort: process.env.AML_SMTP_PORT,
    smtpUser: process.env.AML_SMTP_USER,
    smtpPass: process.env.AML_SMTP_PASS,
    from: process.env.AML_EMAIL_FROM,
    pidf: process.env.AML_PIDF_SINK_URL,
  };

  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${psapPort}/sms`;
  process.env.AML_SMS_PROVIDER_URL = `http://127.0.0.1:${providerPort}/sms`;
  process.env.AML_SMS_API_KEY = "must-not-be-used";
  process.env.AML_EMERGENCY_SMS_TO = "0834337276";
  process.env.AML_EMERGENCY_EMAIL_TO = TEST_EMERGENCY_EMAIL;
  process.env.AML_SMTP_HOST = "127.0.0.1";
  process.env.AML_SMTP_PORT = String(smtp.port);
  process.env.AML_EMAIL_FROM = "aml-test@number.local";
  delete process.env.AML_SMTP_USER;
  delete process.env.AML_SMTP_PASS;
  process.env.AML_PIDF_SINK_URL = `http://127.0.0.1:${psapPort}/pidf`;

  const config = loadCountryConfig();
  const testProfile = config.profiles.find((profile) => profile.id === "test");
  assert.ok(testProfile);
  testProfile.endpoints.httpsUrl = `http://127.0.0.1:${psapPort}/https`;

  const backend = createBackend({
    config,
    linkSecret: "test-secret",
    publicBaseUrl: "http://127.0.0.1",
  });
  const port = await listen(backend.server);

  try {
    const created = await fetch(`http://127.0.0.1:${port}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        emergencyNumber: "112",
        mcc: "999",
        mnc: "01",
        profileId: "test",
        msisdn: "+27820000000",
      }),
    });
    assert.equal(created.status, 201);
    const link = (await created.json()) as { token: string; profileId: string };
    assert.equal(link.profileId, "test");

    const located = await fetch(`http://127.0.0.1:${port}/v1/aml/links/${link.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        latitude: -33.92487,
        longitude: 18.424055,
        accuracyMeters: 9,
        method: "G",
      }),
    });
    assert.equal(located.status, 200);
    const body = (await located.json()) as {
      delivery: { smsTo: string; emailTo: string; emailSent: boolean };
      sip: { body: string };
    };
    assert.equal(body.delivery.smsTo, TEST_SMS_E164);
    assert.equal(body.delivery.emailTo, TEST_EMERGENCY_EMAIL);
    assert.equal(body.delivery.emailSent, true);
    assert.match(body.sip.body, /pidf/);
    assert.equal(providerHits, 0);
    assert.equal(smsBodies.length > 0, true);
    const sms = JSON.parse(smsBodies[0]) as { to: string; localFormat: string; sms: string };
    assert.equal(sms.to, TEST_SMS_E164);
    assert.equal(sms.localFormat, TEST_SMS_LOCAL);
    assert.match(sms.sms, /^A"ML=1;/);
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0], /kebba@number\.web\.za/);
    assert.match(smtp.messages[0], /Latitude: -33\.92487/);
    assert.match(smtp.messages[0], /A"ML=1/);
    assert.match(smtp.messages[0], /application\/pidf\+xml/);
  } finally {
    backend.server.close();
    psap.close();
    provider.close();
    smtp.close();
    restoreEnv("AML_SMS_SINK_URL", previous.sink);
    restoreEnv("AML_SMS_PROVIDER_URL", previous.provider);
    restoreEnv("AML_SMS_API_KEY", previous.key);
    restoreEnv("AML_EMERGENCY_SMS_TO", previous.smsTo);
    restoreEnv("AML_EMERGENCY_EMAIL_TO", previous.emailTo);
    restoreEnv("AML_SMTP_HOST", previous.smtpHost);
    restoreEnv("AML_SMTP_PORT", previous.smtpPort);
    restoreEnv("AML_SMTP_USER", previous.smtpUser);
    restoreEnv("AML_SMTP_PASS", previous.smtpPass);
    restoreEnv("AML_EMAIL_FROM", previous.from);
    restoreEnv("AML_PIDF_SINK_URL", previous.pidf);
  }
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
