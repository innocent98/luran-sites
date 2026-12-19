#!/usr/bin/env bash
# End-to-end smoke of a DEPLOYED renderer (staging), over the same public path a visitor uses. It needs no secrets: everything it
# sends is anonymous public traffic. It proves:
#   A. a published test site renders at its own subdomain (200, ISR cache header, security headers, tenant content)
#   B. an unknown subdomain answers 404 and a suspended site answers suspended (410 or 503), never tenant content
#   C. a form POST reaches the API and is accepted (202)
#   D. the client IP the API sees is the REAL one, not a spoofed inbound header: eight more posts, each claiming a different
#      address in every header a visitor could forge, must still run into the API's per-visitor limit (429 rate_limited from
#      the API, not from the edge). If the edge trusted a forged header, every post would look like a new visitor and never be limited.
#   E. the edge refuses what must not be public (/api/*, the dev editor) and forces TLS
#   F. the address the API STORED for those posts is the caller's own public address, and not the edge's. D alone cannot tell the two
#      apart: an edge that passed its own address (or a Docker gateway's, or Cloudflare's) would still hit the limit, with every
#      visitor sharing one bucket. F asks the API's database through the VPS (scripts/check_smoke_client_ip.py in the API repo, which
#      compares keyed hashes and prints no address). Needs SSH to the VPS and the caller's public IPv4:
#        export SMOKE_MY_IP="$(curl -4 -s https://checkip.amazonaws.com)"   SMOKE_SSH=<user>@<vps>
#      (SMOKE_STACK_DIR=/opt/luran-staging, SMOKE_API_CONTAINER=luran_staging_api are the defaults.) Without them F is reported as SKIPPED, and
#      SMOKE_REQUIRE_STORED_IP=1 turns a skip into a failure. Run the smoke from outside the VPS, or F proves nothing.
#      SMOKE_STORED_IP_CHECK="<command>" replaces the ssh command (the rehearsal uses it); it runs with SMOKE_MY_IP in its environment.
#
# Needs the two test sites (smoke-live, smoke-suspended): scripts/seed_staging_renderer_smoke.py in the API repo creates them.
#
#   SMOKE_SITES_DOMAIN=staging-sites.luranai.com deploy/smoke-staging.sh
# Before DNS exists:  SMOKE_CONNECT_TO=":443:<vps-ip>:443 :80:<vps-ip>:80"  (curl --connect-to; the Host header and TLS name stay the real ones)
# Against a bare local container (no edge): SMOKE_SCHEME=http SMOKE_CONNECT_TO="::127.0.0.1:3199" SMOKE_EDGE=0
# The whole thing, locally, in front of the real image and the real nginx files: deploy/edge-rehearsal.sh
#
# The form limit is 30 posts per visitor address per site per DAY at the API: this script uses 9 per run. Do not loop it.
set -uo pipefail

DOMAIN="${SMOKE_SITES_DOMAIN:?set SMOKE_SITES_DOMAIN, e.g. staging-sites.luranai.com}"
LIVE="${SMOKE_LIVE_SLUG:-smoke-live}"
SUSP="${SMOKE_SUSPENDED_SLUG:-smoke-suspended}"
KEY="${SMOKE_FORM_KEY:-enquiry}"
TEXT="${SMOKE_LIVE_TEXT:-Luran staging smoke}"
SCHEME="${SMOKE_SCHEME:-https}"
EDGE="${SMOKE_EDGE:-1}"
# SMOKE_CONNECT_TO: space separated curl --connect-to rules (HOST:PORT:TOHOST:TOPORT). SMOKE_INSECURE_TLS=1 accepts a self-signed certificate (rehearsal only).
CT=(); for c in ${SMOKE_CONNECT_TO:-}; do CT+=(--connect-to "$c"); done
[ "${SMOKE_INSECURE_TLS:-0}" = 1 ] && CT+=(-k)
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
PASS=0; FAILS=0; SKIPPED=0

