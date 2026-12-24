# Number AML

Apache-2.0 implementation of **ETSI TS 103 625 Advanced Mobile Location (AML)** for two targets, plus a shared mock PSAP test kit.

1. **`android-aml/`** — Google-free Android 14+ privileged system service for native cellular emergency calls on AOSP, LineageOS, /e/OS, and iodéOS. No Google Play Services.
2. **`web-telecom-aml/`** — Number Web link-triggered AML. An emergency dispatcher, Kamailio route, or carrier creates a short-lived tokenized link. AML starts when the caller opens that link.

This repository is a systems / telecom SDK. It is not a consumer website to host.

## Architecture

```
Native cellular emergency call
        │
        ▼
android-aml priv-app  ──SMS / HTTPS──►  national AML endpoint

Number / SIP emergency call
        │
        ▼
Dispatcher or Kamailio  ──POST /v1/aml/links──►  telecom backend
        │                                         │
        │  SMS the caller a one-tap URL           │
        ▼                                         ▼
Caller opens /aml/<token> → views approximate region
```

### Run the web capture page with PostgreSQL

Start PostgreSQL and use Node.js 20+ from the repository root. For local development with a PostgreSQL role matching your OS account, run the following commands. Create the database once.

```bash
createdb number_aml
export DATABASE_URL="postgresql://localhost:5432/number_aml"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/001_approximate_locations.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/002_device_locations.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/003_regional_counts.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f web-telecom-aml/backend/migrations/004_automatic_regions.sql
npm ci
npm run build
export AML_PUBLIC_BASE_URL=http://127.0.0.1:43126
npm start -w @number/aml-backend
```

Use the test link command below in another terminal. Links expire after 15 minutes by default. The page shows the approximate region from CloudFront viewer headers. When coordinates are missing, the page shows any available place names. Direct localhost requests bypass CloudFront, so they normally have no region data. For a local region preview with the local number_aml database on port 5432, run `npm run preview` and open `http://127.0.0.1:43127/preview`. The preview uses the same CloudFront headers and page as an emergency link without requesting browser location access. When headers are absent, only the loopback /preview route contacts ipwho.is over HTTPS to estimate the backend machine’s public IP location. The provider sees that IP, but receives no link token or browser headers. VPNs and differences between providers can affect the estimate. Failed lookups display an unavailable message. With DATABASE_URL configured, every successful preview lookup inserts a separate approximate_locations row with a random preview_ session ID, provider, capture time and null consented_at. Preview rows expire after 30 days. The page reports storage failures only. No preview contributes to regional counts or dispatch. Regular capture links do not request GPS or initiate dispatch on page load. Individual storage for emergency links is off by default. Restrict production origin access to the trusted proxy.

### Automatic emergency region storage

After applying migration 004, set `AML_AUTO_SAVE_APPROXIMATE=1` and restart the backend to save the first available CloudFront estimate per valid emergency session without a browser prompt. Enable only for authorized emergency use after confirming the lawful basis and informing callers when sending the link. Restrict link creation to trusted dispatchers and the origin to CloudFront. Ensure viewer-supplied location headers are stripped and replaced, disable caching, and forward privacy and preview headers.

The page discloses storage. The backend skips unlisted emergency numbers, GPC or DNT opt-outs, declared prefetches and previews, and requests without location data. An unmarked scanner or forwarded link can still supply the first estimate. This is a connection estimate, not verified caller GPS. Names alone are saved with both coordinates null. Automatic rows have a session ID, `source`, `captured_at` and null `consented_at`. Later approximate submissions leave the first row unchanged. Device storage remains separate. If a write fails, the page still displays the estimate and reports the failure.

### Regional statistics

With PostgreSQL configured, the backend counts the first eligible open of each valid link using CloudFront country and subdivision codes. Forward `CloudFront-Viewer-Country`, `CloudFront-Viewer-Country-Region`, `Sec-GPC` and `DNT` through the proxy. Requests with `Sec-GPC: 1` or `DNT: 1` and requests without valid codes are skipped. A browser preview or crawler can open a link, so the counts measure opened links, not people.

