#!/usr/bin/env bash
# Full dress rehearsal of the staging edge, on one machine, with no DNS, no certificate authority and no VPS:
#
#   curl (deploy/smoke-staging.sh)  ->  nginx (the REAL deploy/edge/*.conf)  ->  the REAL renderer image  ->  mock Luran API
#
# It proves the claims the runbook makes about the edge, against the very files that get installed:
#   - the whole staging smoke passes (published site, 404, suspended, form post, forged-IP check, private /api, 413, http->https);
#   - the client IP the API saw for every stored form entry is ONE real address, never one of the forged ones;
#   - CONTROL EXPERIMENT: with an edge that trusts the inbound X-Real-IP, the same smoke FAILS the forged-IP check, so a pass above
#     is not vacuous;
#   - the secure address (<slug>--secure.<domain>) goes through the sites vhost: the checkout page with its headers, and no tenant path;
#   - an order tracking link (/_luran/order?t=) becomes a cookie and a clean address, and its token is in no log, also when the
#     renderer is down;
#   - signing in by emailed link works through the edge, and neither the link's token nor the session is in any log, also when the
#     renderer is down;
#   - inbound X-Luran-* / X-Renderer-Key never reach the renderer (a tiny echo upstream behind the same proxy include records them);
#   - customer domains (luran-sites-custom.conf, the catch-all): a name with a certificate in customer-certs/ is served over TLS and
#     reaches the renderer with that Host, plain http goes to https, the ACME challenge is answered, any other name gets nothing;
#   - the older catch-all (luran-sites-default.conf, for a host without customer domains) still refuses every unknown name.
#
#   deploy/edge-rehearsal.sh luran-sites:local        (needs docker, node + npm ci, openssl, curl; one image, one nginx, a mock)
# Used by CI (.github/workflows/docker.yml, job "edge"). Port use: 127.0.0.1 8443, 8080 and the mock on 4010 (override with REH_*).
set -euo pipefail

IMAGE="${1:?usage: edge-rehearsal.sh <renderer image>}"
NGINX_IMAGE="${NGINX_IMAGE:-nginx:1.24-alpine}"   # the version on the VPS (Ubuntu nginx 1.24.0)
DOMAIN="staging-sites.luranai.com"
TLS_PORT="${REH_TLS_PORT:-8443}"; HTTP_PORT="${REH_HTTP_PORT:-8080}"; MOCK_PORT="${REH_MOCK_PORT:-4010}"
ID="$$"; NET="luran-reh-$ID"; WORK="$(mktemp -d)"
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/.." && pwd)"
MOCK_PID=""
cleanup() {
  docker rm -f "luran-reh-nginx-$ID" "luran-reh-bad-$ID" "luran-reh-own-$ID" "luran-reh-echo-$ID" "luran-reh-renderer-$ID" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  # the mock runs under npx/tsx, so stop its whole process group, not just the subshell
  [ -n "$MOCK_PID" ] && { pkill -P "$MOCK_PID" 2>/dev/null || true; kill "$MOCK_PID" 2>/dev/null || true; pkill -f "edge-rehearsal-mock.ts" 2>/dev/null || true; }
  rm -rf "$WORK"
}
trap cleanup EXIT
fail() { echo "REHEARSAL FAIL: $*" >&2; docker logs "luran-reh-renderer-$ID" 2>&1 | tail -15 >&2 || true; exit 1; }

RKEY="$(openssl rand -hex 32)"; RSECRET="$(openssl rand -hex 32)"

echo "== setup: self-signed certificate for $DOMAIN and *.$DOMAIN, mock API, renderer, nginx"
mkdir -p "$WORK/le"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$DOMAIN" \
  -addext "subjectAltName=DNS:$DOMAIN,DNS:*.$DOMAIN" -keyout "$WORK/le/privkey.pem" -out "$WORK/le/fullchain.pem" 2>/dev/null
# nginx runs as an unprivileged worker but reads the key as root at start; the files only need to be readable inside the container.
chmod 644 "$WORK/le/privkey.pem"

# Customer domains, laid out as deploy/cert-sync.sh leaves them. nginx picks these by SNI and its WORKER reads them at each handshake
# (user `nginx` in this image, www-data on the VPS), so they must be world readable here; on the VPS they are 640 root:www-data.
# under_score.test has files but is not a plain hostname: the map in luran-sites-custom.conf must never turn it into a path.
for n in www.shop.test under_score.test; do
  mkdir -p "$WORK/customer-certs/$n"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$n" -addext "subjectAltName=DNS:$n" \
    -keyout "$WORK/customer-certs/$n/privkey.pem" -out "$WORK/customer-certs/$n/fullchain.pem" 2>/dev/null
done
mkdir -p "$WORK/acme/.well-known/acme-challenge"
echo "rehearsal-challenge-answer" > "$WORK/acme/.well-known/acme-challenge/rehearsal-token"
chmod -R u=rwX,go=rX "$WORK/customer-certs" "$WORK/acme"

