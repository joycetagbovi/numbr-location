import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createNetServer, Socket } from "node:net";
import test from "node:test";
import {
  fallbackEmailDestination,
  fallbackSmsDestination,
  loadCountryConfig,
  selectProfile,
} from "../src/config.js";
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
    socket.write("220 test smtp\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (dataMode) {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        messages.push(buffer.slice(0, end));
        buffer = "";
        dataMode = false;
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
          socket.write("354 end\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 ok\r\n");
        index = buffer.indexOf("\r\n");
      }
    });
  });
  return listen(server).then((port) => ({ port, messages, close: () => server.close() }));
}

test("South Africa defaults to the temporary SMS and email endpoints and honors overrides", () => {
  const previous = snapshotEnv();
  delete process.env.AML_ZA_SMS_TO;
  delete process.env.AML_ZA_EMAIL_TO;
  delete process.env.AML_EMERGENCY_SMS_TO;
  delete process.env.AML_EMERGENCY_EMAIL_TO;
  try {
    const za = selectProfile(loadCountryConfig(), "655", "655", "112");
    assert.ok(za);
    assert.equal(za.profile.endpoints.fallbackSmsRecipient, "+27834337276");
    assert.equal(za.profile.endpoints.fallbackEmailRecipient, "kebba@number.web.za");
    assert.equal(fallbackSmsDestination(za), "+27834337276");
    assert.equal(fallbackEmailDestination(za), "kebba@number.web.za");
    process.env.AML_ZA_SMS_TO = "0834337276";
    process.env.AML_ZA_EMAIL_TO = "override@example.invalid";
    assert.equal(fallbackSmsDestination(za), "+27834337276");
    assert.equal(fallbackEmailDestination(za), "override@example.invalid");
  } finally {
    restoreEnv(previous);
  }
});

test("South Africa MCC 655 falls back to SMS and email without contacting 112", async () => {
  let httpsHits = 0;
  const hang = createServer((_req, res) => {
    httpsHits += 1;
    setTimeout(() => {
      res.writeHead(200);
      res.end("late");
    }, 8000);
  });
  const smsBodies: string[] = [];
  const sink = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      if ((req.url ?? "").includes("sms")) smsBodies.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200);
      res.end("ok");
    });
  });
  const hangPort = await listen(hang);
  const sinkPort = await listen(sink);
  const smtp = await startSmtpCapture();
  const previous = snapshotEnv();

  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${sinkPort}/sms`;
  process.env.AML_PIDF_SINK_URL = `http://127.0.0.1:${sinkPort}/pidf`;
  delete process.env.AML_ZA_SMS_TO;
  delete process.env.AML_ZA_EMAIL_TO;
  delete process.env.AML_EMERGENCY_SMS_TO;
  delete process.env.AML_EMERGENCY_EMAIL_TO;
  process.env.AML_SMTP_HOST = "127.0.0.1";
  process.env.AML_SMTP_PORT = String(smtp.port);
  process.env.AML_EMAIL_FROM = "aml-test@number.local";
  delete process.env.AML_SMS_PROVIDER_URL;
  delete process.env.AML_SMS_API_KEY;

  const config = loadCountryConfig();
  const za = config.profiles.find((profile) => profile.id === "za");
  assert.ok(za);
  za.endpoints.httpsUrl = `http://127.0.0.1:${hangPort}/aml`;
  za.endpoints.kind = "production";
  assert.equal(selectProfile(config, "655", "655", "10177")?.profile.id, "za");

  const backend = createBackend({ config, linkSecret: "fallback-secret", publicBaseUrl: "http://127.0.0.1" });
  const port = await listen(backend.server);
  try {
    const created = await fetch(`http://127.0.0.1:${port}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emergencyNumber: "10177", mcc: "655", mnc: "01", msisdn: "+27820000000" }),
    });
    assert.equal(created.status, 201);
    const link = (await created.json()) as { token: string; profileId: string };
    assert.equal(link.profileId, "za");

    const started = Date.now();
    const located = await fetch(`http://127.0.0.1:${port}/v1/aml/links/${link.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: -33.92487, longitude: 18.424055, accuracyMeters: 11, method: "G" }),
    });
    const elapsed = Date.now() - started;
    assert.equal(located.status, 200);
    assert.ok(elapsed < 2000, `South Africa fallback waited ${elapsed}ms`);
    assert.equal(httpsHits, 0);
    const body = (await located.json()) as {
      delivery: {
        fallbackTriggered: boolean;
        smsTo: string;
        emailTo: string;
        emailSent: boolean;
        primary: { https: { attempted: boolean } };
        fallback: { sms: { attempted: boolean; to: string }; email: { ok: boolean } };
      };
      sip: { headers: Record<string, string>; body: string };
    };
    assert.equal(body.delivery.fallbackTriggered, true);
    assert.equal(body.delivery.primary.https.attempted, false);
    assert.equal(body.delivery.smsTo, "+27834337276");
    assert.equal(body.delivery.emailTo, "kebba@number.web.za");
    assert.equal(body.delivery.emailSent, true);
    assert.equal(body.delivery.fallback.sms.attempted, true);
    assert.equal(body.sip.headers["Geolocation-Routing"], "yes");
    assert.match(body.sip.body, /pidf/);
    assert.equal(smsBodies.length, 1);
    const sms = JSON.parse(smsBodies[0]) as { to: string; sms: string };
    assert.equal(sms.to, "+27834337276");
    assert.match(sms.sms, /^A"ML=1;/);
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0], /kebba@number\.web\.za/);
  } finally {
    backend.server.close();
    hang.close();
    sink.close();
    smtp.close();
    restoreEnv(previous);
  }
});

