# Runbook: deploy the sites renderer to STAGING

Audience: Adebayo (owner), and the lead session for the merge and env steps. Nothing here touches production. `SITE_BUILDER_ENABLED` stays `false`.
Steps marked **OWNER** need your hands (DNS, a certificate, the VPS, a GitHub token); the rest the lead does. Commands are exact; replace only `<angle brackets>`.

## 0. What you are building

```
visitor ──https──> nginx on the VPS (the files in deploy/edge/)  ──127.0.0.1:3100──>  luran_staging_renderer  ──http://api:8000──>  luran_staging_api
          *.staging-sites.luranai.com                              (renderer image)      ^                                          (purges the renderer at
                                                                                          └──── http://renderer:3000/api/revalidate ───┘  http://renderer:3000, never via nginx)
```

| Decision | Choice | Why |
|---|---|---|
| Staging sites domain | **`staging-sites.luranai.com`**; tenants at `<slug>.staging-sites.luranai.com`; the bare name is the renderer's own landing page | mirrors `staging-api.luranai.com`; one label under `luranai.com`; leaves the production sites domain free (it is a config value, `SITES_BASE_DOMAIN`, never `beyrictech.com`) |
| DNS records | `A staging-sites` and `A *.staging-sites` to the VPS, **DNS only (grey cloud)** | Cloudflare's free Universal SSL covers `*.luranai.com` only, one level. `*.staging-sites.luranai.com` is two levels, so a proxied record would have no valid certificate (it needs paid Advanced Certificate Manager). Grey cloud also gives nginx the real visitor address in `$remote_addr`, which is what the client-IP rule needs |
| TLS, staging | **one Let's Encrypt wildcard certificate** (`staging-sites.luranai.com` + `*.staging-sites.luranai.com`) by the DNS-01 challenge with the Cloudflare plugin; certbot renews it by itself | a wildcard needs DNS-01; automatic renewal; one cert for every tenant |
| TLS, custom domains (later) | **Cloudflare for SaaS (custom hostnames)** if the sites domain ends up in a Cloudflare zone; otherwise **Caddy with on-demand TLS** behind an `ask` endpoint on the API that answers 200 only for verified domains | a customer CNAMEs `www.shop.ng` to us and nobody edits nginx; certificates are issued per hostname on demand. Not for now: needs the real sites domain and a domain-check endpoint on the API (follow-up) |
| Image | built by `.github/workflows/docker.yml` on every push to `main` and **deployed by digest**: `ghcr.io/innocent98/luran-sites@sha256:<64 hex>`, printed in the `push` job's summary (the tag `sha-<short>` also works) | same registry as the API image. ONE image for every environment: all settings are run-time variables. The digest names the exact bytes that passed the boot test and the edge rehearsal: the build and test job has no registry token, and the separate `push` job (the only one with `packages: write`) pushes that same tested image without running any repository code |
| Network | the renderer is on its **own** network `luran_staging_renderer_link` (`<project>_renderer_link`), shared with the API (alias `api`), the API's `site_worker` (the job that POSTs cache purges to `http://renderer:3000/api/revalidate`) and nothing else (not the default network, where redis and qdrant have no password). Compose creates and owns the link: it is declared in the backend's `docker-compose.prod.yml` on `api` and `site_worker`, so **any** recreate of those two keeps it and nothing has to be re-attached. The deploy script never creates it and refuses any other member. `bash scripts/deploy_renderer_staging.sh --attach-if-exists` in `/opt/luran-staging` is a repair command (an API or worker created before the link was declared, or a renderer still on the old hand-made `luran_staging_renderer_net`), and `--status` proves API -> renderer and site_worker -> renderer | the renderer is the internet-facing part of the stack, so a compromise must not reach the databases |
| Where the compose service lives | `docker-compose.renderer.yml` in the **API repo**, layered on `docker-compose.prod.yml` | the precedent: the WhatsApp sidecar. Staging runs it by `scripts/deploy_renderer_staging.sh`, never by CD (the image comes from another repo) |
| Where the nginx files live | `deploy/edge/` in **this** repo | they are tested in CI against the real image (`deploy/edge-rehearsal.sh`); copy them to the VPS by hand (the VPS has no access to this private repo) |
| Renderer secrets | **no new secret names.** The deploy script derives the renderer's key, purge secret and domain from the API's own `.env` values | the two sides can never drift apart |
| Smoke data | `scripts/seed_staging_renderer_smoke.py` (API repo) creates two sites straight in the database | the builder is off, so nobody can publish a site through the app |