Every five minutes, each backend process writes groups of at least 10 new links per UTC day, country and region. Smaller groups stay in memory until they qualify or the day ends. Counts can be low after restarts, database failures or on low-traffic days. The table retains 30 UTC days and contains no IPs, coordinates, cities, tokens or session IDs. Review proxy and CDN logs separately.

```sql
SELECT day_utc, country_code, region_code, link_count
FROM regional_counts
ORDER BY day_utc DESC, link_count DESC;
```

The separate location API still accepts explicit consent submissions for approximate and device locations. The page does not call it. The backend deletes stored locations older than 30 days at startup and hourly.

Run `sh scripts/test-postgres.sh` after building to test with synthetic headers and an isolated temporary PostgreSQL cluster. Requires initdb, pg_ctl and psql on PATH.

### Separate SDK and telecom location submissions

Explicit coordinate or radio submissions through the API still use the existing emergency dispatch workflow. Location provider priority follows this order.

1. Google Geolocation API, when `GOOGLE_GEOLOCATION_API_KEY` is set and the request includes valid `cellTowers` or `wifiAccessPoints` (`pm=W` if Wi-Fi is present, otherwise `pm=C`).
2. GNSS supplied by the client (`pm=G`).
3. The existing HTTP 400 / unknown flow when neither produces a fix.

The Google key is used only on the server. Setup, December 2026 pricing, the `considerIp` proxy caveat, and the Android JSON contract are in [`web-telecom-aml/backend/GOOGLE-GEOLOCATION.md`](web-telecom-aml/backend/GOOGLE-GEOLOCATION.md).

`web-telecom-aml/web-sdk` is the same zero-dependency client for a Number PWA that already holds a token.

### Android priv-app

The Android service detects outbound emergency calls with `TelephonyCallback.CallStateListener`, `TelephonyManager.isEmergencyNumber`, and the outgoing-call broadcast available to privileged apps. It resolves dual-SIM and roaming MCC/MNC, enables AOSP location for the AML window, and restores the previous location setting afterwards. Location is held in memory only.

## ETSI TS 103 625 and PIDF-LO

| Transport | What this repo implements |
| --- | --- |
| SMS | Annex A payload. Normative header `A"ML=1`. Parser also accepts the informal alias `AML=1`. `ml` is the length of the entire message, including the `ml` attribute. |
| HTTPS | Annex B field set. Normative body is `application/x-www-form-urlencoded`. The same keys are also encoded as JSON for the Number API and the mock PSAP. Country profiles choose `form` or `json`. |
| SIP | RFC 4119 / RFC 5491 PIDF-LO circle (sphere when altitude is present) and RFC 6442 `Geolocation` plus `Geolocation-Routing: yes`. |

SMS `si` carries MCC/MNC only; the remaining IMSI digits are zeros. HTTPS carries the identifiers available to the session.

Placeholder country endpoints use the reserved host `example.invalid`. They are not live PSAP addresses.

## National endpoint fallback

South Africa (`MCC 655`) recognizes `112`, `10111`, and `10177`. The national `112` AML endpoint does not respond, so `nationalEndpointResponsive` is `false`. A South Africa dispatch sends SMS and email immediately and does not wait on `112`. SIP `PIDF-LO` is still produced.

Until official South African AML endpoints are available, the South Africa profile temporarily defaults to:

| Channel | Temporary default |
| --- | --- |
| SMS | `+27834337276` (local format `0834337276`) |
| Email | `kebba@number.web.za` |

These defaults can be overridden at runtime:

| Variable | Purpose |
| --- | --- |
| `AML_ZA_SMS_TO` | Overrides the South Africa fallback SMS recipient. `AML_EMERGENCY_SMS_TO` is used when `AML_ZA_SMS_TO` is unset. |
| `AML_ZA_EMAIL_TO` | Overrides the South Africa fallback email recipient. `AML_EMERGENCY_EMAIL_TO` is used when `AML_ZA_EMAIL_TO` is unset. |

Germany (`MCC 262`) and the EU `112` template keep `112` as the primary endpoint. Both set `fallbackTransports` to `sms` and `email`. If the primary HTTPS/`112` attempt times out, refuses the connection, or returns a non-2xx status, dispatch falls back to SMS and email:

| Variable | Purpose |
| --- | --- |
| `AML_FALLBACK_SMS_TO` | Fallback SMS recipient for Germany, the EU template, and any profile whose `fallbackSmsEnv` names this variable. |
| `AML_FALLBACK_EMAIL_TO` | Fallback email recipient for the same profiles. |

Germany and the EU template do not store those personal contact defaults. Automated tests send fallback SMS to the local mock PSAP sink and fallback email to the local SMTP capture server.

## Test endpoints

Lab traffic uses the explicit country profile `test`. Dialing `112` never selects this profile. Real national emergency numbers in the Germany, South Africa, and EU profiles are unchanged.

| Channel | Test endpoint |
| --- | --- |
| Email | `kebba@number.web.za` |
| SMS | `0834337276` (South Africa), E.164 `+27834337276` |

Select the profile with `"profileId": "test"` on `POST /v1/aml/links`, or on a debug Android build with the `SEND_TEST_AML` action. The Android test path sends an ETSI TS 103 625 SMS to `+27834337276` and does not dial `112`. Release Android builds disable that trigger.

Automated tests deliver SMS to the local mock PSAP sink and email to a local SMTP capture server. They do not send real SMS or use external mail credentials.

Live test delivery is configured only through environment variables. No SMTP password or SMS API key is stored in the repository.

| Variable | Purpose |
| --- | --- |
| `AML_EMERGENCY_EMAIL_TO` | Overrides the test email and, when `AML_ZA_EMAIL_TO` is unset, the South Africa fallback email. Default `kebba@number.web.za`. |
| `AML_EMERGENCY_SMS_TO` | Overrides the test SMS destination and, when `AML_ZA_SMS_TO` is unset, the South Africa fallback SMS destination. Accepts `+27834337276` or `0834337276`. |
| `AML_SMTP_HOST`, `AML_SMTP_PORT`, `AML_SMTP_USER`, `AML_SMTP_PASS`, `AML_EMAIL_FROM` | SMTP settings for the emergency email. The message includes coordinates, accuracy, UTC time, Google Maps and OpenStreetMap links, the ETSI SMS string, the ETSI HTTPS JSON, and a PIDF-LO attachment. |
| `AML_SMS_PROVIDER_URL`, `AML_SMS_API_KEY` | Optional SMS gateway for live test sends. The adapter POSTs JSON `{ "to": "+27834337276", "text": "<ETSI SMS>" }` and sends `Authorization: Bearer` when the API key is set. |
| `AML_SMS_SINK_URL` | Local mock PSAP SMS receiver. When this is set, the gateway adapter is not used. |

Create a test link:

```bash
curl -sS -X POST http://127.0.0.1:43126/v1/aml/links \
  -H 'content-type: application/json' \
  -d '{"emergencyNumber":"112","mcc":"999","mnc":"01","profileId":"test","msisdn":"+27820000000"}'
```

Android debug trigger, after installing the debug APK:

```bash
adb shell am broadcast -a org.number.aml.action.SEND_TEST_AML -n org.number.aml/.TestAmlReceiver
```

## Repository layout

| Path | Role |
| --- | --- |
| `android-aml/aml-core` | Pure Kotlin JVM protocol engine and unit tests |
| `android-aml/app` | Android 14+ `priv-app` |
| `web-telecom-aml/backend` | Link API, capture page, Google Geolocation proxy, dispatch, PIDF-LO |
| `web-telecom-aml/web-sdk` | Browser client for a tokenized link |
| `config/aml-countries.json` | Shared country profiles |
| `test-kit/` | Mock PSAP and compliance CLI |

## Build and test

Requirements: JDK 17+, Node.js 20+. Android SDK 34 is required only to compile the priv-app APK.

```bash
# Kotlin protocol tests (no Android SDK required)
./android-aml/gradlew -p android-aml :aml-core:test

# TypeScript unit tests
npm install
npm test

# End-to-end against the local mock PSAP
npm run build
npm run test:e2e
```

Android APK, when the SDK is installed:

```bash
export ANDROID_HOME="$HOME/android-sdk"
./android-aml/gradlew -p android-aml :app:assembleDebug
```

