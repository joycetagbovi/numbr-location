# Shared AML country configuration

`aml-countries.json` is the single country-profile source for:

- `android-aml` (Google-free privileged system service)
- `web-telecom-aml` (Number Web SDK + Kamailio / SIP telecom backend)
- `test-kit` (local mock PSAP)

Validate it against `aml-countries.schema.json`.

## Protocol parameters versus endpoints

Each profile separates **standard protocol parameters** from **endpoint addresses**.

Protocol parameters (`protocol`, plus top-level `defaults`) describe ETSI TS 103 625 behaviour:

- AML version and SMS header (`A"ML`)
- HTTPS body format: `form` is the normative Annex B `application/x-www-form-urlencoded` body; `json` is a field-compatible encoding of the same Annex B keys
- location confidence, send offsets (default 0 s, 15 s, 30 s), AML window, and T1
- whether SMS carries a partial IMSI (MCC/MNC plus zeros)

Endpoint addresses (`endpoints`) are **not** protocol constants:

| `endpoints.kind` | Meaning |
| --- | --- |
| `placeholder` | Documented stand-in. Not a live PSAP. Replace before production. |
| `test` | Lab or mock receiver. Loopback HTTP is allowed only here. |
| `production` | Operator-supplied live endpoint. None are shipped in this repository. |

Germany (`MCC 262`, emergency number `112`) and South Africa (`MCC 655`, emergency numbers `112`, `10111`, and `10177`) are realistic country profiles. Their HTTPS URLs use the reserved `example.invalid` host so a misconfigured build cannot send caller location to a guessed address.

## National fallback

Each profile can declare:

- `nationalEndpointResponsive`: `false` when the national `112` AML receiver does not respond
- `fallbackTransports`: `sms` and/or `email`
- `fallbackSmsEnv` / `fallbackEmailEnv`: names of the environment variables that hold the fallback recipients
- `fallbackSmsRecipient` / `fallbackEmailRecipient`: default fallback recipients. South Africa temporarily uses `+27834337276` and `kebba@number.web.za`. Germany and the EU template leave these null.

South Africa sets `nationalEndpointResponsive` to `false`. Dispatch uses SMS and email immediately and does not wait on `112`. Until official South African AML endpoints are available, the temporary defaults are SMS `+27834337276` (local format `0834337276`) and email `kebba@number.web.za`. `AML_ZA_SMS_TO` or `AML_EMERGENCY_SMS_TO`, and `AML_ZA_EMAIL_TO` or `AML_EMERGENCY_EMAIL_TO`, override those defaults.

Germany and the EU template keep `112` as primary and set `fallbackTransports` to `["sms", "email"]`. If the primary HTTPS/`112` attempt times out, refuses the connection, or returns non-2xx, fallback uses `AML_FALLBACK_SMS_TO` and `AML_FALLBACK_EMAIL_TO`.

Germany and the EU template do not store personal contact defaults. No SMTP password or SMS API key is stored in this file.

The generic EU `112` template has an empty `mcc` list. Copy it, set the member state's MCC values, and fill in that country's AML endpoints.

Profile selection uses the **visited network MCC** (roaming) when it is available, otherwise the home SIM MCC. The emergency number must be listed on the selected profile.

## Test profile

Profile `test` is marked test-only. It is not selected by dialing `112`. Its endpoints are:

- Email: `kebba@number.web.za` (`endpoints.emergencyEmail`), overridable with `AML_EMERGENCY_EMAIL_TO`
- SMS: `+27834337276` (`endpoints.smsDestination`), local format `0834337276` (`endpoints.smsLocalFormat`), overridable with `AML_EMERGENCY_SMS_TO`

Germany and the EU template keep `112` as the primary SMS destination. South Africa keeps `112` as the national short code. Because the national `112` AML endpoint does not respond, South Africa temporarily falls back to SMS `+27834337276` and email `kebba@number.web.za`, unless the ZA or emergency environment variables override those defaults. SMTP passwords and SMS API keys are never stored in this file. Profile `test-local` remains the loopback mock PSAP profile.