## 1. Config contract (names and purpose only; values are never written down)

**Renderer** (container `luran_staging_renderer`; set by `docker-compose.renderer.yml` and `.env.renderer`). In production mode the process **refuses to start** (exit 1, names the variable, prints no value) if a required one is missing or a placeholder: `src/config/production-env.ts`, tested in `src/config/production-env.test.ts` and in `deploy/image-smoke.sh`.

| Variable | Required | Purpose | Staging value / source |
|---|---|---|---|
| `LURAN_API_BASE` | yes | the API the renderer reads (`/public/sites/*`). Must end `/api/v1`, not loopback | `http://api:8000/api/v1` (compose default) |
| `RENDERER_KEY` | yes, 32+ chars | sent as `X-Renderer-Key`; the API must hold it in `SITE_RENDERER_KEYS` | derived: first entry of `SITE_RENDERER_KEYS` |
| `REVALIDATE_SECRET` | yes, 32+ chars, different from the key | the bearer the API sends to purge the cache | derived: `SITE_RENDERER_REVALIDATE_SECRET` |
| `SITES_DOMAIN` | yes | the sites domain: the bare name is the renderer's own host, `<slug>.<it>` are tenants | derived: `SITES_BASE_DOMAIN` |
| `RENDERER_CLIENT_IP_HEADER` | yes | the ONE header trusted for the visitor's IP | `x-real-ip` (nginx overwrites it) |
| `RENDERER_HOSTS` | yes in compose | extra hostnames that mean "the renderer itself" so the API's purge (`Host: renderer`) is not taken for a tenant | `renderer` |
| `LURAN_WIDGET_ENV`, `LURAN_WIDGET_API_BASE`, `LURAN_WIDGET_ORIGINS` | no | chat widget on tenant sites: stack it talks to, and the origins the page CSP allows (https only) | `staging`, `https://staging-api.luranai.com/api/v1`, cdn + staging-api + chat origins; override with `RENDERER_WIDGET_*` in `.env` |
| `LURAN_WIDGET_SRC`, `LURAN_WIDGET_CHAT_APP_URL` | no | widget script URL / chat app URL, if not the production defaults | unset |
| `PREVIEW_SINGLE_USE` | no (default off) | `1` = a preview token can be exchanged once per renderer process (reloads use the cookie). Enable on staging after the editor's reload paths are checked; production only with one replica. `docs/sop/renderer-preview-hardening.md` | set directly on the renderer; not derived from the API env |
| `PREVIEW_PUBLIC_KEY(S)`, `PREVIEW_FRAME_ANCESTORS` | no (warning) | editor preview iframe: Ed25519 public key and the dashboard origin that may frame it | derived from the API env by `deploy_renderer_staging.sh`: `SITE_PREVIEW_PUBLIC_KEY` -> `PREVIEW_PUBLIC_KEY`, `SITE_PREVIEW_FRAME_ANCESTORS` -> `PREVIEW_FRAME_ANCESTORS`. Both or neither (see Step 9); neither = previews answer "not authorised", published sites unaffected |
| `LURAN_REPORT_URL` | no | "Report this site" page | default `https://luranai.com/report-site` |
| `PORT`, `HOSTNAME`, `NODE_ENV`, `NODE_OPTIONS` | fixed | set by the image / compose | |
| **Refused in production** | | `SITES_SOURCE=disk`, `PREVIEW_ALLOW_UNSIGNED`, `SITES_INSECURE_ORIGIN`, `LURAN_ALLOW_DEMO_WIDGET`, `EDITOR_ENABLED`, `EDITOR_TOKEN`; a `SITES_DOMAIN` of `beyrictech.com` or any subdomain of it | local development only. A laptop can run a production build with `LURAN_LOCAL_VERIFY=1` **and** an explicitly set loopback `SITES_DOMAIN` (`localhost`, `127.0.0.1`, `*.localhost`); an unset `SITES_DOMAIN` does not count, and the boot logs `LOCAL VERIFY MODE ... checks are OFF` when it is used |

**API** (the staging env file `.env.staging.enc`). **Already added** by the lead in the env PR (`luranai-api#290`, merged to `develop`; nothing for you to generate or paste). The four names, for reference:

| Variable | Value | Notes |
|---|---|---|
| `SITES_BASE_DOMAIN` | `staging-sites.luranai.com` | non-secret |
| `SITE_RENDERER_KEYS` | `openssl rand -hex 32` | secret. One value now; during a rotation `new,old` (the API accepts two; the renderer uses the first) |
| `SITE_RENDERER_REVALIDATE_SECRET` | `openssl rand -hex 32` | secret, a DIFFERENT value from the key |
| `SITE_RENDERER_REVALIDATE_URL` | `http://renderer:3000/api/revalidate` | non-secret; over the compose network, not the internet |
| `SITE_BUILDER_ENABLED` | stays `false` | **do not change** |
| editor preview (dashboard wave 2), optional | `SITE_PREVIEW_PRIVATE_KEY` (secret), `SITE_PREVIEW_PUBLIC_KEY`, `SITE_PREVIEW_FRAME_ANCESTORS`, `SITE_PREVIEW_KEY_ID` (default `k1`) | **Step 9**. Not needed for the sites themselves |

The staging stack lives in `/opt/luran-staging` on the VPS (compose project `luran_staging`). Check what it already holds (names only, no values):

```bash
cd /opt/luran-staging
for n in SITES_BASE_DOMAIN SITE_RENDERER_KEYS SITE_RENDERER_REVALIDATE_SECRET SITE_RENDERER_REVALIDATE_URL COMPOSE_PROJECT_NAME; do printf '%-34s' "$n"; grep -qE "^$n=.+" .env && echo set || echo MISSING; done
```

## 2. Order of operations

Do them in this order. Each step says who and how to check it worked.

### Step 1: the PRs, and the three files CD does not copy yet (**OWNER**, from your Mac)
1. luran-sites PR #10 is merged to `main`. Its push built, tested and pushed the image. Check: GitHub → luran-sites → Actions → "Docker Build and Push" green (jobs `build-and-test` then `push`); open the `push` job's **Summary**: it shows the line `ghcr.io/innocent98/luran-sites@sha256:...`. Copy that line: it is what Step 6 deploys.
2. API PRs #289 (`docker-compose.renderer.yml`, deploy script, seed script, check script) and #290 (env) are merged to `develop`. **CD did not copy the new files.** The staging deploy is the workflow `CD - Staging Gate and Deploy`, which GitHub starts with `workflow_run`, and a `workflow_run` workflow always runs the file from the **default branch** (`main`), not from `develop`. The `cd.yml` change that adds the new files to the copy list (and the API re-attach step) therefore takes effect only after `develop` is promoted to `main`. Until then CD copies only the old list (`docker-compose.prod.yml`, `alembic/`, `.env`, `scripts/backup_cron.sh`, ...).

   So copy them by hand. From the **backend repo root** on your Mac, on an up-to-date `develop`:
   ```bash
   scp docker-compose.renderer.yml <user>@<vps>:/opt/luran-staging/
   scp scripts/deploy_renderer_staging.sh scripts/seed_staging_renderer_smoke.py scripts/check_smoke_client_ip.py <user>@<vps>:/opt/luran-staging/scripts/
   ```
   Check on the VPS: `ls -l /opt/luran-staging/docker-compose.renderer.yml /opt/luran-staging/scripts/deploy_renderer_staging.sh /opt/luran-staging/scripts/seed_staging_renderer_smoke.py /opt/luran-staging/scripts/check_smoke_client_ip.py`.

   **No re-attach is needed after a staging deploy any more.** The link is declared by compose on `api` and `site_worker` (backend `docker-compose.prod.yml`), so every recreate, by CD or by hand, keeps both on it. Once, after the compose file and the script reach the VPS (by hand until `develop` is promoted to `main`), run the repair and the check:
   ```bash
   cd /opt/luran-staging && bash scripts/deploy_renderer_staging.sh --attach-if-exists && bash scripts/deploy_renderer_staging.sh --status
   ```
   It joins an API, a `site_worker` or a renderer that is off the link (never restarts anything) and is safe to repeat. `--status` should show `ok` for API -> renderer, site_worker -> renderer and the parts manifest. Backend SOPs: `docs/sop/staging-deploy-automation.md`, `docs/sop/site-worker-renderer-link.md`.

### Step 2: the env values (**done**, nothing to do)
The lead already put the four names of section 1 into `.env.staging.enc` through env PR `luranai-api#290`; the secrets were generated for that PR, and you do not generate or hold them. Merging it to `develop` deployed the API with them. Check on the VPS: the names-only loop in section 1 prints `set` five times (the four names and `COMPOSE_PROJECT_NAME`). If any prints `MISSING`, tell the lead; do not create the values yourself.

### Step 3: DNS (**OWNER**, Cloudflare dashboard)
Cloudflare → `luranai.com` → DNS → Records → Add record, twice:

| Type | Name | IPv4 address | Proxy status | TTL |
|---|---|---|---|---|
| A | `staging-sites` | the VPS public IPv4 (the same as `staging-api`) | **DNS only** (grey cloud) | Auto |
| A | `*.staging-sites` | the same IP | **DNS only** (grey cloud) | Auto |

Check (from your Mac, after a minute): `dig +short staging-sites.luranai.com` and `dig +short anything.staging-sites.luranai.com` both print the VPS IP, not a Cloudflare address.

### Step 4: the certificate (**OWNER**, on the VPS)
1. Cloudflare → My Profile → API Tokens → Create Token → template **Edit zone DNS** → Zone Resources: Include → Specific zone → `luranai.com` → Continue → Create. Copy the token once. It can edit DNS for that one zone only; treat it like a password.
2. On the VPS (`sudo certbot --version` first; if certbot came from `snap`, use `sudo snap install certbot-dns-cloudflare` and `sudo snap set certbot trust-plugin-with-root=ok` instead of apt):
```bash
sudo apt install -y certbot python3-certbot-dns-cloudflare
sudo install -m 600 /dev/null /etc/letsencrypt/cloudflare-staging-sites.ini
sudo nano /etc/letsencrypt/cloudflare-staging-sites.ini      # one line:  dns_cloudflare_api_token = <the token>
sudo certbot certonly --dns-cloudflare --dns-cloudflare-credentials /etc/letsencrypt/cloudflare-staging-sites.ini \
  --dns-cloudflare-propagation-seconds 30 --cert-name staging-sites.luranai.com \
  -d staging-sites.luranai.com -d '*.staging-sites.luranai.com' --dry-run
```
3. If the dry run says "The dry run was successful", run the same command again without `--dry-run`. Then make renewals reload nginx and test them:
```bash
printf '#!/bin/sh\nsystemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh >/dev/null
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
sudo certbot renew --dry-run --cert-name staging-sites.luranai.com
sudo ls /etc/letsencrypt/live/staging-sites.luranai.com/      # fullchain.pem and privkey.pem
```

### Step 5: nginx (**OWNER**, files from the luran-sites repo on your Mac)
```bash
cd <your clone>/luran-sites/deploy/edge
scp luran-sites-http.conf luran-sites-staging.conf luran-sites-proxy.conf luran-sites-locations.conf luran-sites-default.conf <user>@<vps>:/tmp/
ssh <user>@<vps>
sudo nginx -v                                                     # any 1.18 or newer works
sudo ss -ltnp | grep -E ':3100\b' || echo "port 3100 is free"
sudo install -m 644 /tmp/luran-sites-http.conf    /etc/nginx/conf.d/luran-sites-http.conf
sudo install -m 644 /tmp/luran-sites-proxy.conf   /etc/nginx/luran-sites-proxy.conf
sudo install -m 644 /tmp/luran-sites-locations.conf /etc/nginx/luran-sites-locations.conf   # before the vhost: it includes this
sudo install -m 644 /tmp/luran-sites-staging.conf /etc/nginx/sites-available/luran-sites-staging
sudo ln -s /etc/nginx/sites-available/luran-sites-staging /etc/nginx/sites-enabled/luran-sites-staging
sudo nginx -t                                                     # MUST say "test is successful" before the next line
sudo systemctl reload nginx
```
**Catch-all (recommended).** A request whose Host matches no `server_name` goes to the first server block on that port, which on this shared VPS is whichever vhost nginx read first. `luran-sites-default.conf` makes it explicit: unknown https names are refused at the handshake, unknown http names get no reply. Check first, because a second `default_server` makes nginx refuse to start:
```bash
sudo nginx -T 2>/dev/null | grep -n default_server      # nothing printed -> safe to install; a line printed -> an existing catch-all, skip this file
sudo nginx -v                                           # needs 1.19.4 or newer for ssl_reject_handshake
sudo install -m 644 /tmp/luran-sites-default.conf /etc/nginx/conf.d/05-luran-sites-default.conf
sudo nginx -t && sudo systemctl reload nginx            # if it says "duplicate default server": sudo rm /etc/nginx/conf.d/05-luran-sites-default.conf, then nginx -t again
```
**Host exposure check.** The renderer's container can reach services on the VPS that listen on a non-loopback address (through the Docker gateway). Nothing but nginx (80, 443) and ssh should:
```bash
sudo ss -ltnH | awk '$4 !~ /^(127\.|\[::1\])/ {print $4}' | sort -u     # expect only :22, :80, :443 (and anything you know about)
```
Anything else listening on `0.0.0.0` or `[::]` should be bound to `127.0.0.1` or firewalled (`ufw`/`iptables` INPUT rules) before the renderer goes live. A Docker `DOCKER-USER` rule only governs traffic that is forwarded to other hosts and containers, not traffic to the VPS itself; restricting the renderer's outbound traffic that way is a possible later hardening, to be tested on staging first.
If `nginx -t` complains, do not reload: remove the symlink (`sudo rm /etc/nginx/sites-enabled/luran-sites-staging`), run `sudo nginx -t` again, and send me the message. The API's own vhosts are untouched either way. Until Step 6 the sites answer 502, which is expected.