## AOSP / LineageOS priv-app install

1. Build `NumberAml` as a privileged platform-signed app. `android-aml/app/Android.bp` sets `privileged: true` and `certificate: "platform"`.
2. Install the APK to `/system_ext/priv-app/NumberAml/`.
3. Install `privapp-permissions-number-aml.xml` to `/system_ext/etc/permissions/`.
4. Reboot. The service is `directBootAware` and starts on `LOCKED_BOOT_COMPLETED`.

The priv-app declares `READ_PRIVILEGED_PHONE_STATE`, `READ_PRECISE_PHONE_STATE`, `WRITE_SECURE_SETTINGS`, `ACCESS_FINE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`, `SEND_SMS`, and `MODIFY_PHONE_STATE`.

## Kamailio / Number integration

Create a link when the emergency INVITE arrives:

```bash
curl -sS -X POST http://127.0.0.1:43126/v1/aml/links \
  -H 'content-type: application/json' \
  -d '{"emergencyNumber":"112","mcc":"262","mnc":"01","msisdn":"+4915112345678","sipCallId":"abc@kamailio"}'
```

Send the returned URL to the caller. After the page posts a location, Kamailio can read `GET /v1/aml/links/<token>/sip` and attach:

- `Content-Type: application/pidf+xml`
- `Geolocation: <cid:...>`
- `Geolocation-Routing: yes`

Close the token when the call ends:

```bash
curl -sS -X DELETE http://127.0.0.1:43126/v1/aml/links/<token>
```

Run the backend:

```bash
npm run build --workspace @number/aml-backend
AML_PUBLIC_BASE_URL=https://aml.example npm start --workspace @number/aml-backend
```

Optional Google Geolocation (server-side only):

```bash
export GOOGLE_GEOLOCATION_API_KEY=...   # never commit, never expose to browser JS
export LOCATION_PROVIDER_PRIORITY=google,gnss
```

## Mock PSAP test kit

```bash
npm run build --workspace @number/aml-test-kit
npm start --workspace @number/aml-test-kit
```

The receiver listens on `127.0.0.1:43125` and accepts:

- `POST /v1/aml/https` — ETSI HTTPS JSON or form
- `POST /v1/aml/sms` — raw SMS or `{"sms":"...","to":"+27834337276","localFormat":"0834337276"}`
- `POST /v1/aml/pidf` — PIDF-LO XML
- SMTP capture on `127.0.0.1:2525` for mail to `kebba@number.web.za`
- `GET /v1/report` — pass/fail compliance report for HTTPS JSON, SMS, PIDF-LO, and email

CLI checks without a server:

```bash
node test-kit/dist/src/cli.js sms 'A"ML=1;...'
node test-kit/dist/src/cli.js https payload.json
node test-kit/dist/src/cli.js pidf location.xml
node test-kit/dist/src/cli.js email message.eml
```

Use profile `test` for the lab email and SMS endpoints, or `test-local` (`MCC 001`) for mock-PSAP HTTPS without those personal endpoints. Never dial 112 to exercise this kit.

## Privacy

- AML starts only for a configured emergency number, or when the caller opens a dispatcher-issued link.
- Android restores the previous location setting when the AML window ends.
- Coordinates, IMSI, and IMEI are not written to application logs.
- The telecom backend keeps link metadata in memory. Raw coordinates are used to encode and transmit, then dropped. Encoded PIDF-LO stays in memory only while the token is open, and is cleared on expiry or close.
- Capture pages send `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

## License

Apache License 2.0. See [LICENSE](LICENSE).

### Render test deployment

[Deploy the test service on Render](https://render.com/deploy?repo=https://github.com/joycetagbovi/numbr-location)

The root render.yaml creates a free web service and an internal PostgreSQL database in Frankfurt. Startup runs migrations before listening on PORT. Visit / for the disclosure and /preview to test IP-based location. The latter sends the forwarded visitor IP to ipwho.is and writes a new preview_ row on each successful visit. Forwarded headers can be unreliable. Never use these estimates for dispatch. The service has no public database reader, emergency link management or messaging routes. It needs no in-memory session state. /health checks the listener without a location lookup. Free databases expire after 30 days.
