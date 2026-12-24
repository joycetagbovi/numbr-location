export interface LinkLocationFix {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  altitudeMeters?: number | null;
  timeUtcMillis: number;
  method?: "G" | "W" | "C" | "N";
}

export interface NumberAmlLinkClientOptions {
  backendBaseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  geolocation?: Geolocation;
  offsetsSeconds?: number[];
  windowSeconds?: number;
}

/**
 * Zero-dependency browser client for the link-triggered Number AML flow.
 * Opening the tokenized link is the trigger; this client captures location
 * immediately and refines it on the 0s / 15s / 30s window.
 */
export class NumberAmlLinkClient {
  private watchId: number | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private best: LinkLocationFix | null = null;
  private readonly sent = new Set<number>();
  private readonly fetchImpl: typeof fetch;
  private readonly geolocation: Geolocation | undefined;
  private readonly offsets: number[];
  private readonly windowSeconds: number;

  constructor(private readonly options: NumberAmlLinkClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.geolocation = options.geolocation ?? (typeof navigator !== "undefined" ? navigator.geolocation : undefined);
    this.offsets = options.offsetsSeconds ?? [0, 15, 30];
    this.windowSeconds = options.windowSeconds ?? 45;
  }

  start(onStatus?: (message: string, kind: "pending" | "ok" | "error") => void): void {
    this.stop();
    this.best = null;
    this.sent.clear();
    onStatus?.("Requesting location…", "pending");
    if (!this.geolocation) {
      onStatus?.("This browser cannot share location.", "error");
      return;
    }
    const geoOptions: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };
    this.geolocation.getCurrentPosition(
      (position) => {
        this.remember(position);
        void this.sendOffset(0, onStatus);
      },
      () => onStatus?.("Location permission is needed to send your position to emergency services.", "error"),
      geoOptions,
    );
    this.watchId = this.geolocation.watchPosition(
      (position) => this.remember(position),
      () => undefined,
      geoOptions,
    );
    for (const offset of this.offsets) {
      if (offset === 0) continue;
      this.timers.push(setTimeout(() => void this.sendOffset(offset, onStatus), offset * 1000));
    }
    this.timers.push(setTimeout(() => this.stop(), this.windowSeconds * 1000));
  }

  stop(): void {
    if (this.watchId != null && this.geolocation) {
      this.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  private remember(position: GeolocationPosition): void {
    const next: LinkLocationFix = {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracyMeters: position.coords.accuracy,
      altitudeMeters: position.coords.altitude,
      timeUtcMillis: position.timestamp || Date.now(),
      method: "G",
    };
    if (!this.best || next.accuracyMeters <= this.best.accuracyMeters) this.best = next;
  }

  private async sendOffset(
    offset: number,
    onStatus?: (message: string, kind: "pending" | "ok" | "error") => void,
  ): Promise<void> {
    if (this.sent.has(offset) || !this.best) return;
    this.sent.add(offset);
    const base = this.options.backendBaseUrl.replace(/\/$/, "");
    const response = await this.fetchImpl(`${base}/v1/aml/links/${encodeURIComponent(this.options.token)}/location`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(this.best),
    });
    if (!response.ok) {
      this.sent.delete(offset);
      onStatus?.("Could not send location. Check the connection and try again.", "error");
      return;
    }
    onStatus?.("Location sent to emergency services", "ok");
  }
}

export async function createAmlLink(
  backendBaseUrl: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ token: string; url: string; expiresAt: string }> {
  const response = await fetchImpl(`${backendBaseUrl.replace(/\/$/, "")}/v1/aml/links`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Link creation failed: ${response.status}`);
  return (await response.json()) as { token: string; url: string; expiresAt: string };
}