### Step 6: the renderer (**OWNER**, on the VPS)
**Getting the image onto the VPS: use the tarball path, or an expiring token you log out of.** GitHub's fine-grained tokens do not support the container registry, so a pull needs a classic personal access token with the single scope `read:packages`.

*Tarball (no token on the VPS at all; preferred).* From your Mac, with `gh auth refresh -s read:packages` done once:
```bash
gh auth token | docker login ghcr.io -u innocent98 --password-stdin
docker pull ghcr.io/innocent98/luran-sites@sha256:<digest>
docker logout ghcr.io
docker save ghcr.io/innocent98/luran-sites@sha256:<digest> | gzip | ssh <user>@<vps> 'gunzip | docker load'
```
*Pull on the VPS.* GitHub → Settings → Developer settings → Personal access tokens → **Tokens (classic)** → Generate → scope **`read:packages`** only → **Expiration: 7 days**. Then, on the VPS:
```bash
echo '<the token>' | docker login ghcr.io -u innocent98 --password-stdin
docker pull ghcr.io/innocent98/luran-sites@sha256:<digest>
docker logout ghcr.io        # removes the token from ~/.docker/config.json; do this every time
```
Then delete the token in GitHub if you do not need it again.

Deploy by the digest from the push job's summary (the script accepts only `ghcr.io/innocent98/luran-sites@sha256:<64 hex>` or `ghcr.io/innocent98/luran-sites:sha-<7 to 40 hex>`, and refuses anything else, including `latest`):
```bash
cd /opt/luran-staging
bash scripts/deploy_renderer_staging.sh ghcr.io/innocent98/luran-sites@sha256:<64 hex>
```
Each deploy appends a line (time, image, registry digest) to `/opt/luran-staging/.renderer-deploys.log`.
It prints six numbered steps (it checks the private link, which compose owns, and repairs an API, `site_worker` or renderer that is off it) and `DONE: luran_staging_renderer is running ...`. A failed start rolls itself back (or stops, on a first deploy) and prints the renderer's own log, whose first lines name the settings it refused. Check any time: `bash scripts/deploy_renderer_staging.sh --status`.

### Step 7: the smoke sites (**OWNER**, on the VPS)
```bash
cd /opt/luran-staging
docker exec -i luran_staging_api python - < scripts/seed_staging_renderer_smoke.py
```
Prints `smoke-live: published` and `smoke-suspended: suspended` with their URLs. Safe to repeat. It refuses to run unless `ENVIRONMENT` is not production and `SITES_BASE_DOMAIN` is set.

### Step 8: the smoke test (anyone, from your Mac)
```bash
cd <your clone>/luran-sites
export SMOKE_MY_IP="$(curl -4 -s https://checkip.amazonaws.com)"     # your public IPv4, as the VPS sees you. Run this from your Mac, NOT from the VPS
SMOKE_SITES_DOMAIN=staging-sites.luranai.com SMOKE_SSH=<user>@<vps> SMOKE_REQUIRE_STORED_IP=1 deploy/smoke-staging.sh
```
Expected: `RESULT: 22 passed, 0 failed, 0 skipped` (the exact number is printed). The last section (F) is the one that proves the API stored YOUR address and not nginx's, a Docker gateway's or Cloudflare's: it runs `scripts/check_smoke_client_ip.py` inside `luran_staging_api` over ssh, compares keyed hashes, and prints no address. Without `SMOKE_SSH` it prints `SKIP`, and the run does **not** prove the real client address. Run it **once** per change, not in a loop: the form check uses 9 of the 30 posts per visitor address per site per day that the API allows. Before DNS has propagated, point it at the VPS: `SMOKE_CONNECT_TO=":443:<vps-ip>:443 :80:<vps-ip>:80"` (add `SMOKE_INSECURE_TLS=1` only if the certificate is not installed yet).

What each part proves is in the header of `deploy/smoke-staging.sh`. The forged-IP part (D) is the one to read if it fails: it means a header a visitor sent changed who the API thinks they are.