# The renderer container reaches the mock on the host; nginx reaches the renderer by name on a private network, like compose does.
docker network create "$NET" >/dev/null
(cd "$ROOT" && MOCK_RENDERER_KEY="$RKEY" SITES_DOMAIN="$DOMAIN" MOCK_API_PORT="$MOCK_PORT" REHEARSAL_DIR="$WORK/mock" npx tsx deploy/edge-rehearsal-mock.ts > "$WORK/mock.log" 2>&1) &
MOCK_PID=$!
for _ in $(seq 1 40); do grep -q "rehearsal mock API" "$WORK/mock.log" 2>/dev/null && break; sleep 0.5; done
grep -q "rehearsal mock API" "$WORK/mock.log" || { cat "$WORK/mock.log"; fail "mock API did not start"; }

docker run -d --name "luran-reh-renderer-$ID" --network "$NET" --network-alias renderer --add-host host.docker.internal:host-gateway \
  --read-only --tmpfs /tmp --tmpfs /app/.next/cache:uid=1000,gid=1000,size=128m --tmpfs /app/.next/server/route-cache:uid=1000,gid=1000,size=64m --cap-drop ALL --security-opt no-new-privileges:true \
  -e LURAN_API_BASE="http://host.docker.internal:$MOCK_PORT/api/v1" -e RENDERER_KEY="$RKEY" -e REVALIDATE_SECRET="$RSECRET" \
  -e SITES_DOMAIN="$DOMAIN" -e RENDERER_HOSTS=renderer -e RENDERER_CLIENT_IP_HEADER=x-real-ip "$IMAGE" >/dev/null
for _ in $(seq 1 45); do
  [ "$(docker inspect --format '{{.State.Health.Status}}' "luran-reh-renderer-$ID")" = "healthy" ] && break
  [ "$(docker inspect --format '{{.State.Running}}' "luran-reh-renderer-$ID")" = "true" ] || fail "renderer exited"
  sleep 2
done
[ "$(docker inspect --format '{{.State.Health.Status}}' "luran-reh-renderer-$ID")" = "healthy" ] || fail "renderer not healthy"

# nginx.conf fragments exactly as installed on the VPS, except the upstream (loopback on the VPS, the container name here) and the cert path content.
mkdir -p "$WORK/nginx"
sed 's#server 127.0.0.1:3100;#server renderer:3000;#' "$ROOT/deploy/edge/luran-sites-http.conf" > "$WORK/nginx/00-http.conf"
cp "$ROOT/deploy/edge/luran-sites-staging.conf" "$WORK/nginx/10-staging.conf"
# The catch-all is one of two files (never both). It must be read after 00-http.conf, whose log format the custom one uses.
cp "$ROOT/deploy/edge/luran-sites-custom.conf" "$WORK/nginx/catch-all.conf"
: > "$WORK/nginx/default.conf"
MOUNTS=(
  -v "$WORK/nginx/00-http.conf:/etc/nginx/conf.d/00-http.conf:ro"
  -v "$WORK/nginx/10-staging.conf:/etc/nginx/conf.d/10-staging.conf:ro"
  -v "$WORK/nginx/catch-all.conf:/etc/nginx/conf.d/20-catch-all.conf:ro"
  -v "$WORK/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro"
  -v "$ROOT/deploy/edge/luran-sites-locations.conf:/etc/nginx/luran-sites-locations.conf:ro"
  -v "$WORK/le:/etc/letsencrypt/live/$DOMAIN:ro"
  -v "$WORK/customer-certs:/etc/nginx/customer-certs:ro"
  -v "$WORK/acme:/var/www/luran-acme:ro"
)
start_nginx() { # start_nginx <name> <proxy include file>
  docker rm -f "$1" >/dev/null 2>&1 || true
  docker run -d --name "$1" --network "$NET" -p "127.0.0.1:$TLS_PORT:443" -p "127.0.0.1:$HTTP_PORT:80" \
    "${MOUNTS[@]}" -v "$2:/etc/nginx/luran-sites-proxy.conf:ro" "$NGINX_IMAGE" >/dev/null
  for _ in $(seq 1 20); do curl -sk -o /dev/null --connect-to "$DOMAIN:443:127.0.0.1:$TLS_PORT" "https://$DOMAIN/" 2>/dev/null && return 0; sleep 0.5; done
  docker logs "$1" 2>&1 | tail -20 >&2; fail "nginx did not come up"
}
check_config() { # nginx -t of the files as they are mounted now
  docker run --rm "${MOUNTS[@]}" -v "$ROOT/deploy/edge/luran-sites-proxy.conf:/etc/nginx/luran-sites-proxy.conf:ro" \
    --network "$NET" --add-host renderer:127.0.0.1 --add-host echo:127.0.0.1 "$NGINX_IMAGE" nginx -t > "$WORK/nginx-t.out" 2>&1 \
    || { cat "$WORK/nginx-t.out"; fail "nginx -t rejected the edge files"; }
}
# https for this name must fail at the TLS handshake (curl 35), not merely fail.
refused_at_handshake() {
  local rc=0
  curl -sk -o /dev/null --max-time 5 --connect-to "$1:443:127.0.0.1:$TLS_PORT" "https://$1/" 2>/dev/null || rc=$?
  [ "$rc" = "35" ] || fail "https for $1: expected the handshake to be refused (curl 35), got curl exit $rc"
}
# plain http with no reply at all (nginx 444): curl 52.
empty_reply_http() { # empty_reply_http <Host header>
  local rc=0
  curl -s -o /dev/null --max-time 5 -H "Host: $1" "http://127.0.0.1:$HTTP_PORT/" 2>/dev/null || rc=$?
  [ "$rc" = "52" ] || fail "plain http for Host $1: expected an empty reply (curl 52), got curl exit $rc"
}
# The status nginx answers for an SNI name with another Host header (HTTP/1.1, so the Host header is what nginx reads).
status_for() { # status_for <SNI name> <Host header>
  curl -sk --http1.1 -o /dev/null -w '%{http_code}' --max-time 5 --connect-to "$1:443:127.0.0.1:$TLS_PORT" -H "Host: $2" "https://$1/" 2>/dev/null || true
}
# 444 over TLS: no status at all. curl says 52, or 56 where the connection closes without a TLS goodbye.
no_reply_for() { # no_reply_for <SNI name> <Host header>
  local rc=0 code
  code="$(curl -sk --http1.1 -o /dev/null -w '%{http_code}' --max-time 5 --connect-to "$1:443:127.0.0.1:$TLS_PORT" -H "Host: $2" "https://$1/" 2>/dev/null)" || rc=$?
  case "$code $rc" in
    "000 52"|"000 56") ;;
    *) fail "SNI $1 with Host $2: expected no reply, got status $code, curl exit $rc" ;;
  esac
}
served_cn() { # the subject of the certificate served for an SNI name
  echo | openssl s_client -connect "127.0.0.1:$TLS_PORT" -servername "$1" 2>/dev/null | openssl x509 -noout -subject -nameopt RFC2253 2>/dev/null | sed 's/^subject= *//' || true
}
check_config
tail -2 "$WORK/nginx-t.out"

