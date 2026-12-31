# Certificates for customer domains at the edge

**What shipped.** A customer's domain can be served over https by the VPS's nginx without anyone editing a file per customer. Branch `feature/custom-domain-edge`. API counterpart: `GET /api/v1/internal/site-domains/certificates` (edge key) in luranai-api. **Not installed on the server yet** (runbook Step 10).

**Why.** The catch-all refused every name it did not know (`ssl_reject_handshake`). Stage 1 of "own web address" needs certificates issued, renewed and withdrawn by themselves.

**How.** nginx + certbot (HTTP-01, webroot), not Caddy: the VPS already runs both, and no second process has to share ports 80 and 443.

| Piece | What it does |
|---|---|
| `deploy/edge/luran-sites-custom.conf` | the new catch-all. 443: certificate from `/etc/nginx/customer-certs/<SNI>/`, only for a plain lowercase hostname, else `_none` (handshake fails). 80: ACME challenges from `/var/www/luran-acme`, redirect to https, else 444 |
| `deploy/edge/luran-sites-locations.conf` | the location blocks, shared with the sites vhost |
| `deploy/edge/luran-sites-default.conf` | unchanged behaviour; for a host without customer domains. Never install both |
| `deploy/cert-sync.sh` | fetch list, stop serving unlisted names, issue or renew, copy into `customer-certs/` (640 `root:www-data`) |
| `deploy/systemd/luran-cert-sync.{service,timer}` | every 2 minutes |

**Decisions.**

| Decision | Why |
|---|---|
| certbot certificates are always `luran-custom-<hostname>`; only those, and files inside `customer-certs/`, are ever removed | the machine holds other projects' certificates |
| A list that is not a 200 with `{"hostnames": [strings]}`, or is non-empty with no valid name, changes nothing | an API fault must not take sites down |
| Unlisted: stops being served at once; certificate deleted only after 7 days | a wrong or old-restored database can answer with a short list; reissuing everything would hit Let's Encrypt's limits |
| certbot is called only for a name with no certificate or one expiring within 30 days; 10 calls a run; a failure waits an hour | rate limits |
| Certificate and key are checked to match before they are installed | certbot.timer may be mid renewal |
| The catch-all sets no `client_header_timeout`, header buffer, cipher or session setting | on the default server of a shared socket they would apply to the API's vhosts too |
| HSTS (1 year, no `includeSubDomains`) on customer domains | same as the sites vhost |

**Verification.** `bash deploy/cert-sync.test.sh` (stubbed `curl`, `certbot`, `flock`; real `openssl` and `jq`; also a CI step in job `checks`). `deploy/edge-rehearsal.sh` runs the real nginx files on `nginx:1.24-alpine` (the VPS has Ubuntu's 1.24.0): redirect, challenge, per-name certificate, handshake refused for unknown names, sites vhost unchanged; it runs in CI only. **Not verified:** real certbot and Let's Encrypt, systemd, the VPS's own nginx configuration.

**Operate / roll back.** Runbook `docs/runbook/renderer-staging.md`, Step 10 and section 3. Logs: `journalctl -u luran-cert-sync`, `/var/log/nginx/luran-sites-custom.{access,error}.log`. Force a retry now: remove `/var/lib/luran-cert-sync/failed/<hostname>`.

**Follow-ups.** Scanners asking for unknown names write "cannot load certificate" lines to the custom error log (logrotate covers it). Let's Encrypt allows 300 new orders per 3 hours per account and 50 certificates per registered domain per week; fine at today's volume. `certbot.timer` keeps trying to renew an unlisted certificate during its 7 days and may log a failure.