ok()   { PASS=$((PASS+1)); echo "  PASS  $*"; }
bad()  { FAILS=$((FAILS+1)); echo "  FAIL  $*"; }
check() { # check <description> <condition-exit-status>
  if [ "$2" = 0 ]; then ok "$1"; else bad "$1"; fi
}
# req <name> <curl args...>  -> status in $TMP/<name>.code, headers in .h, body in .b (never follows redirects)
req() {
  local n="$1"; shift
  curl -sS ${CT[@]+"${CT[@]}"} --max-time 20 -D "$TMP/$n.h" -o "$TMP/$n.b" -w '%{http_code}' "$@" > "$TMP/$n.code" 2> "$TMP/$n.err" || echo 000 > "$TMP/$n.code"
}
code() { cat "$TMP/$1.code"; }
hdr()  { grep -i "^$2:" "$TMP/$1.h" 2>/dev/null | head -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//'; }
has()  { grep -qi -- "$2" "$TMP/$1.b" 2>/dev/null; }

LIVE_HOST="$LIVE.$DOMAIN"; SUSP_HOST="$SUSP.$DOMAIN"; NONE_HOST="smoke-nothing-here-$$.$DOMAIN"
echo "Renderer smoke: $SCHEME://*.$DOMAIN  (edge checks: $([ "$EDGE" = 1 ] && echo on || echo off))"

echo "A. published site"
req live "$SCHEME://$LIVE_HOST/"
[ "$(code live)" = 200 ]; check "GET $LIVE_HOST/ is 200 (got $(code live))" $?
has live "$TEXT"; check "page carries the tenant's own content ('$TEXT')" $?
hdr live cache-control | grep -q 's-maxage=60'; check "ISR cache header present (s-maxage=60)" $?
hdr live content-security-policy | grep -q "frame-ancestors 'none'"; check "CSP forbids framing" $?
hdr live x-powered-by | grep -q .; [ $? -ne 0 ]; check "no X-Powered-By" $?
if [ "$EDGE" = 1 ]; then hdr live strict-transport-security | grep -q 'max-age='; check "HSTS set by the edge" $?; fi
req robots "$SCHEME://$LIVE_HOST/robots.txt"
[ "$(code robots)" = 200 ]; check "robots.txt is served (got $(code robots))" $?

echo "B. unknown and suspended hosts"
req none "$SCHEME://$NONE_HOST/"
[ "$(code none)" = 404 ]; check "unknown subdomain is 404 (got $(code none))" $?
req susp "$SCHEME://$SUSP_HOST/"
case "$(code susp)" in 410|503) ok "suspended site answers $(code susp)";; *) bad "suspended site answered $(code susp), expected 410 or 503";; esac
has susp "$TEXT"; [ $? -ne 0 ]; check "suspended site shows no tenant content" $?
hdr susp x-robots-tag | grep -qi noindex; check "suspended page is noindex" $?

echo "C. form post reaches the API"
started="$(date -u -d '10 seconds ago' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-10S +%Y-%m-%dT%H:%M:%SZ)"
body="{\"fields\":{\"name\":\"Renderer smoke\",\"email\":\"smoke@example.com\",\"message\":\"staging smoke, safe to delete\"},\"hp\":\"\",\"startedAt\":\"$started\",\"page\":\"/\"}"
post() { # post <name> <extra curl args...>
  local n="$1"; shift
  req "$n" -X POST "$SCHEME://$LIVE_HOST/_luran/forms/$KEY" -H 'Content-Type: application/json' -H "Origin: $SCHEME://$LIVE_HOST" \
    -H 'Sec-Fetch-Site: same-origin' -H "Idempotency-Key: smoke-$$-$n-$RANDOM$RANDOM" --data "$body" "$@"
}
post first
case "$(code first)" in
  202) ok "form accepted (202)"; has first received; check "body says received" $?;;
  429) bad "429 on the FIRST post: this address already used its 30 posts today for $LIVE_HOST (API per-day cap); try tomorrow or from another address";;
  *)   bad "form post answered $(code first): $(head -c 200 "$TMP/first.b")";;
esac

echo "D. forged client-IP headers do not change who the API sees"
limited=0; edge_limited=0
for i in 1 2 3 4 5 6 7 8; do
  post "spoof$i" -H "X-Real-IP: 203.0.113.$((10+i))" -H "X-Forwarded-For: 198.51.100.$((20+i)), 192.0.2.$i" -H "CF-Connecting-IP: 203.0.113.$((50+i))" \
    -H "True-Client-IP: 203.0.113.$((80+i))" -H "X-Luran-Client-Ip: 203.0.113.$((110+i))" -H "X-Client-IP: 203.0.113.$((140+i))" -H "Forwarded: for=203.0.113.$((170+i))"
  if [ "$(code spoof$i)" = 429 ]; then
    if has "spoof$i" '"code" *: *"rate_limited"'; then limited=1; break; else edge_limited=1; fi
  fi
done
if [ "$limited" = 1 ]; then
  ok "the API rate-limited this one real address despite 8 different forged ones (post $i)"
  [ -n "$(hdr spoof$i retry-after)" ]; check "429 carries Retry-After ($(hdr spoof$i retry-after))" $?