### Step 9: editor preview for the dashboard (optional; lead and owner, after Step 6)
The dashboard's editor shows a draft in an iframe of `https://<slug>.staging-sites.luranai.com/...?preview=1&pt=<token>`. The API signs the token (Ed25519, private key in the API only); the renderer verifies it with the public key and lets only the dashboard's origin frame the page. Nothing here is needed for published sites.
1. **Renderer fix first.** luran-sites PR "PREVIEW_PUBLIC_KEY now verifies tokens that carry a kid" must be merged and its image deployed (Step 6): the API always puts a `kid` in the token, and before the fix the single-key setting only matched kid-less tokens (`unknown_key`, so every preview failed). Check the `push` job built it; deploy the new digest.
2. **Generate the pair** (on a Mac, backend repo, a directory OUTSIDE any git checkout; it prints paths and the key id only, never a key, and refuses to overwrite):
   ```bash
   cd <your backend clone> && poetry run python scripts/gen_site_preview_keypair.py --out-dir ~/luran-preview-keys
   ```
   It writes `site-preview-private.env` (`SITE_PREVIEW_PRIVATE_KEY=...`) and `site-preview-public.env` (`SITE_PREVIEW_PUBLIC_KEY=...`), mode 600, one line each, in the exact format the API and the renderer read.
3. **Lead: add four names to the encrypted staging env** through the env PR (do not paste the lines in chat; append the two files with the env tooling): `SITE_PREVIEW_PRIVATE_KEY`, `SITE_PREVIEW_PUBLIC_KEY`, `SITE_PREVIEW_FRAME_ANCESTORS` (the staging dashboard origin, e.g. `https://app-staging.luranai.com`; several origins separated by spaces; https only, no wildcard, no path), and `SITE_PREVIEW_KEY_ID` only if you passed another `--kid`. Then **delete the two files**.
4. Merge the env PR (the API redeploys; it keeps the renderer link because compose declares it), then redeploy the renderer so it picks the values up: `bash scripts/deploy_renderer_staging.sh ghcr.io/innocent98/luran-sites@sha256:<digest>`.
   The script refuses to start the renderer if only one of the two renderer values is set, if the "public" key is actually a private key, if an origin is not a plain https origin, or if the public key is not the pair of the private key the running API holds (it compares them inside the API container and prints no key). It says `editor preview ON` when it wrote them. With neither set it behaves as before and says `editor preview off`.
5. Check: open the editor in the dashboard; the iframe shows the draft. From a shell, `curl -sI 'https://<slug>.staging-sites.luranai.com/?preview=1&pt=bad'` must not show the draft, and a normal visit to the site must be unchanged. Rotate by generating a new pair and repeating 3 and 4 (tokens live 15 minutes).

### Step 10: customer domains and their certificates (**OWNER**, on the VPS; after Step 6)
Needs the API with `GET /api/v1/internal/site-domains/certificates` deployed and `SITE_DOMAIN_ASK_KEYS` set in its env. Background: `docs/sop/site-custom-domain-certificates.md`.

**Check first. Stop and ask if any answer differs.**
```bash
sudo nginx -T 2>/dev/null | grep -n default_server     # only the two lines of 05-luran-sites-default.conf, or nothing
sudo nginx -T 2>/dev/null | grep -n ssl_protocols      # TLSv1.2 / TLSv1.3 only; no vhost that is TLSv1.3-only (the catch-all's line applies to every vhost on 443)
grep -E '^user' /etc/nginx/nginx.conf                  # user www-data;  (otherwise set LURAN_CERT_GROUP in the service)
sudo certbot show_account                              # an account exists (it does if Step 4 was run on this machine)
command -v jq flock openssl curl || sudo apt install -y jq util-linux openssl curl
curl -s -o /dev/null -w '%{http_code}\n' https://<api host>/api/v1/internal/site-domains/certificates   # MUST be 404: the public API vhost does not serve /api/v1/internal/ (401 means it does)
docker port <api container>                            # the loopback address for LURAN_CERT_API, e.g. 127.0.0.1:8000
```
If the public API answers anything but 404 there, add `location ^~ /api/v1/internal/ { return 404; }` to its vhost first.

