# Certificates for customer domains at the edge

**What shipped.** A customer's domain can be served over https by the VPS's nginx without anyone editing a file per customer. Branch `feature/custom-domain-edge`. API counterpart: `GET /api/v1/internal/site-domains/certificates` (edge key) in luranai-api. **Not installed on the server yet** (`docs/runbook/custom-domains-edge.md`).

**Why.** The catch-all refused every name it did not know (`ssl_reject_handshake`). Stage 1 of "own web address" needs certificates issued, renewed and withdrawn by themselves.

**How.** nginx + certbot (HTTP-01, webroot), not Caddy: the VPS already runs both, and no second process has to share ports 80 and 443.

| Piece | What it does |
|---|---|
| `deploy/edge/luran-sites-custom.conf` | the new catch-all. 443: certificate from `/etc/nginx/customer-certs/<SNI>/`, only for a plain lowercase hostname, else `_none` (handshake fails); a Host that is not a hostname gets 444, a Host other than the SNI name gets 421. 80: ACME challenges from `/var/www/luran-acme`, redirect to https, else 444 |
| `deploy/edge/luran-sites-locations.conf` | the location blocks, shared with the sites vhost |
| `deploy/edge/luran-sites-default.conf` | unchanged behaviour; for a host without customer domains. Never install both |
| `deploy/cert-sync.sh` | fetch list, remove the files of unlisted names, issue or renew, copy into `customer-certs/` (640 `root:www-data`) |
| `deploy/systemd/luran-cert-sync.{service,timer}` | every 2 minutes |

**Decisions.**

| Decision | Why |
|---|---|
| certbot certificates are always `luran-custom-<hostname>`; only those, and files inside `customer-certs/`, are ever removed | the machine holds other projects' certificates |
| A list that is not a 200 with `{"hostnames": [strings]}`, or is non-empty with no valid name, adds and removes no name; copies of names already served are still refreshed, and the run fails | an API fault must not take sites down, and a long one must not let served certificates expire |
| Unlisted: certificate files removed in the same run; certbot certificate deleted only after 7 days | a wrong or old-restored database can answer with a short list; reissuing everything would hit Let's Encrypt's limits |
| certbot is called only for a name with no certificate or one expiring within 30 days; 10 calls a run; a failure waits an hour | rate limits |
| The wait is noted before the call; each call is cut off at 2 minutes; none starts after 90 seconds of a run; "another instance is running" stops the run without blaming the name | a killed or hung run must not retry every 2 minutes, and `certbot.timer` shares the lock |
| certbot succeeding without saving `luran-custom-<name>` (a broken renewal file makes it save `-0001`) fails the run and waits 24 hours | retrying would only make more copies and use up the limits |
| Certificate and key are checked to match before they are installed | certbot.timer may be mid renewal |
| The catch-all sets no `client_header_timeout`, header buffer, cipher or session setting | on the default server of a shared socket they would apply to the API's vhosts too |
| HSTS for one day, no `includeSubDomains`, on customer domains | a customer who leaves must not be locked out of plain http for a year |
| No random-sleep flag for certbot | the non-interactive random delay is in `certbot renew` only; `certonly` has none |

**Verification.** `bash deploy/cert-sync.test.sh` (stubbed `curl`, `certbot`, `flock`; real `openssl` and `jq`; also a CI step in job `checks`). `deploy/edge-rehearsal.sh` runs the real nginx files on `nginx:1.24-alpine` (the VPS has Ubuntu's 1.24.0): redirect, challenge, per-name certificate, handshake refused for unknown names, 421/444 for a wrong Host, files removed and restored without a reload, sites vhost unchanged; it runs in CI only. **Not verified:** real certbot and Let's Encrypt, systemd, the VPS's own nginx configuration.

**Operate / roll back.** Runbook `docs/runbook/custom-domains-edge.md`. Logs: `journalctl -u luran-cert-sync`, `/var/log/nginx/luran-sites-custom.{access,error}.log`. Force a retry now: remove `/var/lib/luran-cert-sync/failed/<hostname>` (or `broken/<hostname>`). Removing files does not cut off open connections or resumed TLS sessions; content stops because the renderer asks the API.

**Follow-ups.** Scanners asking for unknown names write "cannot load certificate" lines to the custom error log (logrotate covers it). Let's Encrypt allows 300 new orders per 3 hours per account and 50 certificates per registered domain per week; fine at today's volume. `certbot.timer` keeps trying to renew an unlisted certificate during its 7 days and may log a failure.
