# Runbook: customer domains and their certificates (STAGING)

Audience: the owner, on the VPS. Background: `docs/sop/site-custom-domain-certificates.md`. Do `docs/runbook/renderer-staging.md` Steps 1 to 6 first. Nothing here touches production: `luran-sites-custom.conf` sends customer domains to `luran_renderer`, which is the **staging** renderer, so everything below points at the staging API.

Commands are exact; replace only `<angle brackets>`. **Never paste a key into a chat, a ticket or a screenshot.**

## 1. The API's settings and the DNS record

The API needs the endpoint `GET /api/v1/internal/site-domains/certificates` deployed, and four settings in `.env.staging.enc`:

| Setting | What it is | Value |
|---|---|---|
| `SITE_DOMAIN_CNAME_TARGET` | the name customers point their CNAME at. Empty = the domain screens answer "unavailable" | `<target>`, a name of ours, e.g. a subdomain of `luranai.com` that is not used by anything else |
| `SITE_DOMAIN_EDGE_IPS` | the edge's addresses, for customers using a root domain (A record) | the VPS public IPv4 |
| `SITE_DOMAIN_ASK_KEYS` | the shared secret of the certificate endpoint (at least 32 characters; up to two, comma separated, while rotating). Empty = the endpoint answers 404 to everyone | generated on your own machine, below |
| `SITE_DOMAIN_TLS_PROBE_ADDRESS` | where the API connects to check that a certificate is being served: this edge, never a customer's server. Empty = a domain never leaves "pending TLS" | `<target>:443` |

**DNS (Cloudflare):** one `A` record for `<target>` to the VPS public IPv4, **DNS only** (grey cloud). No `AAAA` record: the edge listens on IPv4 only.

**Add them (your machine, in the API repo, then the usual env PR):**
```bash
cd <your luranai-api clone>
./scripts/env.sh decrypt staging
grep -c '^SITE_DOMAIN_ASK_KEYS=' .env.staging      # 0: run the next line. 1: a key exists, keep it
printf 'SITE_DOMAIN_ASK_KEYS=%s\n' "$(openssl rand -hex 32)" >> .env.staging     # appends a new key without showing it
nano .env.staging                                  # add the other three settings
./scripts/env.sh encrypt staging && rm .env.staging
```
Merge the PR and wait for the API to redeploy.

## 2. Check the server first. Stop and ask if any answer differs

```bash
command -v jq flock openssl curl timeout || sudo apt install -y jq util-linux openssl curl coreutils
sudo certbot show_account                 # an account must exist (it does if the renderer runbook's Step 4 ran on this machine)
grep -E '^user' /etc/nginx/nginx.conf     # user www-data;   (another user: set Environment=LURAN_CERT_GROUP=<its group> in the service)
ps -u www-data -o pid,user,args           # EVERYTHING listed can read customers' private keys (640 root:www-data). Expect nginx workers only
sudo nginx -T 2>/dev/null | grep -n default_server   # only the two lines of 05-luran-sites-default.conf, or nothing
sudo nginx -T 2>/dev/null | grep -n ssl_protocols    # no vhost that is TLS 1.3 only: the catch-all's "TLSv1.2 TLSv1.3" applies to every vhost on 443
docker port <staging api container>       # the loopback address for LURAN_CERT_API, e.g. 127.0.0.1:8000
docker exec <staging api container> python -c "import socket; socket.create_connection(('<target>', 443), 5); print('the API can reach the edge')"
```

**The internal route, in two steps. Both, in this order:** a 404 alone proves nothing, because an API with no key answers 404 too.
1. The route is on: `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/api/v1/internal/site-domains/certificates` must print **401**. A 404 means the key is not set or the API is old: stop.
2. It is not public, on **every** public API host on this machine (`sudo nginx -T 2>/dev/null | grep -nE 'server_name|proxy_pass'` lists them): `curl -s -o /dev/null -w '%{http_code}\n' https://<public api host>/api/v1/internal/site-domains/certificates` must print **404**. A 401 means it is exposed.

Put this in every public API vhost, whatever step 2 printed (it also covers an API that gets a key later), then `sudo nginx -t && sudo systemctl reload nginx`:
```nginx
location ^~ /api/v1/internal/ { return 404; }
```

## 3. Install

