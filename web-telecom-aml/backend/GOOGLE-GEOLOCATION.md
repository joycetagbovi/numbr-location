# Google Maps Platform Geolocation API

Number Web uses the [Google Geolocation API](https://developers.google.com/maps/documentation/geolocation/overview) as the **primary** location provider when a caller, privileged collector, or lab client supplies cell-tower or Wi-Fi observations. The API key stays on the telecom backend. Browser JS and Android client code never receive `GOOGLE_GEOLOCATION_API_KEY`.

## Setup

1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Create or select a project and enable **Geolocation API**.
3. Enable billing for that project.
4. Create an API key and restrict it:
   - Application restriction: IP addresses of the Number Web backend.
   - API restriction: Geolocation API only.
5. Set the key only in the backend environment:

```bash
export GOOGLE_GEOLOCATION_API_KEY=...   # never commit this value
export GOOGLE_GEOLOCATION_ENABLED=      # unset = active when the key is present
export GOOGLE_GEOLOCATION_TIMEOUT_MS=4000
export LOCATION_PROVIDER_PRIORITY=google,gnss
```

`GOOGLE_GEOLOCATION_API_URL` overrides `https://www.googleapis.com/geolocation/v1/geolocate` for local mock tests. Leave it unset in production.

See [`.env.example`](../../.env.example) for the full backend environment template.

## Pricing (verified 23 December 2026)

Google lists Geolocation as an Essentials SKU (`Geolocation 51AF-D64F-9ABD`). Global pay-as-you-go pricing, last updated 16 December 2026:

| Monthly volume | Price |
| --- | --- |
| First 10,000 requests | Free |
| 10,001 – 100,000 | $5.00 / 1,000 |
| 100,001 – 500,000 | $4.00 / 1,000 |
| 500,001 – 1,000,000 | $3.00 / 1,000 |
| 1,000,001 – 5,000,000 | $1.50 / 1,000 |
| 5,000,000+ | $0.38 / 1,000 |

India-billed accounts have a higher Essentials free cap. Confirm the live list at [Google Maps Platform pricing](https://developers.google.com/maps/billing-and-pricing/pricing) before production use. The backend skips the billable call when no valid `cellTowers` or `wifiAccessPoints` are present.

## `considerIp` on a server proxy

Google defaults `considerIp` to `true`. When that flag is set, Google may fall back to IP geolocation of **the HTTP caller**. On this backend the caller is the Number Web server, not the handset. The proxy therefore always sends `"considerIp": false` and never forwards a client-supplied `considerIp` value.

If the observation has no valid cell tower or Wi-Fi access point, the backend returns `insufficient_signal` and does not call Google.

## Priority order

Default `LOCATION_PROVIDER_PRIORITY=google,gnss`:

1. **Google Geolocation API** — when enabled, `GOOGLE_GEOLOCATION_API_KEY` is set, and at least one valid `cellTowers` or `wifiAccessPoints` entry is present. Wi-Fi observations encode ETSI TS 103 625 `pm=W` (`location_source=wifi`). Cell-only observations encode `pm=C` (`location_source=cell`). Mixed cell+Wi-Fi uses `pm=W`, matching the repo rule that hybrid fixes are classified by the predominant provider.
2. **Browser/device GNSS** — the existing Number Web capture page and web SDK still post `latitude`, `longitude`, `accuracyMeters`, and `method: "G"`. This path is unchanged when no cell/Wi-Fi payload is supplied.
3. **Existing unknown/error flow** — if neither provider produces a fix, the location endpoint returns HTTP 400. The backend does not invent coordinates.

If [PR #1](https://cursor.com/codebase/kebba-jallow/number-aml/pull/1) (CAMARA Location Retrieval) is merged together with this change, CAMARA slots in as a **fallback behind Google Geolocation** and ahead of browser GNSS:

1. Google Geolocation (`pm=W` or `pm=C`) when cell/Wi-Fi observations resolve
2. CAMARA Location Retrieval (`pm=C`) when enabled and an MSISDN lookup succeeds
3. Browser/device GNSS (`pm=G`)
4. Existing unknown/error flow

Google failures (`400`, `403`, `404`, `429`, `5xx`, timeout, invalid JSON, missing key) fall through to the next provider. They do not block GNSS.

## HTTP contract

The API key is never returned, logged, or placed in browser or Android code. Logs and error strings redact `key=` query values.

### Capture (dispatch)

`POST /v1/aml/links/<token>/location`

Existing GNSS body still works:

```json
{
  "latitude": 52.520008,
  "longitude": 13.404954,
  "accuracyMeters": 12,
  "method": "G"
}
```

Optional Google observations may be added. When they resolve, Google wins even if GNSS coordinates are also present:

```json
{
  "latitude": 52.520008,
  "longitude": 13.404954,
  "accuracyMeters": 12,
  "method": "G",
  "homeMobileCountryCode": 310,
  "homeMobileNetworkCode": 410,
  "radioType": "lte",
  "carrier": "Vodafone",
  "cellTowers": [
    {
      "cellId": 170402199,
      "locationAreaCode": 35632,
      "mobileCountryCode": 310,
      "mobileNetworkCode": 410,
      "age": 0,
      "signalStrength": -60,
      "timingAdvance": 15
    }
  ],
  "wifiAccessPoints": [
    {
      "macAddress": "3c:37:86:5d:75:d4",
      "signalStrength": -35,
      "age": 0,
      "channel": 11,
      "signalToNoiseRatio": 0
    },
    {
      "macAddress": "30:86:2d:c4:29:d0",
      "signalStrength": -40,
      "age": 0,
      "channel": 6,
      "signalToNoiseRatio": 4
    }
  ]
}
```

A successful response includes `provider` (`google-geolocation` or `gnss`) and the ETSI `method` (`W`, `C`, or `G`). Coordinates in that response are the same class of data already present in SIP PIDF-LO.

### Resolve only

`POST /v1/aml/links/<token>/geolocate`  
Alias: `POST /v1/aml/geolocate` with `token` or `sessionId` in the JSON body.

Same observation fields as capture. The link token must be open. The response is the resolved fix only; it does not dispatch AML and does not include the API key.

Unauthenticated callers cannot use the backend as an open Geolocation proxy.

## Android (`android-aml/`)

On `main`, `android-aml/` is a privileged ETSI TS 103 625 transmitter. It acquires a GNSS/network fix with AOSP `LocationManager` and sends SMS/HTTPS AML to the national endpoint. It does **not** post to the Number Web backend, and it must not embed `GOOGLE_GEOLOCATION_API_KEY`.

This change therefore documents the JSON contract instead of adding an unused Android collector. A future privileged client that is allowed to read radio observations should:

- Request only OS-granted permissions already required for location/phone state. Do not bypass Android permission prompts. Do not change `AML_ALLOW_TEST_PROFILE`.
- Read serving and neighbour cells with `TelephonyManager.getAllCellInfo()` (`CellInfoLte`, `CellInfoNr`, `CellInfoWcdma`, `CellInfoGsm`, `CellInfoCdma`).
- Read Wi-Fi BSSIDs with `WifiManager.getScanResults()` after a permitted scan.
- POST the observation to the token-gated backend endpoint. Never call `googleapis.com` from the handset with the server key.

Map Android fields onto the Google objects as follows:

| Android | JSON field |
| --- | --- |
| `TelephonyManager` home MCC/MNC | `homeMobileCountryCode`, `homeMobileNetworkCode` |
| Radio access (`gsm`, `wcdma`, `lte`, `nr`, `cdma`) | `radioType` |
| `CellIdentityLte.getCi()` / WCDMA `getCid()` packed per Google `cellId` rules | `cellTowers[].cellId` |
| `CellIdentityNr.getNci()` | `cellTowers[].newRadioCellId` |
| TAC / LAC / NID | `cellTowers[].locationAreaCode` |
| Cell MCC/MNC or CDMA SID | `cellTowers[].mobileCountryCode`, `mobileNetworkCode` |
| `CellSignalStrength.getDbm()` | `cellTowers[].signalStrength` |
| `ScanResult.BSSID` | `wifiAccessPoints[].macAddress` |
| `ScanResult.level` | `wifiAccessPoints[].signalStrength` |
| `ScanResult.frequency` converted to channel | `wifiAccessPoints[].channel` |

Google requires universally administered Wi-Fi MAC addresses and typically two or more distinct APs. Locally administered, broadcast, and IANA `00:00:5E` addresses are dropped by the backend.

## Privacy

- Cell IDs, BSSIDs, and coordinates are used to resolve and transmit AML, then dropped with the rest of the in-memory submission path.
- The Geolocation API key is a server secret.
- Number Web browser capture continues to use the W3C Geolocation API. Browsers do not expose cell or Wi-Fi scans to the capture page.