# The address nginx sees as its TCP peer when this script curls the published port is the gateway of the rehearsal network: that is
# the "visitor". The stack's own addresses (nginx, renderer, ...) must never be what the API stores.
peer_ip() { docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' "$NET"; }
stack_ips() { docker network inspect --format '{{range .Containers}}{{.IPv4Address}} {{end}}' "$NET" | sed 's#/[0-9]*##g'; }
smoke() {
  SMOKE_MY_IP="$(peer_ip)" REH_EDGE_IPS="$(stack_ips)" MOCK_PORT="$MOCK_PORT" SMOKE_REQUIRE_STORED_IP=1 \
    SMOKE_STORED_IP_CHECK="node $HERE/edge-rehearsal-check-ip.mjs" \
    SMOKE_SITES_DOMAIN="$DOMAIN" SMOKE_INSECURE_TLS=1 SMOKE_CONNECT_TO=":443:127.0.0.1:$TLS_PORT :80:127.0.0.1:$HTTP_PORT" "$HERE/smoke-staging.sh"
}
reset_mock() { curl -s -X POST "http://127.0.0.1:$MOCK_PORT/__mock/reset-limits" >/dev/null; curl -s -X POST "http://127.0.0.1:$MOCK_PORT/__mock/reset-entries" >/dev/null; }

echo; echo "== 1. the real edge files: the full staging smoke must pass"
start_nginx "luran-reh-nginx-$ID" "$ROOT/deploy/edge/luran-sites-proxy.conf"
smoke || fail "the staging smoke failed against the real edge files"
echo; echo "== 1b. customer domains: the catch-all serves the names it holds a certificate for, and no other"
refused_at_handshake nobody.test
refused_at_handshake under_score.test   # files exist, but the name is not a plain hostname
rc=0; curl -sk -o /dev/null --max-time 5 "https://127.0.0.1:$TLS_PORT/" 2>/dev/null || rc=$?
[ "$rc" = "35" ] || fail "https without SNI: expected the handshake to be refused (curl 35), got curl exit $rc"
echo "ok: no certificate, no handshake (unknown name, odd name, no SNI)"
[ "$(served_cn www.shop.test)" = "CN=www.shop.test" ] || fail "SNI www.shop.test was served '$(served_cn www.shop.test)'"
[ "$(served_cn "$DOMAIN")" = "CN=$DOMAIN" ] || fail "the sites vhost no longer serves its own certificate: '$(served_cn "$DOMAIN")'"
[ "$(served_cn "shop.$DOMAIN")" = "CN=$DOMAIN" ] || fail "a tenant of the sites domain did not get the wildcard: '$(served_cn "shop.$DOMAIN")'"
echo "ok: each name gets its own certificate"
redirect="$(curl -s -o /dev/null --max-time 5 -w '%{http_code} %{redirect_url}' -H 'Host: www.shop.test' "http://127.0.0.1:$HTTP_PORT/a/b?c=1" || true)"
[ "$redirect" = "301 https://www.shop.test/a/b?c=1" ] || fail "plain http for a customer domain answered '$redirect'"
answer="$(curl -s --max-time 5 -H 'Host: www.shop.test' "http://127.0.0.1:$HTTP_PORT/.well-known/acme-challenge/rehearsal-token" || true)"
[ "$answer" = "rehearsal-challenge-answer" ] || fail "the ACME challenge was not served: '$answer'"
empty_reply_http localhost
empty_reply_http under_score.test
echo "ok: http goes to https, the challenge is served, an unusable name gets no reply"

echo; echo "== 1c. the secure address: <slug>--secure.$DOMAIN is under the wildcard, serves Luran's checkout page and nothing of the tenant's"
SECURE_HOST="store-fashion--secure.$DOMAIN"
# --cacert, not -k: the wildcard certificate has to cover this name.
secure_curl() { curl -sS --max-time 15 --cacert "$WORK/le/fullchain.pem" --connect-to "$SECURE_HOST:443:127.0.0.1:$TLS_PORT" "$@"; }
code="$(secure_curl -D "$WORK/secure.raw" -o "$WORK/secure.html" -w '%{http_code}' "https://$SECURE_HOST/_luran/checkout?items=off_agbada:1" || true)"
[ "$code" = "200" ] || fail "the checkout page on $SECURE_HOST answered '$code'"
tr -d '\r' < "$WORK/secure.raw" > "$WORK/secure.headers"
for header in \
  "content-security-policy: default-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src https://res.cloudinary.com https://images.unsplash.com https://cdn.pixabay.com; form-action 'self' https://checkout.paystack.com; base-uri 'none'; frame-ancestors 'none'" \
  "cross-origin-opener-policy: same-origin" \
  "referrer-policy: no-referrer" \
  "cache-control: no-store" \
  "x-content-type-options: nosniff" \
  "x-robots-tag: noindex" \
  "strict-transport-security: max-age=31536000"; do
  grep -qixF "$header" "$WORK/secure.headers" || { cat "$WORK/secure.headers" >&2; fail "the checkout page is missing the header: $header"; }
done
grep -qi '^set-cookie: __Host-luran_csrf=' "$WORK/secure.headers" || fail "the checkout page set no __Host- token cookie"
grep -qF '<form method="post" action="/_luran/checkout">' "$WORK/secure.html" || fail "the checkout page has no form"
if grep -qi '<script' "$WORK/secure.html"; then fail "there is a script on the secure address"; fi
got="$(secure_curl -o /dev/null -w '%{http_code} %{redirect_url}' "https://$SECURE_HOST/" || true)"
[ "$got" = "303 https://store-fashion.$DOMAIN/" ] || fail "/ on the secure address answered '$got', expected a 303 to the shop"
# (GETs only: the smoke above has used up the form rate limit, which would answer 429 before the renderer is asked)
for tenant in /hello /shop /_luran/data/products /_luran/widget.js /_luran/forms/enquiry/start /assets/x.png /_next/static/x.js; do
  got="$(secure_curl -o /dev/null -w '%{http_code}' "https://$SECURE_HOST$tenant" || true)"
  [ "$got" = "404" ] || fail "$tenant on the secure address answered $got, expected 404"
done
echo "ok: $SECURE_HOST has the checkout page under the secure headers, / goes to the shop, tenant paths are 404"

echo; echo "== 1d. the order tracking link: swapped for a cookie, the order shown, the token in no log"
mock_post() { curl -sS --max-time 10 -H 'content-type: application/json' --data "$2" "${@:3}" "http://127.0.0.1:$MOCK_PORT$1"; }
reference="$(mock_post "/api/v1/public/sites/$SECURE_HOST/checkout" '{"items":[{"offering_id":"off_agbada","qty":1}],"buyer":{"name":"Rehearsal","phone":"08000000000","email":"buyer@example.test"}}' \
  -H "x-renderer-key: $RKEY" -H 'x-luran-client-ip: 203.0.113.9' | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).reference)')"
TOKEN="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
mock_post /__mock/order "{\"reference\":\"$reference\",\"status\":\"paid\"}" >/dev/null
mock_post /__mock/order-link "{\"reference\":\"$reference\",\"token\":\"$TOKEN\"}" >/dev/null
code="$(secure_curl -D "$WORK/order.raw" -o /dev/null -w '%{http_code}' "https://$SECURE_HOST/_luran/order?t=$TOKEN" || true)"
[ "$code" = "303" ] || fail "the tracking link answered '$code', expected a 303"
tr -d '\r' < "$WORK/order.raw" > "$WORK/order.headers"
for header in \
  "location: /_luran/order" \
  "set-cookie: __Host-luran_order=$TOKEN; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax" \
  "referrer-policy: no-referrer" \
  "cache-control: no-store"; do
  grep -qixF "$header" "$WORK/order.headers" || { sed "s/$TOKEN/<token>/g" "$WORK/order.headers" >&2; fail "the tracking link's answer is missing: ${header%%=*}"; }
done
code="$(secure_curl -H "cookie: __Host-luran_order=$TOKEN" -o "$WORK/order.html" -w '%{http_code}' "https://$SECURE_HOST/_luran/order" || true)"
[ "$code" = "200" ] || fail "the tracking page answered '$code'"
grep -qF "Reference: $reference" "$WORK/order.html" || fail "the tracking page does not show the order"
if grep -qi '<script' "$WORK/order.html" || grep -qF -e "$TOKEN" "$WORK/order.html"; then fail "a script or the token is in the tracking page"; fi
got="$(curl -sk -o /dev/null -w '%{http_code}' --connect-to ":443:127.0.0.1:$TLS_PORT" "https://store-fashion.$DOMAIN/_luran/order?t=$TOKEN" || true)"
[ "$got" = "404" ] || fail "the public host answered $got for the tracking path, expected 404"
# The same link with a slash on the end: another location would log it, so it is checked here and with the renderer down.
secure_curl -o /dev/null "https://$SECURE_HOST/_luran/order/?t=$TOKEN" || true
# (read into files first: with pipefail, `docker exec | grep -q` can report a match as a failure and so pass)
docker exec "luran-reh-nginx-$ID" cat /var/log/nginx/luran-sites-staging.access.log > "$WORK/order-access.log"
docker exec "luran-reh-nginx-$ID" cat /var/log/nginx/luran-sites-staging.error.log /var/log/nginx/luran-sites-order.error.log > "$WORK/order-error.log"
docker logs "luran-reh-nginx-$ID" > "$WORK/order-nginx.log" 2>&1
docker logs "luran-reh-renderer-$ID" > "$WORK/order-renderer.log" 2>&1
for seen_path in /_luran/order /_luran/order/; do
  grep -qF "\"GET $seen_path\"" "$WORK/order-access.log" || fail "GET $seen_path is not in the access log: the token check below would prove nothing"
done
for log in order-access order-error order-nginx order-renderer; do
  if grep -qF -e "$TOKEN" "$WORK/$log.log"; then fail "the tracking token is in $log.log"; fi
done
# The renderer is unreachable: nginx writes an error line with the whole request. Not for this path. The control request shows it would.
sed 's#server 127.0.0.1:3100;#server renderer:9;#' "$ROOT/deploy/edge/luran-sites-http.conf" > "$WORK/nginx/00-http.conf"
start_nginx "luran-reh-nginx-$ID" "$ROOT/deploy/edge/luran-sites-proxy.conf"
for link_path in /_luran/order /_luran/order/; do
  got="$(secure_curl -o /dev/null -w '%{http_code}' "https://$SECURE_HOST$link_path?t=$TOKEN" || true)"
  [ "$got" = "502" ] || fail "with no renderer $link_path answered $got, expected 502"
done
secure_curl -o /dev/null "https://$SECURE_HOST/control?marker=REHEARSAL-CONTROL" || true
docker exec "luran-reh-nginx-$ID" sh -c 'cat /var/log/nginx/luran-sites-staging.error.log /var/log/nginx/luran-sites-order.error.log' > "$WORK/order-down.log"
grep -qF 'REHEARSAL-CONTROL' "$WORK/order-down.log" || fail "the control request left no error line with its query: the check below would prove nothing"
if grep -qF -e "$TOKEN" "$WORK/order-down.log"; then fail "the tracking token reached nginx's error log"; fi
sed 's#server 127.0.0.1:3100;#server renderer:3000;#' "$ROOT/deploy/edge/luran-sites-http.conf" > "$WORK/nginx/00-http.conf"
start_nginx "luran-reh-nginx-$ID" "$ROOT/deploy/edge/luran-sites-proxy.conf"
echo "ok: the link became a cookie and a clean address, the order was shown, and no log holds the token"

echo; echo "== 1e. buyer sign-in: ask for a link, open it, confirm; the token and the session are in no log"
JAR="$WORK/signin.jar"
EMAIL="rehearsal-buyer@example.test"
browse() { secure_curl -c "$JAR" -b "$JAR" "$@"; }
hidden() { sed -n "s/.*<input type=\"hidden\" name=\"$1\" value=\"\([^\"]*\)\">.*/\1/p" "$2" | head -1; }
browse -o "$WORK/signin.html" "https://$SECURE_HOST/_luran/sign-in"
code="$(browse -o "$WORK/signin-sent.html" -w '%{http_code}' --data-urlencode "email=$EMAIL" --data-urlencode "csrf=$(hidden csrf "$WORK/signin.html")" "https://$SECURE_HOST/_luran/sign-in" || true)"
[ "$code" = "200" ] || fail "asking for a sign-in link answered '$code'"
grep -qF "Check your email" "$WORK/signin-sent.html" || fail "asking for a link did not say to check the email"
LINK="$(curl -sS --max-time 10 "http://127.0.0.1:$MOCK_PORT/__mock/mail" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).at(-1).token)')"
code="$(browse -D "$WORK/link.raw" -o /dev/null -w '%{http_code}' "https://$SECURE_HOST/_luran/sign-in/confirm?t=$LINK" || true)"
[ "$code" = "303" ] || fail "the sign-in link answered '$code', expected a 303"
tr -d '\r' < "$WORK/link.raw" > "$WORK/link.headers"
for header in \
  "location: /_luran/sign-in/confirm" \
  "set-cookie: __Host-luran_link=$LINK; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax" \
  "referrer-policy: no-referrer" \
  "cache-control: no-store"; do
  grep -qixF "$header" "$WORK/link.headers" || { sed "s/$LINK/<token>/g" "$WORK/link.headers" >&2; fail "the sign-in link's answer is missing: ${header%%=*}"; }
done
browse -o "$WORK/confirm.html" "https://$SECURE_HOST/_luran/sign-in/confirm"
grep -qF "Sign in as $EMAIL?" "$WORK/confirm.html" || fail "the confirm page does not name the address"
if grep -qF -e "$LINK" "$WORK/confirm.html"; then fail "the sign-in token is written into the confirm page"; fi
got="$(browse -o /dev/null -w '%{http_code} %{redirect_url}' --data-urlencode "csrf=$(hidden csrf "$WORK/confirm.html")" --data-urlencode "link=$(hidden link "$WORK/confirm.html")" "https://$SECURE_HOST/_luran/sign-in/confirm" || true)"
[ "$got" = "303 https://$SECURE_HOST/_luran/account" ] || fail "confirming answered '$got', expected a 303 to the account page"
SESSION="$(awk '$6 == "__Host-luran_session" { print $7 }' "$JAR")"
[ "${#SESSION}" = "43" ] || fail "confirming left no session cookie"
code="$(browse -o "$WORK/account.html" -w '%{http_code}' "https://$SECURE_HOST/_luran/account" || true)"
[ "$code" = "200" ] || fail "the account page answered '$code' to the signed-in browser"
grep -qF "Signed in as <strong>$EMAIL</strong>" "$WORK/account.html" || fail "the account page does not name the signed-in address"
got="$(curl -sk -o /dev/null -w '%{http_code}' --connect-to ":443:127.0.0.1:$TLS_PORT" "https://store-fashion.$DOMAIN/_luran/sign-in/confirm?t=$LINK" || true)"
[ "$got" = "404" ] || fail "the public host answered $got for the sign-in path, expected 404"
secure_curl -o /dev/null "https://$SECURE_HOST/_luran/sign-in/confirm/?t=$LINK" || true
docker exec "luran-reh-nginx-$ID" cat /var/log/nginx/luran-sites-staging.access.log > "$WORK/signin-access.log"
docker exec "luran-reh-nginx-$ID" sh -c 'cat /var/log/nginx/luran-sites-staging.error.log /var/log/nginx/luran-sites-sign-in.error.log' > "$WORK/signin-error.log"
docker logs "luran-reh-nginx-$ID" > "$WORK/signin-nginx.log" 2>&1
docker logs "luran-reh-renderer-$ID" > "$WORK/signin-renderer.log" 2>&1
grep -qF '"GET /_luran/sign-in/confirm"' "$WORK/signin-access.log" || fail "the sign-in link is not in the access log: the token check below would prove nothing"
for log in signin-access signin-error signin-nginx signin-renderer; do
  if grep -qF -e "$LINK" -e "$SESSION" -e "$EMAIL" "$WORK/$log.log"; then fail "a sign-in token, a session or the address is in $log.log"; fi
done
# The renderer is stopped (as in 1d): nginx writes an error line with the whole request, but not for the sign-in paths.
sed 's#server 127.0.0.1:3100;#server renderer:9;#' "$ROOT/deploy/edge/luran-sites-http.conf" > "$WORK/nginx/00-http.conf"
start_nginx "luran-reh-nginx-$ID" "$ROOT/deploy/edge/luran-sites-proxy.conf"
for link_path in /_luran/sign-in/confirm /_luran/sign-in/confirm/ /_luran/sign-in; do
  got="$(secure_curl -o /dev/null -w '%{http_code}' -H "cookie: __Host-luran_session=$SESSION" "https://$SECURE_HOST$link_path?t=$LINK" || true)"
  [ "$got" = "502" ] || fail "with no renderer $link_path answered $got, expected 502"
done
secure_curl -o /dev/null "https://$SECURE_HOST/control?marker=SIGNIN-CONTROL" || true
docker exec "luran-reh-nginx-$ID" sh -c 'cat /var/log/nginx/luran-sites-staging.error.log /var/log/nginx/luran-sites-sign-in.error.log' > "$WORK/signin-down.log"
docker exec "luran-reh-nginx-$ID" cat /var/log/nginx/luran-sites-staging.access.log > "$WORK/signin-down-access.log"
grep -qF 'SIGNIN-CONTROL' "$WORK/signin-down.log" || fail "the control request left no error line with its query: the check below would prove nothing"
for log in signin-down signin-down-access; do
  if grep -qF -e "$LINK" -e "$SESSION" "$WORK/$log.log"; then fail "a sign-in token or session reached nginx's $log.log"; fi
done
sed 's#server 127.0.0.1:3100;#server renderer:3000;#' "$ROOT/deploy/edge/luran-sites-http.conf" > "$WORK/nginx/00-http.conf"
start_nginx "luran-reh-nginx-$ID" "$ROOT/deploy/edge/luran-sites-proxy.conf"
echo "ok: signed in by emailed link, and no log holds the token or the session"

echo; echo "== 2. what the API stored: exactly ONE address, and it is the real peer (not forged, not nginx's, not the renderer's)"
entries="$(curl -s "http://127.0.0.1:$MOCK_PORT/__mock/entries")"
ips="$(echo "$entries" | node -e 'const e=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log([...new Set(e.map(x=>x.ip))].join(" ")); console.error(e.length+" stored entries")')"
want="$(peer_ip)"
echo "addresses the API saw: $ips   (expected peer: $want; the stack's own: $(stack_ips))"
[ "$(echo "$ips" | wc -w | tr -d ' ')" = "1" ] || fail "the API saw more than one address: $ips"
echo "$ips" | grep -qE '^(203\.0\.113|198\.51\.100|192\.0\.2)\.' && fail "the API saw a FORGED address: $ips"
[ "$ips" = "$want" ] || fail "the API stored $ips, but the real peer was $want: the edge is passing some other address"
for own in $(stack_ips); do [ "$ips" != "$own" ] || fail "the API stored the address of one of the stack's own containers ($own): every visitor would share one bucket"; done
echo "ok"

echo; echo "== 3. control experiment: an edge that trusts the inbound X-Real-IP must FAIL the same smoke"
docker rm -f "luran-reh-nginx-$ID" >/dev/null; reset_mock
sed -e 's#proxy_set_header X-Real-IP        \$remote_addr;#proxy_set_header X-Real-IP        $http_x_real_ip;#' "$ROOT/deploy/edge/luran-sites-proxy.conf" > "$WORK/bad-proxy.conf"
grep -q 'http_x_real_ip' "$WORK/bad-proxy.conf" || fail "could not build the deliberately bad proxy include"
start_nginx "luran-reh-bad-$ID" "$WORK/bad-proxy.conf"
if smoke > "$WORK/bad-smoke.out" 2>&1; then cat "$WORK/bad-smoke.out"; fail "the smoke PASSED against an edge that trusts forged headers: the check is vacuous"; fi
grep -q "FAIL  never limited: forged client-IP headers are being trusted" "$WORK/bad-smoke.out" || { cat "$WORK/bad-smoke.out"; fail "the smoke failed, but not on the forged-IP check"; }
echo "ok: the forged-IP check caught the bad edge"
docker rm -f "luran-reh-bad-$ID" >/dev/null

echo; echo "== 3b. control experiment: an edge that passes ITS OWN address rate-limits fine (check D passes) but must FAIL the stored-address check (F)"
reset_mock
sed -e 's#proxy_set_header X-Real-IP        \$remote_addr;#proxy_set_header X-Real-IP        $server_addr;#' "$ROOT/deploy/edge/luran-sites-proxy.conf" > "$WORK/own-ip-proxy.conf"
grep -q 'server_addr' "$WORK/own-ip-proxy.conf" || fail "could not build the own-address proxy include"
start_nginx "luran-reh-own-$ID" "$WORK/own-ip-proxy.conf"
if smoke > "$WORK/own-smoke.out" 2>&1; then cat "$WORK/own-smoke.out"; fail "the smoke PASSED against an edge that stores its own address for every visitor: check F is vacuous"; fi
grep -q "PASS  the API rate-limited this one real address" "$WORK/own-smoke.out" || { cat "$WORK/own-smoke.out"; fail "expected the forged-header check D to pass against this edge (it cannot see the difference): the control is not testing what it claims"; }
grep -q "FAIL  stored-address check failed" "$WORK/own-smoke.out" || { cat "$WORK/own-smoke.out"; fail "the smoke failed, but not on the stored-address check"; }
echo "ok: D passed and F caught the edge that stores its own address"
docker rm -f "luran-reh-own-$ID" >/dev/null
reset_mock

echo; echo "== 4. inbound X-Luran-* / X-Renderer-Key / Authorization are stripped before the renderer (echo upstream behind the same include)"
cat > "$WORK/echo.js" <<'JS'
require("http").createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(req.headers)); }).listen(3000);
JS
docker run -d --name "luran-reh-echo-$ID" --network "$NET" --network-alias echo -v "$WORK/echo.js:/echo.js:ro" node:24-bookworm-slim node /echo.js >/dev/null
sed 's#server 127.0.0.1:3100;#server echo:3000;#' "$ROOT/deploy/edge/luran-sites-http.conf" > "$WORK/nginx/00-http.conf"
start_nginx "luran-reh-nginx-$ID" "$ROOT/deploy/edge/luran-sites-proxy.conf"
sleep 1
seen="$(curl -sk --connect-to ":443:127.0.0.1:$TLS_PORT" "https://shop.$DOMAIN/hello?pt=SECRETTOKEN" \
  -H 'X-Luran-Client-Ip: 6.6.6.6' -H 'X-Luran-Host: evil.example' -H 'X-Luran-Preview-Ver: forged' -H 'X-Renderer-Key: forged' -H 'X-Editor-Token: forged' \
  -H 'Authorization: Bearer forged' -H 'X-Middleware-Subrequest: middleware' -H 'X-Real-IP: 6.6.6.6' -H 'X-Forwarded-For: 6.6.6.6, 7.7.7.7' -H 'Forwarded: for=6.6.6.6' \
  -H 'CF-Connecting-IP: 6.6.6.6' -H 'True-Client-IP: 6.6.6.6')"
