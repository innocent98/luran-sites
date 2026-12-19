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
#   - inbound X-Luran-* / X-Renderer-Key never reach the renderer (a tiny echo upstream behind the same proxy include records them).
#
#   deploy/edge-rehearsal.sh luran-sites:local        (needs docker, node + npm ci, openssl, curl; one image, one nginx, a mock)
# Used by CI (.github/workflows/docker.yml, job "edge"). Port use: 127.0.0.1 8443, 8080 and the mock on 4010 (override with REH_*).
set -euo pipefail

IMAGE="${1:?usage: edge-rehearsal.sh <renderer image>}"
NGINX_IMAGE="${NGINX_IMAGE:-nginx:1.27-alpine}"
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
cp "$ROOT/deploy/edge/luran-sites-default.conf" "$WORK/nginx/05-default-server.conf"
: > "$WORK/nginx/default.conf"
start_nginx() { # start_nginx <name> <proxy include file>
  docker rm -f "$1" >/dev/null 2>&1 || true
  docker run -d --name "$1" --network "$NET" -p "127.0.0.1:$TLS_PORT:443" -p "127.0.0.1:$HTTP_PORT:80" \
    -v "$WORK/nginx/00-http.conf:/etc/nginx/conf.d/00-http.conf:ro" -v "$WORK/nginx/10-staging.conf:/etc/nginx/conf.d/10-staging.conf:ro" \
    -v "$WORK/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro" -v "$WORK/nginx/05-default-server.conf:/etc/nginx/conf.d/05-default-server.conf:ro" -v "$2:/etc/nginx/luran-sites-proxy.conf:ro" \
    -v "$WORK/le:/etc/letsencrypt/live/$DOMAIN:ro" "$NGINX_IMAGE" >/dev/null
  for _ in $(seq 1 20); do curl -sk -o /dev/null --connect-to "$DOMAIN:443:127.0.0.1:$TLS_PORT" "https://$DOMAIN/" 2>/dev/null && return 0; sleep 0.5; done
  docker logs "$1" 2>&1 | tail -20 >&2; fail "nginx did not come up"
}
if ! docker run --rm -v "$WORK/nginx/00-http.conf:/etc/nginx/conf.d/00-http.conf:ro" -v "$WORK/nginx/10-staging.conf:/etc/nginx/conf.d/10-staging.conf:ro" \
  -v "$WORK/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro" -v "$WORK/nginx/05-default-server.conf:/etc/nginx/conf.d/05-default-server.conf:ro" -v "$ROOT/deploy/edge/luran-sites-proxy.conf:/etc/nginx/luran-sites-proxy.conf:ro" \
  -v "$WORK/le:/etc/letsencrypt/live/$DOMAIN:ro" --network "$NET" --add-host renderer:127.0.0.1 "$NGINX_IMAGE" nginx -t > "$WORK/nginx-t.out" 2>&1; then
  cat "$WORK/nginx-t.out"; fail "nginx -t rejected the edge files"
fi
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
echo "-- a name nobody configured gets nothing (catch-all default_server)"
if curl -sk -o /dev/null --max-time 5 --connect-to "stranger.invalid:443:127.0.0.1:$TLS_PORT" "https://stranger.invalid/" 2>/dev/null; then fail "https for an unknown host name was answered (expected the handshake to be refused)"; fi
if curl -s -o /dev/null --max-time 5 -H 'Host: stranger.invalid' "http://127.0.0.1:$HTTP_PORT/" 2>/dev/null; then fail "plain http for an unknown host name was answered (expected an empty reply, 444)"; fi
echo "ok: unknown https host refused at the handshake, unknown http host dropped"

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
  -H 'X-Luran-Client-Ip: 6.6.6.6' -H 'X-Luran-Host: evil.example' -H 'X-Luran-Preview-Ver: forged' -H 'X-Luran-Qa: forged-qa-secret-not-real-0123456789' -H 'X-Renderer-Key: forged' -H 'X-Editor-Token: forged' \
  -H 'Authorization: Bearer forged' -H 'X-Middleware-Subrequest: middleware' -H 'X-Real-IP: 6.6.6.6' -H 'X-Forwarded-For: 6.6.6.6, 7.7.7.7' -H 'Forwarded: for=6.6.6.6' \
  -H 'CF-Connecting-IP: 6.6.6.6' -H 'True-Client-IP: 6.6.6.6')"
echo "$seen" | node -e '
const h = JSON.parse(require("fs").readFileSync(0, "utf8")); const bad = [];
for (const k of ["x-luran-client-ip","x-luran-host","x-luran-preview-ver","x-luran-qa","x-renderer-key","x-editor-token","authorization","x-middleware-subrequest","forwarded","cf-connecting-ip","true-client-ip"]) if (k in h) bad.push(k+" reached the renderer");
const ip = h["x-real-ip"]; if (!ip || /6\.6\.6\.6/.test(ip)) bad.push("x-real-ip is not the real peer: "+ip);
if (h["x-forwarded-for"] !== ip) bad.push("x-forwarded-for is not the single real address: "+h["x-forwarded-for"]);
if (h.host !== "shop.'"$DOMAIN"'") bad.push("host not passed through: "+h.host);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log("ok: real peer "+ip+" in x-real-ip and x-forwarded-for; every forged identity header was dropped; host passed through");' || fail "forged headers reached the renderer"
# the access log must not contain the preview token (the log format uses $uri, not $request_uri)
docker exec "luran-reh-nginx-$ID" cat /var/log/nginx/luran-sites-staging.access.log | grep -q SECRETTOKEN && fail "the preview token reached the access log"
echo "ok: the preview token (pt=) is not in the access log"

echo; echo "== 5. the read-only renderer logged no errors while it served all of that (ISR cache writes included)"
docker logs "luran-reh-renderer-$ID" > "$WORK/renderer.log" 2>&1
if grep -qiE "EROFS|EACCES|read-only file system|unhandled|TypeError|ReferenceError|⨯" "$WORK/renderer.log"; then grep -iE "EROFS|EACCES|read-only|unhandled|TypeError|ReferenceError|⨯" "$WORK/renderer.log" | head -10; fail "the renderer logged errors"; fi
echo "ok"

echo; echo "EDGE REHEARSAL PASSED"
