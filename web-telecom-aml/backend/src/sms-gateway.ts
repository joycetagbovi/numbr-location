import { normalizeTestSmsDestination } from "./config.js";

export interface SmsDelivery {
  to: string;
  localFormat: string | null;
  mode: "sink" | "provider" | "none";
  status: number | null;
}

/**
 * Deliver an encoded ETSI SMS payload.
 *
 * Automated tests set AML_SMS_SINK_URL and must not set a provider URL.
 * Live test sends use AML_SMS_PROVIDER_URL and AML_SMS_API_KEY from the
 * environment. No provider secret is stored in source.
 */
export async function deliverSms(options: {
  sms: string;
  destination: string;
  localFormat?: string | null;
  timeoutMs: number;
  /** Live provider delivery is allowed for the test profile and for national fallback. */
  allowProvider?: boolean;
}): Promise<SmsDelivery> {
  const to = normalizeTestSmsDestination(options.destination);
  const sink = process.env.AML_SMS_SINK_URL?.trim();
  const provider = process.env.AML_SMS_PROVIDER_URL?.trim();

  if (sink) {
    const status = await postJson(sink, {
      to,
      destination: to,
      localFormat: options.localFormat ?? null,
      sms: options.sms,
    }, options.timeoutMs);
    return { to, localFormat: options.localFormat ?? null, mode: "sink", status };
  }

  if (provider && options.allowProvider) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const apiKey = process.env.AML_SMS_API_KEY;
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const status = await postJson(provider, { to, text: options.sms }, options.timeoutMs, headers);
    return { to, localFormat: options.localFormat ?? null, mode: "provider", status };
  }

  return { to, localFormat: options.localFormat ?? null, mode: "none", status: null };
}

async function postJson(
  url: string,
  body: unknown,
  timeoutMs: number,
  headers: Record<string, string> = { "content-type": "application/json" },
): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return response.status;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}
