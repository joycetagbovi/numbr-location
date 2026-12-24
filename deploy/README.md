# navigate.number.web.za deployment templates (Stage 1, not deployed)

Nothing here has been installed on EC2 i-087cf6fe641902103.

Planned layout on the shared lookup instance:
- system user/group: numbernavigate
- code: /opt/number-navigate-aml (this repo build, npm ci && npm run build)
- env: /etc/number-navigate-aml.env (0600)
- backend: number-navigate-aml.service on 127.0.0.1:3090
- Panacea SMS adapter: number-navigate-sms.service on 127.0.0.1:3091
- nginx: navigate.number.web.za.conf, snippet navigate-proxy-headers.conf in /etc/nginx/snippets/

Before enabling nginx, replace __ORIGIN_VERIFY__ with the value of
/workspace/secrets/navigate_origin_verify (never commit the real value).
Run nginx -t before reload.

Public routes: GET /health, GET /aml/<token>, POST /v1/aml/links/<token>/location,
POST /v1/aml/links/<token>/geolocate. Everything else, including POST /v1/aml/links,
DELETE and /, returns 403.
Note: limit_except ... deny all returns 403 for other methods on allowed paths.

CloudFront E3JRUH62DTALBA uses origin request policy
Managed-AllViewerAndCloudFrontHeaders-2022-06 (33f36d7e-f396-46d9-90e0-52428a34d9dc)
so CloudFront-Viewer-City/Country/Latitude/Longitude reach the origin.
