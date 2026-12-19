#!/usr/bin/env bash
# Boots the renderer image the way staging runs it and proves four things, with no network and no secrets of ours:
#   1. it REFUSES to start with an empty environment (exit non-zero, names the variables, prints no value);
#   2. it REFUSES to start with a placeholder secret;
#   3. with a valid environment it becomes healthy, as a non-root user, on a read-only root filesystem;
#   4. an unreachable Luran API yields the branded "unavailable" page (503), never a stack trace, and the landing page works.
# Used by CI (.github/workflows/docker.yml) and runnable locally:  deploy/image-smoke.sh luran-sites:local
set -euo pipefail

IMAGE="${1:?usage: image-smoke.sh <image>}"
NAME="luran-sites-smoke-$$"
PORT="${SMOKE_PORT:-3199}"
fail() { echo "FAIL: $*" >&2; docker logs "$NAME" 2>&1 | tail -30 >&2 || true; exit 1; }
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# Fixtures for this run only: random, never reused, never printed.
RKEY="$(openssl rand -hex 32)"
RSECRET="$(openssl rand -hex 32)"

echo "== 1. empty environment must be refused"
set +e
OUT="$(docker run --rm --name "$NAME-empty" "$IMAGE" 2>&1)"; CODE=$?
set -e
[ "$CODE" -ne 0 ] || fail "the renderer started with an empty environment"
for v in LURAN_API_BASE RENDERER_KEY REVALIDATE_SECRET SITES_DOMAIN RENDERER_CLIENT_IP_HEADER; do
  echo "$OUT" | grep -q "$v" || fail "refusal does not name $v"
done
echo "$OUT" | grep -q "Refusing to start" || fail "no 'Refusing to start' line"
echo "ok: exit $CODE, names the five required settings"

echo "== 2. a placeholder secret must be refused, and its value never printed"
set +e
OUT="$(docker run --rm --name "$NAME-ph" -e LURAN_API_BASE=http://api.invalid/api/v1 -e RENDERER_KEY=changeme-changeme-changeme-changeme-0123 \
  -e REVALIDATE_SECRET="$RSECRET" -e SITES_DOMAIN=sites.test.invalid -e RENDERER_CLIENT_IP_HEADER=x-real-ip "$IMAGE" 2>&1)"; CODE=$?
set -e
[ "$CODE" -ne 0 ] || fail "the renderer started with a placeholder RENDERER_KEY"
echo "$OUT" | grep -q "RENDERER_KEY" || fail "refusal does not name RENDERER_KEY"
echo "$OUT" | grep -q "changeme" && fail "the refusal printed the secret value"
echo "ok"

echo "== 3. valid environment: healthy, non-root, read-only root filesystem"
docker run -d --name "$NAME" -p "127.0.0.1:$PORT:3000" \
  --read-only --tmpfs /tmp --tmpfs /app/.next/cache:uid=1000,gid=1000,size=128m --tmpfs /app/.next/server/route-cache:uid=1000,gid=1000,size=64m --cap-drop ALL --security-opt no-new-privileges:true \
  -e LURAN_API_BASE=http://api.invalid/api/v1 -e RENDERER_KEY="$RKEY" -e REVALIDATE_SECRET="$RSECRET" \
  -e SITES_DOMAIN=sites.test.invalid -e RENDERER_HOSTS=renderer -e RENDERER_CLIENT_IP_HEADER=x-real-ip "$IMAGE" >/dev/null
for _ in $(seq 1 45); do
  state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$NAME")"
  [ "$state" = "healthy" ] && break
  [ "$(docker inspect --format '{{.State.Running}}' "$NAME")" = "true" ] || fail "container exited"
  sleep 2
done
[ "$state" = "healthy" ] || fail "not healthy after 90 s (state: $state)"
uid="$(docker exec "$NAME" id -u)"
[ "$uid" != "0" ] || fail "runs as root"
echo "ok: healthy, uid $uid"

echo "== 4. landing page works; unreachable API gives the branded 503, no stack trace"
code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/")"
[ "$code" = "200" ] || fail "landing page returned $code"
body="$(mktemp)"
code="$(curl -s -o "$body" -w '%{http_code}' -H 'Host: shop.sites.test.invalid' "http://127.0.0.1:$PORT/")"
[ "$code" = "503" ] || fail "tenant host with the API down returned $code, expected 503"
grep -qiE "at .*\(.*:[0-9]+:[0-9]+\)|node_modules|ECONNREFUSED|ENOTFOUND|getaddrinfo" "$body" && fail "the 503 page leaks internals"
rm -f "$body"
# the internal prefixes and the dev editor are not reachable from outside
code="$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: shop.sites.test.invalid' "http://127.0.0.1:$PORT/t/x")"
[ "$code" = "404" ] || fail "internal /t prefix answered $code"
echo "ok"
echo "ALL IMAGE CHECKS PASSED"