From your Mac, in a clone of luran-sites:
```bash
scp deploy/edge/luran-sites-{locations,staging,custom}.conf deploy/cert-sync.sh deploy/systemd/luran-cert-sync.{service,timer} <user>@<vps>:/tmp/
```
**nginx first** (certbot's challenge needs the new port 80 block):
```bash
sudo cp /etc/nginx/sites-available/luran-sites-staging /root/luran-sites-staging.before-custom-domains
sudo cp /etc/nginx/conf.d/05-luran-sites-default.conf /root/05-luran-sites-default.conf.before-custom-domains   # skip if it was never installed
sudo install -m 644 /tmp/luran-sites-locations.conf /etc/nginx/luran-sites-locations.conf
sudo install -m 644 /tmp/luran-sites-staging.conf   /etc/nginx/sites-available/luran-sites-staging
sudo install -m 644 /tmp/luran-sites-custom.conf    /etc/nginx/sites-available/luran-sites-custom
sudo ln -s /etc/nginx/sites-available/luran-sites-custom /etc/nginx/sites-enabled/luran-sites-custom
sudo rm /etc/nginx/conf.d/05-luran-sites-default.conf        # replaced by the file above; both together refuse to start
sudo nginx -t && sudo systemctl reload nginx                 # nginx -t MUST pass; if not, roll back (section 6) before anything else
```
**Then the sync.** The second command copies the key from the staging env into the sync's own file without showing it:
```bash
sudo install -m 755 /tmp/cert-sync.sh /usr/local/sbin/luran-cert-sync
sudo sh -c 'umask 077; { echo "LURAN_CERT_API=http://127.0.0.1:<port>"; printf "LURAN_EDGE_KEY=%s\n" "$(grep "^SITE_DOMAIN_ASK_KEYS=" /opt/luran-staging/.env | cut -d= -f2- | tr -d "\"\047" | cut -d, -f1)"; } > /etc/luran-cert-sync.env'
sudo chmod 600 /etc/luran-cert-sync.env
sudo install -m 644 /tmp/luran-cert-sync.service /tmp/luran-cert-sync.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start luran-cert-sync.service && sudo journalctl -u luran-cert-sync -n 30 --no-pager    # one run; read it
sudo systemctl enable --now luran-cert-sync.timer
```
Then run the renderer smoke test again (renderer runbook Step 8: the sites vhost must be unchanged) and `curl -sI https://<public api host>/health` (the API still answers with its own certificate).

## 4. When something is wrong

```bash
systemctl status luran-cert-sync.service luran-cert-sync.timer --no-pager   # "failed" = the last run exited non-zero
systemctl list-timers luran-cert-sync.timer --no-pager                      # when it next runs
sudo journalctl -u luran-cert-sync --since '1 hour ago' --no-pager
sudo tail -n 50 /var/log/letsencrypt/letsencrypt.log
sudo tail -n 50 /var/log/nginx/luran-sites-custom.error.log
```

| The log says | Meaning, and what to do |
|---|---|
| `could not fetch the list` / `answered HTTP <code>` / `not the expected JSON` | the API is down or the key is wrong (401). No domain is added or removed; certificates already served are still refreshed |
| `certbot could not get a certificate for <name>` | usually the customer's DNS does not point here yet. Retried hourly. To retry now: `sudo rm /var/lib/luran-cert-sync/failed/<name>` |
| `certbot did not save luran-custom-<name> under its own name` | `/etc/letsencrypt/renewal/luran-custom-<name>.conf` is broken. Fix or delete **that** certificate (`sudo certbot delete --cert-name luran-custom-<name>`, and any `...-0001`), then `sudo rm /var/lib/luran-cert-sync/broken/<name>` |
| `certbot is busy` | certbot's own timer was running. Nothing to do: that name is tried again after 5 minutes, the others on the next run |
| `certificate and key ... do not match` | a renewal was half done. Nothing to do unless it repeats |

## 5. Know

- A new or renewed certificate needs no nginx reload: nginx reads it at the next handshake.
- A domain that leaves the list loses its certificate files within 2 minutes, so **new** TLS handshakes for it fail. This does **not** cut off every visitor at once: connections already open and resumed TLS sessions survive for a while. The site's content stops because the renderer asks the API about the name, not because a file is gone.
- Its certbot certificate is deleted 7 days later; a domain that comes back within the week is served from it.
- At most 10 certificate requests per run, none started more than 90 seconds into a run, each cut off after 2 minutes.

## 6. Roll back

```bash
sudo systemctl disable --now luran-cert-sync.timer
sudo rm /etc/nginx/sites-enabled/luran-sites-custom
sudo install -m 644 /root/05-luran-sites-default.conf.before-custom-domains /etc/nginx/conf.d/05-luran-sites-default.conf   # if there was one
sudo nginx -t && sudo systemctl reload nginx
```
Customer domains then fail at the handshake; our sites domain and the API are unaffected. If the sites vhost misbehaves, copy `/root/luran-sites-staging.before-custom-domains` back over `/etc/nginx/sites-available/luran-sites-staging` and reload. The certificates may stay; to remove one: `sudo certbot delete --cert-name luran-custom-<name>` (**never any other name**: this machine holds other projects' certificates).

## 7. The secure (checkout) address

Buyers type their details on a second address of each shop. **You install nothing for it**: no DNS record, certificate, nginx file or setting of ours. `deploy/edge-rehearsal.sh` (step 1c) proves the first row in CI.

| Address | What covers it |
|---|---|
| `<slug>--secure.staging-sites.luranai.com` | the `*.staging-sites` DNS record, the wildcard certificate and `server_name *.staging-sites.luranai.com`. It is **one** label under the domain; keep it that way, a wildcard covers no more |
| `secure.<customer domain>` | the customer adds the record the dashboard shows; the API then puts `secure.<domain>` in the certificate list and `luran-cert-sync` gets a certificate like for any other name (the catch-all serves it). Until then checkout stays on the first row |

After the API and the renderer are deployed **together**, republish every staging site with a shop: a page published before still carries the old cart and gets "This shop's checkout has moved". Then check with the smoke site:
```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://smoke-live--secure.staging-sites.luranai.com/          # 303 https://smoke-live.staging-sites.luranai.com/
curl -s -o /dev/null -w '%{http_code}\n' https://smoke-live--secure.staging-sites.luranai.com/anything                   # 404
curl -sI https://smoke-live--secure.staging-sites.luranai.com/_luran/checkout | grep -iE '^HTTP|content-security|no-store'  # 503 (no shop on the smoke site) with form-action ... checkout.paystack.com
```
- The certificate list now holds up to one more name per active customer domain. At 10 requests a run, a large first batch takes several runs.
- If the API's env sets `SITE_CHECKOUT_CALLBACK_TEMPLATE`, it must keep `{host}`, or Paystack returns buyers to the wrong address.