test("Germany falls back to SMS and email when primary HTTPS returns non-2xx", async () => {
  let httpsHits = 0;
  const failing = createServer((_req, res) => {
    httpsHits += 1;
    res.writeHead(503);
    res.end("unavailable");
  });
  const smsBodies: string[] = [];
  const sink = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      if ((req.url ?? "").includes("sms")) smsBodies.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200);
      res.end("ok");
    });
  });
  const httpsPort = await listen(failing);
  const sinkPort = await listen(sink);
  const smtp = await startSmtpCapture();
  const previous = snapshotEnv();

  process.env.AML_SMS_SINK_URL = `http://127.0.0.1:${sinkPort}/sms`;
  process.env.AML_FALLBACK_SMS_TO = "+27834337276";
  process.env.AML_FALLBACK_EMAIL_TO = "kebba@number.web.za";
  process.env.AML_SMTP_HOST = "127.0.0.1";
  process.env.AML_SMTP_PORT = String(smtp.port);
  process.env.AML_EMAIL_FROM = "aml-test@number.local";
  delete process.env.AML_SMS_PROVIDER_URL;

  const config = loadCountryConfig();
  const germany = config.profiles.find((profile) => profile.id === "de");
  assert.ok(germany);
  germany.endpoints.kind = "production";
  germany.endpoints.httpsUrl = `http://127.0.0.1:${httpsPort}/aml`;
  germany.protocol.httpsTimeoutMs = 1000;
  germany.protocol.httpsMaxRetries = 0;

  const backend = createBackend({ config, linkSecret: "fallback-secret", publicBaseUrl: "http://127.0.0.1" });
  const port = await listen(backend.server);
  try {
    const created = await fetch(`http://127.0.0.1:${port}/v1/aml/links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emergencyNumber: "112", mcc: "262", mnc: "01" }),
    });
    assert.equal(created.status, 201);
    const link = (await created.json()) as { token: string };
    const located = await fetch(`http://127.0.0.1:${port}/v1/aml/links/${link.token}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: 52.520008, longitude: 13.404954, accuracyMeters: 10, method: "G" }),
    });
    assert.equal(located.status, 200);
    const body = (await located.json()) as {
      delivery: {
        fallbackTriggered: boolean;
        fallbackReason: string;
        httpsStatus?: number;
        primary: { https: { attempted: boolean; status: number; ok: boolean } };
        fallback: { sms: { to: string }; email: { ok: boolean; to: string } };
      };
      sip: { body: string };
    };
    assert.equal(httpsHits, 1);
    assert.equal(body.delivery.fallbackTriggered, true);
    assert.match(body.delivery.fallbackReason, /503/);
    assert.equal(body.delivery.primary.https.attempted, true);
    assert.equal(body.delivery.primary.https.ok, false);
    assert.equal(body.delivery.fallback.sms.to, "+27834337276");
    assert.equal(body.delivery.fallback.email.to, "kebba@number.web.za");
    assert.equal(body.delivery.fallback.email.ok, true);
    assert.match(body.sip.body, /pidf/);
    assert.equal(smsBodies.some((item) => item.includes("+27834337276")), true);
    assert.equal(smtp.messages.length, 1);
  } finally {
    backend.server.close();
    failing.close();
    sink.close();
    smtp.close();
    restoreEnv(previous);
  }
});

function snapshotEnv(): Record<string, string | undefined> {
  const names = [
    "AML_SMS_SINK_URL",
    "AML_PIDF_SINK_URL",
    "AML_ZA_SMS_TO",
    "AML_ZA_EMAIL_TO",
    "AML_EMERGENCY_SMS_TO",
    "AML_EMERGENCY_EMAIL_TO",
    "AML_FALLBACK_SMS_TO",
    "AML_FALLBACK_EMAIL_TO",
    "AML_SMTP_HOST",
    "AML_SMTP_PORT",
    "AML_EMAIL_FROM",
    "AML_SMS_PROVIDER_URL",
    "AML_SMS_API_KEY",
  ];
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}

function restoreEnv(previous: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