check_customer() { echo "$1" | node -e '
const h = JSON.parse(require("fs").readFileSync(0, "utf8")); const bad = [];
for (const k of ["x-luran-client-ip","x-luran-host","x-renderer-key","authorization","forwarded"]) if (k in h) bad.push(k+" reached the renderer");
if (h.host !== "www.shop.test") bad.push("host not passed through: "+h.host);
if (!h["x-real-ip"] || /6\.6\.6\.6/.test(h["x-real-ip"])) bad.push("x-real-ip is not the real peer: "+h["x-real-ip"]);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }'; }
echo "$seen" | node -e '
const h = JSON.parse(require("fs").readFileSync(0, "utf8")); const bad = [];
for (const k of ["x-luran-client-ip","x-luran-host","x-luran-preview-ver","x-renderer-key","x-editor-token","authorization","x-middleware-subrequest","forwarded","cf-connecting-ip","true-client-ip"]) if (k in h) bad.push(k+" reached the renderer");
const ip = h["x-real-ip"]; if (!ip || /6\.6\.6\.6/.test(ip)) bad.push("x-real-ip is not the real peer: "+ip);
if (h["x-forwarded-for"] !== ip) bad.push("x-forwarded-for is not the single real address: "+h["x-forwarded-for"]);
if (h.host !== "shop.'"$DOMAIN"'") bad.push("host not passed through: "+h.host);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log("ok: real peer "+ip+" in x-real-ip and x-forwarded-for; every forged identity header was dropped; host passed through");' || fail "forged headers reached the renderer"
# the access log must not contain the preview token (the log format uses $uri, not $request_uri)
docker exec "luran-reh-nginx-$ID" cat /var/log/nginx/luran-sites-staging.access.log | grep -q SECRETTOKEN && fail "the preview token reached the access log"
echo "ok: the preview token (pt=) is not in the access log"

