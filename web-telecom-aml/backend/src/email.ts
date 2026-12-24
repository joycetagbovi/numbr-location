import { connect as netConnect, Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { randomBytes } from "node:crypto";

export interface EmergencyEmailInput {
  to: string;
  from: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  timeUtcMillis: number;
  sms: string | null;
  httpsJson: string | null;
  pidfXml: string;
}

export interface SmtpConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
  secure: boolean;
}

/**
 * Build a multipart emergency alert. The returned string stays in memory and
 * must not be written to disk.
 */
export function buildEmergencyEmail(input: EmergencyEmailInput): string {
  const boundary = `aml-${randomBytes(8).toString("hex")}`;
  const utc = new Date(input.timeUtcMillis).toISOString();
  const maps = `https://maps.google.com/?q=${input.latitude},${input.longitude}`;
  const osm = `https://www.openstreetmap.org/?mlat=${input.latitude}&mlon=${input.longitude}#map=18/${input.latitude}/${input.longitude}`;
  const text = [
    "Number AML emergency location (test delivery)",
    `Latitude: ${input.latitude}`,
    `Longitude: ${input.longitude}`,
    `Accuracy metres: ${input.accuracyMeters}`,
    `UTC timestamp: ${utc}`,
    `Google Maps: ${maps}`,
    `OpenStreetMap: ${osm}`,
    "",
    "ETSI TS 103 625 SMS payload:",
    input.sms ?? "(sms transport not enabled)",
    "",
    "ETSI TS 103 625 HTTPS JSON payload:",
    input.httpsJson ?? "(https transport not enabled)",
    "",
    "SIP PIDF-LO XML is attached as application/pidf+xml.",
  ].join("\r\n");

  return [
    `From: ${input.from}`,
    `To: ${input.to}`,
    "Subject: AML emergency location",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    text,
    `--${boundary}`,
    "Content-Type: application/pidf+xml; charset=utf-8",
    'Content-Disposition: attachment; filename="pidf-lo.xml"',
    "",
    input.pidfXml.replace(/\r?\n/g, "\r\n"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export function smtpConfigFromEnv(): SmtpConfig | null {
  const host = process.env.AML_SMTP_HOST?.trim();
  if (!host) return null;
  const port = Number(process.env.AML_SMTP_PORT ?? (process.env.AML_SMTP_SECURE === "true" ? 465 : 587));
  return {
    host,
    port,
    user: process.env.AML_SMTP_USER || undefined,
    pass: process.env.AML_SMTP_PASS || undefined,
    secure: process.env.AML_SMTP_SECURE === "true" || port === 465,
  };
}

export async function sendSmtp(config: SmtpConfig, from: string, to: string, rawMessage: string): Promise<void> {
  const session = await SmtpSession.open(config);
  try {
    await session.expect(220);
    await session.command("EHLO number-aml", 250);
    if (config.user && config.pass) {
      await session.command("AUTH LOGIN", 334);
      await session.command(Buffer.from(config.user).toString("base64"), 334);
      await session.command(Buffer.from(config.pass).toString("base64"), 235);
    }
    await session.command(`MAIL FROM:<${from}>`, 250);
    const recipients = to
      .split(/[,;]/)
      .map((value) => value.trim())
      .filter((value, index, all) => value.length > 0 && all.indexOf(value) === index);
    if (!recipients.length) throw new Error("SMTP no recipient");
    for (const recipient of recipients) {
      if (/[<>\r\n\s]/.test(recipient)) throw new Error("SMTP invalid recipient");
      await session.command(`RCPT TO:<${recipient}>`, 250);
    }
    await session.command("DATA", 354);
    const stuffed = rawMessage.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    await session.write(`${stuffed}\r\n.\r\n`);
    await session.expect(250);
    await session.command("QUIT", 221);
  } finally {
    session.close();
  }
}

class SmtpSession {
  private buffer = "";
  private readonly lines: string[] = [];
  private waiter: (() => void) | null = null;

  private constructor(private readonly socket: Socket) {
    socket.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");
      let index = this.buffer.indexOf("\n");
      while (index >= 0) {
        this.lines.push(this.buffer.slice(0, index).replace(/\r$/, ""));
        this.buffer = this.buffer.slice(index + 1);
        index = this.buffer.indexOf("\n");
      }
      this.waiter?.();
    });
  }

  static open(config: SmtpConfig): Promise<SmtpSession> {
    return new Promise((resolve, reject) => {
      const onReady = (socket: Socket) => {
        socket.setTimeout(8000, () => {
          socket.destroy();
          reject(new Error("SMTP timeout"));
        });
        resolve(new SmtpSession(socket));
      };
      const socket = config.secure
        ? tlsConnect({ host: config.host, port: config.port, servername: config.host }, function () {
            onReady(socket);
          })
        : netConnect({ host: config.host, port: config.port }, function () {
            onReady(socket);
          });
      socket.on("error", reject);
    });
  }

  async command(line: string, code: number): Promise<void> {
    await this.write(`${line}\r\n`);
    await this.expect(code);
  }

  write(data: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.write(data, (error) => (error ? reject(error) : resolve()));
    });
  }

  async expect(code: number): Promise<void> {
    const response = await this.readResponse();
    if (!response.startsWith(String(code))) {
      throw new Error(`SMTP expected ${code}`);
    }
  }

  close(): void {
    this.socket.end();
  }

  private readResponse(): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("SMTP response timeout")), 8000);
      const check = () => {
        const end = this.lines.findIndex((line) => /^\d{3} /.test(line));
        if (end < 0) return;
        const response = this.lines.splice(0, end + 1).join("\n");
        clearTimeout(timer);
        this.waiter = null;
        resolve(response);
      };
      this.waiter = check;
      check();
    });
  }
}
