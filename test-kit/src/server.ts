import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { startSmtpCapture } from "./smtp.js";
import {
  CheckResult,
  formatReport,
  smsDestinationMatches,
  validateEmergencyEmail,
  validateHttps,
  validatePidf,
  validateSms,
  validateSmsDelivery,
} from "./validate.js";

export interface ReceivedMessage {
  kind: "sms" | "https" | "pidf" | "email";
  receivedAt: string;
  result: CheckResult;
  report: string;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown, contentType = "application/json"): void {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

export function createMockPsap(hooks: { beforeReport?: () => void; onClear?: () => void } = {}) {
  const messages: ReceivedMessage[] = [];

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";

    if (method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
      send(res, 200, { ok: true, service: "aml-mock-psap" });
      return;
    }
    if (method === "GET" && url.pathname === "/v1/report") {
      hooks.beforeReport?.();
      send(res, 200, {
        ok: messages.every((message) => message.result.ok),
        count: messages.length,
        messages,
      });
      return;
    }
    if (method === "DELETE" && url.pathname === "/v1/report") {
      messages.length = 0;
      hooks.onClear?.();
      send(res, 200, { ok: true });
      return;
    }

    const body = method === "POST" ? await readBody(req) : "";
    const contentType = String(req.headers["content-type"] ?? "");

    if (method === "POST" && (url.pathname === "/v1/aml/https" || url.pathname === "/https")) {
      const result = validateHttps(body, contentType);
      const report = formatReport("ETSI TS 103 625 HTTPS", result);
      messages.push({ kind: "https", receivedAt: new Date().toISOString(), result, report });
      process.stdout.write(`${report}\n`);
      send(res, result.ok ? 200 : 400, { ok: result.ok, report });
      return;
    }

    if (method === "POST" && (url.pathname === "/v1/aml/sms" || url.pathname === "/sms")) {
      let sms = body;
      let to: string | undefined;
      let localFormat: string | undefined;
      if (contentType.includes("json")) {
        const parsed = JSON.parse(body) as { sms?: string; to?: string; destination?: string; localFormat?: string };
        sms = parsed.sms ?? "";
        to = parsed.to ?? parsed.destination;
        localFormat = parsed.localFormat;
      }
      const addressedToTestEndpoint = smsDestinationMatches(to) || smsDestinationMatches(localFormat);
      const requireTestDestination = process.env.AML_REQUIRE_TEST_SMS_DEST === "true" || addressedToTestEndpoint;
      const result = requireTestDestination
        ? validateSmsDelivery({ sms, to, localFormat })
        : validateSms(sms);
      const report = formatReport("ETSI TS 103 625 SMS", result);
      messages.push({ kind: "sms", receivedAt: new Date().toISOString(), result, report });
      process.stdout.write(`${report}\n`);
      send(res, result.ok ? 200 : 400, { ok: result.ok, report });
      return;
    }

    if (method === "POST" && (url.pathname === "/v1/aml/pidf" || url.pathname === "/pidf")) {
      const result = validatePidf(body);
      const report = formatReport("SIP PIDF-LO", result);
      messages.push({ kind: "pidf", receivedAt: new Date().toISOString(), result, report });
      process.stdout.write(`${report}\n`);
      send(res, result.ok ? 200 : 400, { ok: result.ok, report });
      return;
    }

    send(res, 404, { error: "Not found" });
  });

  return { server, messages };
}

export function startMockPsap(port = Number(process.env.AML_PSAP_PORT ?? 43125), host = "127.0.0.1") {
  const smtpPort = Number(process.env.AML_SMTP_CAPTURE_PORT ?? 2525);
  const smtp = startSmtpCapture(smtpPort, host);
  const seen = new Set<string>();
  let created: ReturnType<typeof createMockPsap>;

  const syncEmail = () => {
    for (const message of smtp.messages) {
      const key = `${message.receivedAt}:${message.raw.length}:${message.to.join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const result = validateEmergencyEmail(message.raw);
      const report = formatReport("Emergency email", result);
      created.messages.push({ kind: "email", receivedAt: message.receivedAt, result, report });
      process.stdout.write(`${report}\n`);
    }
  };

  created = createMockPsap({
    beforeReport: syncEmail,
    onClear: () => {
      smtp.messages.length = 0;
      seen.clear();
    },
  });

  created.server.listen(port, host, () => {
    process.stdout.write(`Mock PSAP listening on http://${host}:${port}\n`);
    process.stdout.write(`SMTP capture listening on ${host}:${smtpPort}\n`);
  });

  return { ...created, smtp };
}