**nginx.** From your Mac: `scp deploy/edge/luran-sites-{locations,staging,custom}.conf deploy/cert-sync.sh deploy/systemd/luran-cert-sync.{service,timer} <user>@<vps>:/tmp/`. Then:
```bash
sudo cp /etc/nginx/sites-available/luran-sites-staging /root/luran-sites-staging.before-custom-domains
sudo cp /etc/nginx/conf.d/05-luran-sites-default.conf /root/05-luran-sites-default.conf.before-custom-domains   # skip if it was never installed
sudo install -m 644 /tmp/luran-sites-locations.conf /etc/nginx/luran-sites-locations.conf
sudo install -m 644 /tmp/luran-sites-staging.conf   /etc/nginx/sites-available/luran-sites-staging
sudo install -m 644 /tmp/luran-sites-custom.conf    /etc/nginx/sites-available/luran-sites-custom
sudo ln -s /etc/nginx/sites-available/luran-sites-custom /etc/nginx/sites-enabled/luran-sites-custom
sudo rm -f /etc/nginx/conf.d/05-luran-sites-default.conf        # replaced by the file above; both together refuse to start
sudo nginx -t && sudo systemctl reload nginx                    # nginx -t MUST pass; if not, undo (roll back below) before anything else
```
**The sync.**
```bash
sudo install -m 755 /tmp/cert-sync.sh /usr/local/sbin/luran-cert-sync
sudo install -m 644 /tmp/luran-cert-sync.service /tmp/luran-cert-sync.timer /etc/systemd/system/
sudo install -m 600 /dev/null /etc/luran-cert-sync.env
sudo nano /etc/luran-cert-sync.env       # LURAN_CERT_API=http://127.0.0.1:<port>   and   LURAN_EDGE_KEY=<one of SITE_DOMAIN_ASK_KEYS>
sudo systemctl daemon-reload
sudo systemctl start luran-cert-sync.service && sudo journalctl -u luran-cert-sync -n 30 --no-pager   # one run, read it
sudo systemctl enable --now luran-cert-sync.timer
```
Then run Step 8 again (the sites vhost must be unchanged), and `curl -sI https://<api host>/health` (the API's vhost still answers with its own certificate).

**Know.** A name that leaves the list stops being served within 2 minutes; its certificate is deleted 7 days later. A failed name is retried hourly. At most 10 certificate requests per run. No nginx reload is needed for a new or renewed certificate (nginx reads it at each handshake).

## 3. Roll back (any step, independently)

| Undo | Command |
|---|---|
| a bad renderer image | on the VPS: `bash scripts/deploy_renderer_staging.sh --rollback` (the previous image is recorded in `/opt/luran-staging/.renderer-previous-image`) |
| switch the renderer off | `bash scripts/deploy_renderer_staging.sh --stop` (visitors get 502; the API is unaffected; `docker start luran_staging_renderer` brings it back). The private network `luran_staging_renderer_link` belongs to compose and is removed with the stack (`docker compose down`), not by hand |
| the nginx vhost | `sudo rm /etc/nginx/sites-enabled/luran-sites-staging && sudo nginx -t && sudo systemctl reload nginx` |
| the certificate | `sudo certbot delete --cert-name staging-sites.luranai.com` (after the vhost is removed) |
| customer domains (Step 10) | `sudo systemctl disable --now luran-cert-sync.timer`; `sudo rm /etc/nginx/sites-enabled/luran-sites-custom`; `sudo install -m 644 /root/05-luran-sites-default.conf.before-custom-domains /etc/nginx/conf.d/05-luran-sites-default.conf`; if the sites vhost misbehaves, also copy `/root/luran-sites-staging.before-custom-domains` back over `sites-available/luran-sites-staging`; `sudo nginx -t && sudo systemctl reload nginx`. Customer domains then fail at the handshake; our sites domain and the API are unaffected. The certificates stay; to remove one: `sudo certbot delete --cert-name luran-custom-<hostname>` (never any other name) |
| DNS | delete the two A records in Cloudflare |
| the env values | revert the env PR (the renderer then refuses to start, and the API's purge URL is empty, so purges are skipped) |
| editor preview | remove the two renderer names from the staging env (`SITE_PREVIEW_PUBLIC_KEY`, `SITE_PREVIEW_FRAME_ANCESTORS`) and redeploy the renderer: previews answer "not authorised", published sites unaffected |
| the seed | nothing to undo: two idle sites under a tenant nobody can sign in to. Remove only if you want a clean database |

## 4. Look at it working

```bash
docker logs --since 10m luran_staging_renderer                       # one line at start; warnings for the preview settings are expected
sudo tail -f /var/log/nginx/luran-sites-staging.access.log            # no query strings: a preview link's pt= token is never logged
docker ps --filter name=luran_staging_renderer --format '{{.Status}}'  # (healthy)
docker stats --no-stream luran_staging_renderer                        # limit is 512 MB; expect about 120 to 250 MB
```

## 5. What was verified, and what could not be

| Claim | Status | Evidence |
|---|---|---|
| Image builds, runs as uid 1000 on a read-only filesystem, is healthy, no secret baked in | **verified live (local Docker)** | `deploy/image-smoke.sh`, run in CI on every PR |
| Boots **refuse** with an empty environment and with a placeholder secret, name the variables, print no value | **verified live** | `deploy/image-smoke.sh` steps 1 and 2; unit tests in `src/config/production-env.test.ts` |
| ISR cache writes work on the read-only filesystem (tmpfs owned by uid 1000) | **verified live** | found and fixed by the rehearsal; step 5 of `deploy/edge-rehearsal.sh` fails on any cache write error |
| nginx files are valid, and with them in front of the real image the whole smoke passes (200 / 404 / 410 / 202 / 429, `/api` private, 413, http to https) | **verified live (nginx 1.27, self-signed certificate)** | `deploy/edge-rehearsal.sh` step 1 |
| The API stores the real peer address: exactly one address, equal to the TCP peer nginx saw, never a forged one, never nginx's or the renderer's own. Two control edges **fail** the smoke: one that trusts the inbound header (check D), one that passes its own address (check F, where D still passes) | **verified live** | rehearsal steps 2, 3 and 3b |
| The same check against the real API database on staging | **not verifiable here** | Step 8, section F (`scripts/check_smoke_client_ip.py`; its verdict logic is unit tested in the API repo) |
| An unknown host name gets no certificate and no reply (catch-all) | **verified live (nginx 1.27)** | rehearsal step 1; the VPS's own nginx version and any existing `default_server` are checked in Step 5 |
| The deploy script only accepts a `sha-` tag or `@sha256:` digest of our repository, pins the compose project, never removes the rollback image | **verified against a stub `docker`** | `tests/deploy/test_deploy_renderer_staging.py` (API repo) |
| `X-Luran-*`, `X-Renderer-Key`, `Authorization`, `Forwarded`, `CF-Connecting-IP`, `True-Client-IP` never reach the renderer; `X-Real-IP` and `X-Forwarded-For` are overwritten with the TCP peer; `pt=` is not in the access log | **verified live** | step 4 of the rehearsal |
| Compose renders with limits, loopback-only port, tmpfs, no extra capabilities, and the renderer on the `renderer_net` link only (`luran_staging_renderer_link`) | **verified** (`docker compose config`) | |
| The renderer cannot resolve redis, qdrant or the database | **not verified live** (needs the VPS): by construction it is not on their network; check with `docker exec luran_staging_renderer node -e "require('dns').lookup('redis',e=>console.log(e?'cannot resolve (good)':'RESOLVES'))"` | |
| The deploy script: derives `.env.renderer` (mode 600), refuses wrong project / short keys / moving tags, rolls back an unhealthy start, never starts anything but the renderer, prints no secret | **verified against a stub `docker`** | `tests/deploy/test_deploy_renderer_staging.py` (API repo) |
| The seed sites are served by the real public endpoint as published and as a takedown (410 reason) | **tested in CI** (needs Postgres; not run on the author's machine) | `tests/site_builder/test_staging_smoke_seed.py` |
| Against the **mock** API, not the real one | **not verified live** | the form POST and the 429 shape match the real endpoint's captures; Step 8 on staging is the first run against the real API |
| DNS, Let's Encrypt issuance and renewal, Cloudflare behaviour, GHCR push and pull, the VPS's nginx version and memory headroom | **not verifiable here** | first real run is Steps 3 to 6; each has a check line |
| `docker.yml` on a GitHub runner | **CI on the PR** | |

## 6. Known gaps (also in `docs/checklist/luran-sites.md`)

- **The API's vendored contract does not know the `form` section type yet.** The renderer renders it, but the API's spec gate refuses it, so no generated site can carry a form section until `scripts/sync_site_contract.py` is run in the API repo. The smoke does not need it (a form post needs only the collection).
- One renderer instance only: the data cache and the host gate are per instance (`docs/sop/renderer-hosting-isr-binding.md`).
- Editor preview in staging needs dashboard wave 2 and the preview env names above.
- Custom domains (CNAME) and their certificates: section 0, "TLS, custom domains".
- GitHub Actions in `ci.yml` are still on tags; the new `docker.yml` is pinned to commit SHAs.
- The staging record is DNS-only, so the VPS address is public and there is no Cloudflare DDoS shield on `*.staging-sites`; acceptable for staging, to be decided for production.