echo; echo "== 4b. a customer domain reaches the renderer with its own Host, through the same locations"
customer="$(curl -sk --connect-to ":443:127.0.0.1:$TLS_PORT" "https://www.shop.test/hello?pt=SECRETTOKEN" \
  -H 'X-Luran-Client-Ip: 6.6.6.6' -H 'X-Luran-Host: evil.example' -H 'X-Renderer-Key: forged' -H 'Authorization: Bearer forged' -H 'X-Real-IP: 6.6.6.6' -H 'Forwarded: for=6.6.6.6' || true)"
check_customer "$customer" || fail "a request for a customer domain did not reach the renderer as it should"
for private in /api/health /api/revalidate /__editor; do
  code="$(curl -sk -o /dev/null -w '%{http_code}' --connect-to ":443:127.0.0.1:$TLS_PORT" "https://www.shop.test$private" || true)"
  [ "$code" = "404" ] || fail "https://www.shop.test$private answered $code, expected 404"
done
code="$(head -c 20000 /dev/zero | curl -sk -o /dev/null -w '%{http_code}' --connect-to ":443:127.0.0.1:$TLS_PORT" --data-binary @- "https://www.shop.test/_luran/forms/enquiry" || true)"
[ "$code" = "413" ] || fail "a 20 kB form post to a customer domain answered $code, expected 413"
customer_log="$(docker exec "luran-reh-nginx-$ID" cat /var/log/nginx/luran-sites-custom.access.log)"
echo "$customer_log" | grep -qF '"www.shop.test"' || fail "the request is not in the customer domains' access log"
if echo "$customer_log" | grep -q SECRETTOKEN; then fail "the preview token reached the customer domains' access log"; fi
echo "ok: Host www.shop.test, forged headers dropped, private paths 404, 16 KiB cap, token not logged"
curl -skI --connect-to ":443:127.0.0.1:$TLS_PORT" "https://www.shop.test/" | grep -qi '^strict-transport-security: max-age=86400' || fail "customer domains must send HSTS for one day"

