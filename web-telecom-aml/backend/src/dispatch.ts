import {
  fallbackEmailDestination,
  fallbackSmsDestination,
  fallbackTransports,
  nationalEndpointResponsive,
  primaryHttpsAttemptAllowed,
  testEmailDestination,
  testSmsDestination,
} from "./config.js";
import { buildEmergencyEmail, sendSmtp, smtpConfigFromEnv } from "./email.js";
import { LinkRecord } from "./links.js";
import { buildHttpsPayload, encodeHttpsForm, encodeHttpsJson } from "./protocol/https.js";
import { buildPidfLo, PidfLoDocument } from "./protocol/pidf.js";
import { encodeSms } from "./protocol/sms.js";
import { AmlLocationFix, PositioningMethod } from "./protocol/types.js";
import { deliverSms } from "./sms-gateway.js";

export interface LocationSubmission {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  altitudeMeters?: number;
  method?: PositioningMethod;
  timeUtcMillis?: number;
  confidence?: number;
}

export interface TransportAttempt {
  attempted: boolean;
  ok: boolean;
  status: number | null;
  to: string | null;
}

export interface DispatchResult {
  sms: string | null;
  httpsBody: string | null;
  httpsContentType: string | null;
  httpsStatus: number | null;
  smsForwardStatus: number | null;
  smsTo: string | null;
  emailTo: string | null;
  emailSent: boolean;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  primary: {
    https: TransportAttempt;
    sms: TransportAttempt;
  };
  fallback: {
    sms: TransportAttempt;
    email: { attempted: boolean; ok: boolean; to: string | null };
  };
  pidf: PidfLoDocument;
}

function emptyAttempt(): TransportAttempt {
  return { attempted: false, ok: false, status: null, to: null };
}

function httpsOk(status: number | null): boolean {
  return status != null && status >= 200 && status < 300;
}

function methodFromSubmission(input: LocationSubmission): PositioningMethod {
  if (input.method) return input.method;
  return "G";
}

export function fixFromSubmission(input: LocationSubmission, confidence: number): AmlLocationFix {
  return {
    latitude: input.latitude,
    longitude: input.longitude,
    accuracyMeters: input.accuracyMeters,
    altitudeMeters: input.altitudeMeters ?? null,
    confidence: input.confidence ?? confidence,
    method: methodFromSubmission(input),
    timeUtcMillis: input.timeUtcMillis ?? Date.now(),
  };
}

async function postWithRetry(
  url: string,
  body: string,
  contentType: string,
  timeoutMs: number,
  retries: number,
): Promise<number> {
  let lastStatus = 0;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": contentType },
        body,
        signal: controller.signal,
      });
      lastStatus = response.status;
      if (response.status >= 200 && response.status < 300) return response.status;
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        return response.status;
      }
    } catch {
      lastStatus = 0;
    } finally {
      clearTimeout(timer);
    }
  }
  return lastStatus;
}

/**
 * Encode and deliver AML for one location submission.
 * Coordinates exist only for the duration of this call.
 */
