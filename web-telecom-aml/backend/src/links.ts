import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ResolvedProfile } from "./config.js";
import { PidfLoDocument } from "./protocol/pidf.js";

export type LinkStatus = "pending" | "active" | "expired" | "closed";

export interface LinkRecord {
  id: string;
  token: string;
  createdAt: number;
  expiresAt: number;
  status: LinkStatus;
  msisdn: string | null;
  sipCallId: string | null;
  emergencyNumber: string;
  visitedMcc: string;
  visitedMnc: string;
  homeMcc: string | null;
  homeMnc: string | null;
  profile: ResolvedProfile;
  submissions: number;
  lastDispatchAt: number | null;
  /** Encoded PIDF kept in memory only for the live SIP dialog. Never written to disk. */
  lastPidf: PidfLoDocument | null;
}

export interface CreateLinkInput {
  msisdn?: string;
  sipCallId?: string;
  emergencyNumber: string;
  mcc: string;
  mnc: string;
  homeMcc?: string;
  homeMnc?: string;
  ttlSeconds?: number;
}

export class LinkStore {
  private readonly records = new Map<string, LinkRecord>();

  constructor(
    private readonly secret: string,
    private readonly defaultTtlSeconds: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  create(input: CreateLinkInput, profile: ResolvedProfile): LinkRecord {
    this.sweep();
    const id = randomBytes(16).toString("base64url");
    const ttl = Math.max(1, input.ttlSeconds ?? this.defaultTtlSeconds);
    const createdAt = this.now();
    const expiresAt = createdAt + ttl * 1000;
    const token = this.sign(id, expiresAt);
    const record: LinkRecord = {
      id,
      token,
      createdAt,
      expiresAt,
      status: "pending",
      msisdn: input.msisdn ?? null,
      sipCallId: input.sipCallId ?? null,
      emergencyNumber: input.emergencyNumber.replace(/\D/g, ""),
      visitedMcc: input.mcc,
      visitedMnc: input.mnc,
      homeMcc: input.homeMcc ?? null,
      homeMnc: input.homeMnc ?? null,
      profile,
      submissions: 0,
      lastDispatchAt: null,
      lastPidf: null,
    };
    this.records.set(token, record);
    return record;
  }

  get(token: string): LinkRecord | null {
    this.sweep();
    const record = this.records.get(token);
    if (!record) return null;
    if (!this.verify(token, record)) return null;
    return record;
  }

  requireOpen(token: string): LinkRecord {
    const record = this.get(token);
    if (!record) {
      const error = new Error("Unknown AML link");
      (error as Error & { statusCode: number }).statusCode = 404;
      throw error;
    }
    if (record.status === "expired" || record.expiresAt <= this.now()) {
      const error = new Error("AML link expired");
      (error as Error & { statusCode: number }).statusCode = 410;
      throw error;
    }
    if (record.status === "closed") {
      const error = new Error("AML link closed");
      (error as Error & { statusCode: number }).statusCode = 410;
      throw error;
    }
    return record;
  }

  markDispatched(record: LinkRecord, pidf: PidfLoDocument): void {
    record.submissions += 1;
    record.lastDispatchAt = this.now();
    record.status = "active";
    record.lastPidf = pidf;
  }

  close(token: string): LinkRecord | null {
    const record = this.records.get(token) ?? [...this.records.values()].find((item) => item.id === token) ?? null;
    if (!record) return null;
    record.status = "closed";
    record.lastPidf = null;
    this.records.delete(record.token);
    return record;
  }

  sweep(): void {
    const now = this.now();
    for (const record of this.records.values()) {
      if (record.expiresAt <= now) this.expire(record);
    }
  }

  /** Test helper: force a link to expire immediately. */
  forceExpire(token: string): void {
    const record = this.records.get(token);
    if (record) this.expire(record);
  }

  snapshotPublic(record: LinkRecord) {
    return {
      id: record.id,
      status: record.status,
      expiresAt: new Date(record.expiresAt).toISOString(),
      emergencyNumber: record.emergencyNumber,
      profileId: record.profile.profile.id,
      submissions: record.submissions,
      sipCallId: record.sipCallId,
      // MSISDN is returned only to the creating dispatcher, never on the public capture page.
    };
  }

  private expire(record: LinkRecord): void {
    record.status = "expired";
    record.lastPidf = null;
  }

  private sign(id: string, expiresAt: number): string {
    const mac = createHmac("sha256", this.secret).update(`${id}.${expiresAt}`).digest("base64url");
    return `${id}.${expiresAt}.${mac}`;
  }

  private verify(token: string, record: LinkRecord): boolean {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const [id, expiresRaw, mac] = parts;
    const expiresAt = Number(expiresRaw);
    if (id !== record.id || !Number.isFinite(expiresAt)) return false;
    const expected = createHmac("sha256", this.secret).update(`${id}.${expiresAt}`).digest("base64url");
    const a = Buffer.from(mac);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