echo "-- the Host must be the name the certificate was chosen for (the echo upstream answers 200 to whatever reaches it)"
[ "$(status_for www.shop.test www.shop.test)" = "200" ] || fail "the matching Host was refused"
[ "$(status_for www.shop.test WWW.SHOP.TEST:443)" = "200" ] || fail "the same name in capitals with a port was refused"
for other in other.shop.test 127.0.0.1; do
  got="$(status_for www.shop.test "$other")"; [ "$got" = "421" ] || fail "SNI www.shop.test with Host $other answered $got, expected 421"
done
got="$(status_for "$DOMAIN" www.shop.test)"; [ "$got" = "421" ] || fail "SNI $DOMAIN with a customer's Host answered $got, expected 421"
for odd in renderer localhost under_score.test; do
  no_reply_for www.shop.test "$odd"
  no_reply_for "$DOMAIN" "$odd"
done
echo "ok: a mismatched Host gets 421, one that is not a hostname gets nothing"

echo "-- no reload is needed: take the files of a name away, then put them back"
mv "$WORK/customer-certs/www.shop.test" "$WORK/parked-certificate"
refused_at_handshake www.shop.test
mv "$WORK/parked-certificate" "$WORK/customer-certs/www.shop.test"
[ "$(status_for www.shop.test www.shop.test)" = "200" ] || fail "the certificate was put back but the name is not served (without a reload)"
echo "ok: nginx picks the files up at the next handshake"