export async function dispatchLocation(record: LinkRecord, submission: LocationSubmission): Promise<DispatchResult> {
  const location = fixFromSubmission(submission, record.profile.locationConfidence);
  const identity = {
    imsi: record.homeMcc && record.homeMnc ? `${record.homeMcc}${record.homeMnc}0000000000`.slice(0, 15) : null,
    imei: null,
    msisdn: record.msisdn,
    homeMcc: record.homeMcc,
    homeMnc: record.homeMnc,
    networkMcc: record.visitedMcc,
    networkMnc: record.visitedMnc,
  };
  const callStart = record.createdAt;
  const sms = record.profile.transports.includes("sms")
    ? encodeSms({
        location,
        identity,
        version: record.profile.amlVersion,
        includeAltitude: record.profile.includeAltitude,
        timeOfCommunicationUtcMillis: record.profile.includeTimeOfCommunication ? callStart : undefined,
      })
    : null;
  const httpsPayload = buildHttpsPayload({
    location,
    identity,
    emergencyNumber: record.emergencyNumber,
    callStartUtcMillis: callStart,
    version: record.profile.amlVersion,
    includeAltitude: record.profile.includeAltitude,
  });
  const httpsBody =
    record.profile.httpsBodyFormat === "json" ? encodeHttpsJson(httpsPayload) : encodeHttpsForm(httpsPayload);
  const httpsContentType =
    record.profile.httpsBodyFormat === "json" ? "application/json" : "application/x-www-form-urlencoded";

  const responsive = nationalEndpointResponsive(record.profile);
  const fallbackChannels = fallbackTransports(record.profile);
  let httpsStatus: number | null = null;
  const primaryHttps = emptyAttempt();
  const httpsUrl = record.profile.profile.endpoints.httpsUrl;
  if (primaryHttpsAttemptAllowed(record.profile) && httpsUrl) {
    primaryHttps.attempted = true;
    httpsStatus = await postWithRetry(
      httpsUrl,
      httpsBody,
      httpsContentType,
      record.profile.httpsTimeoutMs,
      record.profile.httpsMaxRetries,
    );
    primaryHttps.status = httpsStatus;
    primaryHttps.ok = httpsOk(httpsStatus);
  }

  let fallbackTriggered = false;
  let fallbackReason: string | null = null;
  if (!responsive) {
    fallbackTriggered = fallbackChannels.length > 0;
    fallbackReason = "national endpoint does not respond";
  } else if (primaryHttps.attempted && !primaryHttps.ok) {
    fallbackTriggered = fallbackChannels.length > 0;
    fallbackReason = primaryHttps.status === 0 ? "primary HTTPS timed out or refused the connection" : `primary HTTPS returned ${primaryHttps.status}`;
  }

  let smsForwardStatus: number | null = null;
  let smsTo: string | null = null;
  const primarySms = emptyAttempt();
  const fallbackSms = emptyAttempt();
  if (sms && responsive) {
    const destination = testSmsDestination(record.profile);
    if (destination) {
      primarySms.attempted = true;
      primarySms.to = destination;
      const delivery = await deliverSms({
        sms,
        destination,
        localFormat: record.profile.profile.endpoints.smsLocalFormat ?? null,
        timeoutMs: record.profile.httpsTimeoutMs,
        allowProvider: record.profile.profile.id === "test",
      });
      smsForwardStatus = delivery.status;
      smsTo = delivery.to;
      primarySms.to = delivery.to;
      primarySms.status = delivery.status;
      primarySms.ok = delivery.mode === "none" || httpsOk(delivery.status);
    }
  }

  if (sms && fallbackTriggered && fallbackChannels.includes("sms")) {
    const destination = fallbackSmsDestination(record.profile);
    if (destination) {
      fallbackSms.attempted = true;
      const delivery = await deliverSms({
        sms,
        destination,
        localFormat: null,
        timeoutMs: record.profile.httpsTimeoutMs,
        allowProvider: true,
      });
      fallbackSms.to = delivery.to;
      fallbackSms.status = delivery.status;
      fallbackSms.ok = delivery.mode === "none" ? false : httpsOk(delivery.status);
      smsForwardStatus = delivery.status;
      smsTo = delivery.to;
    }
  }

  const entity = record.msisdn ? `pres:${record.msisdn}@number.local` : `pres:${record.id}@number.local`;
  const pidf = buildPidfLo({
    location,
    entity,
    contentId: `${record.id}@number.local`,
  });

  const pidfSink = process.env.AML_PIDF_SINK_URL;
  if (pidfSink) {
    await postWithRetry(pidfSink, pidf.xml, "application/pidf+xml", record.profile.httpsTimeoutMs, 1);
  }

  let emailTo: string | null = null;
  let emailSent = false;
  const fallbackEmail = { attempted: false, ok: false, to: null as string | null };
  const sendEmail = async (recipient: string | null) => {
    emailTo = recipient;
    const smtp = smtpConfigFromEnv();
    const from = process.env.AML_EMAIL_FROM?.trim();
    if (recipient && smtp && from && location.latitude != null && location.longitude != null) {
      const httpsJson = encodeHttpsJson(httpsPayload);
      const raw = buildEmergencyEmail({
        to: recipient,
        from,
        latitude: location.latitude,
        longitude: location.longitude,
        accuracyMeters: location.accuracyMeters ?? 0,
        timeUtcMillis: location.timeUtcMillis,
        sms,
        httpsJson,
        pidfXml: pidf.xml,
      });
      try {
        await sendSmtp(smtp, from, recipient, raw);
        emailSent = true;
      } catch {
        emailSent = false;
      }
    }
  };

  if (record.profile.transports.includes("email")) {
    await sendEmail(testEmailDestination(record.profile));
  } else if (fallbackTriggered && fallbackChannels.includes("email")) {
    fallbackEmail.attempted = true;
    await sendEmail(fallbackEmailDestination(record.profile));
    fallbackEmail.to = emailTo;
    fallbackEmail.ok = emailSent;
  }

  return {
    sms,
    httpsBody,
    httpsContentType,
    httpsStatus,
    smsForwardStatus,
    smsTo,
    emailTo,
    emailSent,
    fallbackTriggered,
    fallbackReason,
    primary: { https: primaryHttps, sms: primarySms },
    fallback: { sms: fallbackSms, email: fallbackEmail },
    pidf,
  };
}