else
  [ "$edge_limited" = 1 ] && bad "only the EDGE limited the posts (non-API 429): the check cannot tell. Raise the edge form burst or retry in a minute" \
    || bad "never limited: forged client-IP headers are being trusted (each post looked like a new visitor), or the API limit is off"
fi

if [ "$EDGE" = 1 ]; then
  echo "E. the edge keeps the rest private"
  req http "http://$LIVE_HOST/" ; # plain HTTP goes to https; curl is not told to follow
  case "$(code http)" in 301|308) hdr http location | grep -q '^https://'; check "http redirects to https (got $(code http))" $?;; *) bad "http answered $(code http), expected a redirect to https";; esac
  req rv -X POST "$SCHEME://$DOMAIN/api/revalidate" -H 'Content-Type: application/json' --data '{"tags":["host:x.invalid"]}'
  [ "$(code rv)" = 404 ]; check "POST /api/revalidate on the public bare host is 404 (got $(code rv))" $?
  req rv2 -X POST "$SCHEME://$LIVE_HOST/api/revalidate" -H 'Content-Type: application/json' --data '{"tags":["host:x.invalid"]}'
  [ "$(code rv2)" = 404 ]; check "POST /api/revalidate on a tenant host is 404 (got $(code rv2))" $?
  req hl "$SCHEME://$DOMAIN/api/health"
  [ "$(code hl)" = 404 ]; check "/api/health is not public (got $(code hl))" $?
  req ed "$SCHEME://$DOMAIN/__editor/anything"
  [ "$(code ed)" = 404 ]; check "dev editor is not public (got $(code ed))" $?
  req big -X POST "$SCHEME://$LIVE_HOST/_luran/forms/$KEY" -H 'Content-Type: application/json' -H "Origin: $SCHEME://$LIVE_HOST" -H 'Sec-Fetch-Site: same-origin' --data "{\"fields\":{\"message\":\"$(head -c 20000 /dev/zero | tr '\0' a)\"}}"
  [ "$(code big)" = 413 ]; check "a 20 KB form body is refused at the edge with 413 (got $(code big))" $?
fi

echo "F. the stored visitor address is the caller's own, not the edge's"
STORED_CMD="${SMOKE_STORED_IP_CHECK:-}"; F_REPORTED=0
if [ -z "$STORED_CMD" ] && [ -n "${SMOKE_SSH:-}" ]; then
  STACK="${SMOKE_STACK_DIR:-/opt/luran-staging}"; CONT="${SMOKE_API_CONTAINER:-luran_staging_api}"
  if ! printf '%s' "${SMOKE_MY_IP:-}" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$|^[0-9a-fA-F:]+$'; then
    F_REPORTED=1; bad "SMOKE_MY_IP is not set to a public IP address (curl -4 -s https://checkip.amazonaws.com)"
  elif ! printf '%s' "$SMOKE_SSH" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9._@-]*$' || ! printf '%s' "$STACK" | grep -Eq '^/[A-Za-z0-9._/-]+$' \
       || ! printf '%s' "$CONT" | grep -Eq '^[A-Za-z0-9_.-]+$'; then
    F_REPORTED=1; bad "SMOKE_SSH, SMOKE_STACK_DIR or SMOKE_API_CONTAINER holds characters that are not allowed"
  else
    STORED_CMD="ssh -o BatchMode=yes -- \"$SMOKE_SSH\" \"cd '$STACK' && docker exec -i '$CONT' python - --expect-ip '$SMOKE_MY_IP' < scripts/check_smoke_client_ip.py\""
  fi
fi
if [ -n "$STORED_CMD" ]; then
  if bash -c "$STORED_CMD" > "$TMP/f.out" 2>&1; then ok "stored address matches the caller: $(head -c 200 "$TMP/f.out")"
  else bad "stored-address check failed: $(head -c 400 "$TMP/f.out")"; fi
elif [ "$F_REPORTED" = 1 ]; then :
elif [ "${SMOKE_REQUIRE_STORED_IP:-0}" = 1 ]; then
  bad "the stored-address check is required (SMOKE_REQUIRE_STORED_IP=1) but not configured: set SMOKE_SSH and SMOKE_MY_IP"
else
  SKIPPED=$((SKIPPED+1)); echo "  SKIP  stored-address check not run (set SMOKE_SSH and SMOKE_MY_IP): the real client address is NOT proven by this run"
fi

echo
echo "RESULT: $PASS passed, $FAILS failed, $SKIPPED skipped"
[ "$FAILS" = 0 ]