echo; echo "== 4c. the other catch-all (luran-sites-default.conf, no customer domains): unknown names still get nothing"
docker rm -f "luran-reh-nginx-$ID" >/dev/null
cp "$ROOT/deploy/edge/luran-sites-default.conf" "$WORK/nginx/catch-all.conf"
check_config
start_nginx "luran-reh-nginx-$ID" "$ROOT/deploy/edge/luran-sites-proxy.conf"
refused_at_handshake stranger.invalid
empty_reply_http stranger.invalid
[ "$(served_cn "shop.$DOMAIN")" = "CN=$DOMAIN" ] || fail "the sites vhost stopped answering with the default catch-all"
echo "ok: unknown https host refused at the handshake, unknown http host dropped"

echo; echo "== 5. the read-only renderer logged no errors while it served all of that (ISR cache writes included)"
docker logs "luran-reh-renderer-$ID" > "$WORK/renderer.log" 2>&1
if grep -qiE "EROFS|EACCES|read-only file system|unhandled|TypeError|ReferenceError|⨯" "$WORK/renderer.log"; then grep -iE "EROFS|EACCES|read-only|unhandled|TypeError|ReferenceError|⨯" "$WORK/renderer.log" | head -10; fail "the renderer logged errors"; fi
echo "ok"

echo; echo "EDGE REHEARSAL PASSED"
