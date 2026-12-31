#!/usr/bin/env bash
# Tests for deploy/cert-sync.sh, the certificates of customer domains. No network, no root, no real certbot:
# `curl`, `certbot` and `flock` are stubs on PATH, every path the script touches is inside a temp directory.
#
#   bash deploy/cert-sync.test.sh        (needs bash 3.2+, openssl, jq; runs on Linux and macOS)
# shellcheck disable=SC2012,SC2016,SC2086  # ls on names the test made itself; literal $() and word lists on purpose
set -u
export LC_ALL=C

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/cert-sync.sh"
command -v jq >/dev/null 2>&1 || { echo "cert-sync.test: jq is required" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "cert-sync.test: openssl is required" >&2; exit 1; }

TOP="$(mktemp -d "${TMPDIR:-/tmp}/cert-sync-test.XXXXXX")"
trap 'rm -rf "$TOP"' EXIT

KEY="fake-edge-key-for-tests-only-0000000000000000"
GROUP="$(id -gn)"
ALL_OUTPUT="$TOP/all-output"; ALL_ARGV="$TOP/all-argv"; ALL_ENV="$TOP/all-env"
: > "$ALL_OUTPUT"; : > "$ALL_ARGV"; : > "$ALL_ENV"
PASSED=0; FAILED=0

ok()  { PASSED=$((PASSED + 1)); }
bad() { FAILED=$((FAILED + 1)); echo "FAIL [$CASE] $*" >&2; if [ -n "${S:-}" ] && [ -f "$S/out" ]; then sed 's/^/    | /' "$S/out" | tail -8 >&2; fi; }
check()     { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok; else bad "$d"; fi; }
check_not() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then bad "$d"; else ok; fi; }
check_eq()  { if [ "$2" = "$3" ]; then ok; else bad "$1: expected [$2], got [$3]"; fi; }

# --- fixtures: certificate/key pairs, made once ----------------------------------------------------------------------
mkpair() { # mkpair <dir> <days>
  mkdir -p "$1"
  openssl req -x509 -newkey rsa:2048 -nodes -days "$2" -subj "/CN=fixture.test" -keyout "$1/privkey.pem" -out "$1/fullchain.pem" >/dev/null 2>&1 \
    || { echo "cert-sync.test: openssl could not make a fixture" >&2; exit 1; }
}
mkpair "$TOP/fix/long" 90     # not due
mkpair "$TOP/fix/long2" 89    # not due, different key: "certbot.timer renewed it"
mkpair "$TOP/fix/short" 10    # due (inside 30 days)

# --- stubs -----------------------------------------------------------------------------------------------------------
BIN="$TOP/bin"; mkdir -p "$BIN"
cat > "$BIN/curl" <<'STUB'
#!/usr/bin/env bash
printf 'curl %s\n' "$*" >> "$STUB_DIR/curl.argv"
env >> "$STUB_DIR/env"
out=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -K) cp "$2" "$STUB_DIR/curl.config"; shift 2 ;;
    *) shift ;;
  esac
done
if [ -n "$out" ] && [ -f "$STUB_DIR/body" ]; then cp "$STUB_DIR/body" "$out"; fi
cat "$STUB_DIR/code" 2>/dev/null || printf '200'
exit "$(cat "$STUB_DIR/curl_exit" 2>/dev/null || echo 0)"
STUB
cat > "$BIN/certbot" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIR/certbot.log"
env >> "$STUB_DIR/env"
cmd="${1:-}"; shift || true
cfg=""; cert=""; dom=""
while [ $# -gt 0 ]; do
  case "$1" in
    --config-dir) cfg="$2"; shift 2 ;;
    --cert-name) cert="$2"; shift 2 ;;
    -d) dom="$2"; shift 2 ;;
    -w) shift 2 ;;
    *) shift ;;
  esac
done
[ -n "$cfg" ] && [ -n "$cert" ] || { echo "stub certbot: --config-dir and --cert-name are required" >&2; exit 2; }
case "$cmd" in
  certonly)
    if [ -e "$STUB_DIR/busy" ]; then
      printf '%s\n' "Another instance of Certbot is already running." "Ask for help or search for solutions at https://community.letsencrypt.org." >&2
      exit 1
    fi
    if [ -f "$STUB_DIR/says/$dom" ]; then cat "$STUB_DIR/says/$dom" >&2; exit 1; fi   # a failure with exactly this output
    if [ -f "$STUB_STATE/failed/$dom" ]; then echo "$dom" >> "$STUB_DIR/marked_before_call"; fi
    if [ -e "$STUB_DIR/kill/$dom" ]; then kill -9 "$PPID"; exit 1; fi   # the run is killed while certbot works
    if [ -e "$STUB_DIR/slow" ]; then sleep 2; fi
    if [ -e "$STUB_DIR/broken_conf/$dom" ]; then   # certbot cannot read our renewal file: it saves beside it
      n=1; while [ -e "$cfg/renewal/$cert-000$n.conf" ]; do n=$((n + 1)); done; cert="$cert-000$n"
    fi
    if [ -e "$STUB_DIR/fail/$dom" ]; then echo "Challenge failed for domain $dom"; exit 1; fi
    kind="$(cat "$STUB_DIR/issue_kind" 2>/dev/null || echo long)"
    mkdir -p "$cfg/live/$cert" "$cfg/archive/$cert" "$cfg/renewal"
    cp "$STUB_DIR/fix/$kind/fullchain.pem" "$cfg/archive/$cert/fullchain1.pem"
    cp "$STUB_DIR/fix/$kind/privkey.pem" "$cfg/archive/$cert/privkey1.pem"
    ln -sf "../../archive/$cert/fullchain1.pem" "$cfg/live/$cert/fullchain.pem"   # like certbot: live/ is symlinks
    ln -sf "../../archive/$cert/privkey1.pem" "$cfg/live/$cert/privkey.pem"
    : > "$cfg/renewal/$cert.conf"
    ;;
  delete) rm -rf "$cfg/live/$cert" "$cfg/archive/$cert"; rm -f "$cfg/renewal/$cert.conf" ;;
  *) exit 2 ;;
esac
STUB
cat > "$BIN/timeout" <<'STUB'
#!/usr/bin/env bash
printf 'timeout %s\n' "$*" >> "$STUB_DIR/timeout.log"
[ "$1" = "-k" ] && shift 2
shift   # the limit
for a in "$@"; do if [ -e "$STUB_DIR/hang/$a" ]; then exit 124; fi; done   # certbot hung: what GNU timeout answers
exec "$@"
STUB
cat > "$BIN/flock" <<'STUB'
#!/usr/bin/env bash
printf 'flock %s\n' "$*" >> "$STUB_DIR/flock.log"
[ ! -e "$STUB_DIR/locked" ]
STUB
chmod +x "$BIN/curl" "$BIN/certbot" "$BIN/flock" "$BIN/timeout"

# --- sandbox ---------------------------------------------------------------------------------------------------------
N=0
new_sandbox() { # new_sandbox <case name>
  CASE="$1"; N=$((N + 1)); S="$TOP/s$N"
  mkdir -p "$S/stub/fail" "$S/stub/hang" "$S/stub/kill" "$S/stub/broken_conf" "$S/stub/says" "$S/tmp" "$S/nginx" "$S/le/live" "$S/le/renewal" "$S/le/archive"
  cp -R "$TOP/fix" "$S/stub/fix"
  CERTS="$S/nginx/customer-certs"; LE="$S/le"
  printf 'LURAN_CERT_API=http://127.0.0.1:8000\nLURAN_EDGE_KEY=%s\n' "$KEY" > "$S/env"
  chmod 600 "$S/env"
}
run() { # runs the script; RC and $S/out
  env PATH="$BIN:$PATH" STUB_DIR="$S/stub" STUB_STATE="$S/state" TMPDIR="$S/tmp" ${WINDOW:+"LURAN_CERT_ISSUE_WINDOW=$WINDOW"} \
    LURAN_CERT_SYNC_ENV="$S/env" LURAN_CERT_DIR="${CERTS}" LURAN_LE_DIR="$LE" \
    LURAN_ACME_WEBROOT="$S/www/luran-acme" LURAN_CERT_STATE_DIR="$S/state" LURAN_CERT_GROUP="$GROUP" \
    "$BASH" "$SCRIPT" > "$S/out" 2>&1
  RC=$?
  cat "$S/out" >> "$ALL_OUTPUT"
  cat "$S/stub/curl.argv" "$S/stub/certbot.log" "$S/stub/flock.log" >> "$ALL_ARGV" 2>/dev/null
  cat "$S/stub/env" >> "$ALL_ENV" 2>/dev/null
  return 0
}
list() { # list <name>...   the API answers 200 with these hostnames
  if [ $# -eq 0 ]; then printf '{"hostnames":[]}' > "$S/stub/body"; return; fi
  printf '%s\0' "$@" | jq -R -s -c '{hostnames: (split("\u0000")[:-1])}' > "$S/stub/body"
}
certbot_count() { cat "$S/stub/certbot.log" 2>/dev/null | grep -c "^$1 " || true; }   # 0 when certbot never ran
certonly_count() { certbot_count certonly; }
delete_count()   { certbot_count delete; }
reset_certbot_log() { rm -f "$S/stub/certbot.log"; }
ago() { mkdir -p "$S/state/unlisted"; echo "$(($(date +%s) - $2 * 86400))" > "$S/state/unlisted/$1"; }   # <name> <days>: unlisted that long ago
ago_in() { mkdir -p "$S/state/$1"; echo "$(($(date +%s) - $3))" > "$S/state/$1/$2"; }                       # <marker kind> <name> <seconds>
marker_age() { echo $(($(date +%s) - $(cat "$S/state/failed/$1"))); }
later() { echo $(($(cat "$S/state/failed/$1") - $2)) > "$S/state/failed/$1"; }                                 # <name> <seconds>: as if that much time passed
entries() { (cd "$CERTS" 2>/dev/null && ls -A | sort | tr '\n' ' '); }
mode_of() { ls -ld "$1" | cut -c1-10; }
group_of() { ls -ld "$1" | awk '{print $4}'; }
snapshot() { # every file, link, mode, time and content under the certificate trees
  (cd "$S" && find nginx le | sort | while IFS= read -r p; do ls -ldi "$p"; if [ -f "$p" ]; then cksum < "$p"; fi; done)
}
has() { [ -f "$CERTS/$1/fullchain.pem" ] && [ -f "$CERTS/$1/privkey.pem" ]; }
same() { cmp -s "$1" "$2"; }

# =====================================================================================================================
new_sandbox "b: a listed name gets a certificate"
list www.shop.example
run
check_eq "exit status" 0 "$RC"
check "certificate installed" has www.shop.example
check "certificate is certbot's" same "$CERTS/www.shop.example/fullchain.pem" "$LE/live/luran-custom-www.shop.example/fullchain.pem"
check "key is certbot's" same "$CERTS/www.shop.example/privkey.pem" "$LE/live/luran-custom-www.shop.example/privkey.pem"
check "installed files are copies, not links" test ! -L "$CERTS/www.shop.example/privkey.pem"
check_eq "certificate mode 640" "-rw-r-----" "$(mode_of "$CERTS/www.shop.example/fullchain.pem")"
check_eq "key mode 640" "-rw-r-----" "$(mode_of "$CERTS/www.shop.example/privkey.pem")"
check_eq "name directory mode 750" "drwxr-x---" "$(mode_of "$CERTS/www.shop.example")"
check_eq "customer-certs mode 750" "drwxr-x---" "$(mode_of "$CERTS")"
check_eq "key group" "$GROUP" "$(group_of "$CERTS/www.shop.example/privkey.pem")"
check_eq "one issuance" 1 "$(certonly_count)"
check "certbot is called with exactly these arguments" grep -qxF \
  "certonly --non-interactive --config-dir $LE --webroot -w $S/www/luran-acme --cert-name luran-custom-www.shop.example -d www.shop.example --keep-until-expiring" "$S/stub/certbot.log"
check_eq "webroot is readable by nginx" "drwxr-xr-x" "$(mode_of "$S/www/luran-acme")"
check "the list is fetched from the internal endpoint" grep -q 'http://127.0.0.1:8000/api/v1/internal/site-domains/certificates' "$S/stub/curl.argv"
check "curl ignores ~/.curlrc (-q first)" grep -q '^curl -q ' "$S/stub/curl.argv"
check_not "curl does not follow redirects" grep -qE ' (-L|--location)( |$)' "$S/stub/curl.argv"
check "the key reaches curl through a config file" grep -qxF "header = \"X-Edge-Key: $KEY\"" "$S/stub/curl.config"
check "a non-blocking lock is taken" grep -q '^flock -n ' "$S/stub/flock.log"
check_eq "no temporary files are left (the curl config holds the key)" "" "$(ls -A "$S/tmp")"
reset_certbot_log
before="$(snapshot)"
run
check_eq "second run: exit status" 0 "$RC"
check_eq "second run: certbot is not called for a certificate that is not due" 0 "$(certonly_count)"
check_eq "second run: nothing rewritten" "$before" "$(snapshot)"

# =====================================================================================================================
new_sandbox "a: a bad list changes nothing"
list a.example.com gone.example.com
run
check "seed a" has a.example.com
check "seed gone" has gone.example.com
reset_certbot_log
before="$(snapshot)"
refused() { # refused <label> <curl exit> <http code> <body>
  printf '%s' "$2" > "$S/stub/curl_exit"; printf '%s' "$3" > "$S/stub/code"; printf '%s' "$4" > "$S/stub/body"
  run
  check_not "$1: exit status is non-zero" test "$RC" = 0
  check_eq "$1: no file added or removed" "$before" "$(snapshot)"
  check_eq "$1: certbot not called" "" "$(cat "$S/stub/certbot.log" 2>/dev/null)"
}
EMPTY='{"hostnames":[]}'
refused "connection refused" 7 000 "$EMPTY"
refused "timeout" 28 000 "$EMPTY"
refused "partial transfer" 18 200 "$EMPTY"
for code in 204 301 302 401 403 404 429 500 502 503; do refused "HTTP $code" 0 "$code" "$EMPTY"; done
refused "empty body" 0 200 ""
refused "not JSON" 0 200 "<html>bad gateway</html>"
refused "truncated JSON" 0 200 '{"hostnames":['
refused "JSON null" 0 200 'null'
refused "a bare array" 0 200 '[]'
refused "no hostnames" 0 200 '{}'
refused "hostnames is a string" 0 200 '{"hostnames":"a.example.com"}'
refused "hostnames is null" 0 200 '{"hostnames":null}'
refused "hostnames is an object" 0 200 '{"hostnames":{}}'
refused "a number among the names" 0 200 '{"hostnames":["a.example.com",1]}'
refused "a null among the names" 0 200 '{"hostnames":[null]}'
refused "two documents" 0 200 '{"hostnames":[]}{"hostnames":[]}'
refused "valid JSON then rubbish" 0 200 '{"hostnames":[]} x'
refused "a list with no usable name" 0 200 '{"hostnames":["https://a.example.com","A.EXAMPLE.COM"]}'

# =====================================================================================================================
new_sandbox "c: hostile names are skipped"
long_label="$(printf 'a%.0s' $(seq 1 64)).example.com"
long_name="$(printf 'abcdefghi.%.0s' $(seq 1 26))com"   # 263 characters
list good.example.com '../x' 'a b' '../../etc/passwd' 'a/b.com' '-a.example.com' 'a-.example.com' 'a.-b.com' 'a..b.com' '.a.com' 'a.com.' \
  'UPPER.example.com' 'localhost' '_none' 'a_b.example.com' '*.example.com' 'a.com,b.com' 'a.com;id' '$(id).com' \
  "$(printf 'ok.example.com\nevil.example.com')" 'é.example.com' '' '--cert-name' "$long_label" "$long_name" 'xn--bcher-kva.example.com'
run
check_eq "exit status" 0 "$RC"
check_eq "only the two valid names have directories" "good.example.com xn--bcher-kva.example.com " "$(entries)"
check_eq "only the two valid names reach certbot" 2 "$(certonly_count)"
check_eq "only the two valid lineages exist" "luran-custom-good.example.com luran-custom-xn--bcher-kva.example.com " "$(ls "$LE/live" | sort | tr '\n' ' ')"
check_not "nothing escaped the certificate directory" test -e "$S/nginx/x"
check_eq "nothing else appeared next to customer-certs" "customer-certs" "$(ls -A "$S/nginx")"
check "the skip is reported as a count" grep -q 'skipped [0-9]* entr' "$S/out"
check_not "hostile names are not echoed into the log" grep -q 'passwd' "$S/out"

# =====================================================================================================================
new_sandbox "d: removed names, and nothing that is not ours"
# Certificates of other projects on the same machine, with names that look as close to ours as they can.
for other in staging-sites.luranai.com api.luranai.com other-project.example.org luran-custom luran-customer.example.com gone.example.com; do
  mkdir -p "$LE/live/$other"; cp "$TOP/fix/long/fullchain.pem" "$TOP/fix/long/privkey.pem" "$LE/live/$other/"; : > "$LE/renewal/$other.conf"
done
: > "$LE/renewal/luran-custom-.conf"; : > "$LE/renewal/luran-custom-not_a_name.conf"
list keep.example.com gone.example.com
run
mkdir -p "$CERTS/_none" "$CERTS/notes.example.com" "$S/outside"
echo mine > "$CERTS/_none/readme"
echo mine > "$CERTS/notes.example.com/unrelated.txt"          # not something this script writes
echo precious > "$S/outside/fullchain.pem"; echo precious > "$S/outside/privkey.pem"
ln -s "$S/outside" "$CERTS/linked.example.com"                 # a link out of customer-certs
# a lineage whose issuance succeeded but never got installed, and whose name is no longer listed
mkdir -p "$LE/live/luran-custom-orphan.example.com"; : > "$LE/renewal/luran-custom-orphan.example.com.conf"
foreign() { (cd "$LE" && for o in staging-sites.luranai.com api.luranai.com other-project.example.org luran-custom luran-customer.example.com gone.example.com; do cksum "live/$o/fullchain.pem" "live/$o/privkey.pem" "renewal/$o.conf"; done); }
before_foreign="$(foreign)"
reset_certbot_log
list keep.example.com
run
check "the listed name stays" has keep.example.com
check_not "the removed name's directory is gone at once" test -e "$CERTS/gone.example.com"
check "its certbot certificate is kept for now" test -e "$LE/live/luran-custom-gone.example.com/privkey.pem"
check_eq "no certbot delete yet" 0 "$(delete_count)"
check "the time it was unlisted is noted" test -f "$S/state/unlisted/gone.example.com"
check "a directory that is not a hostname is left alone" test -f "$CERTS/_none/readme"
check "a directory with files we did not write is not emptied" test -f "$CERTS/notes.example.com/unrelated.txt"
check "files behind a link are not removed" test -f "$S/outside/privkey.pem"
check "files behind a link are not removed (certificate)" test -f "$S/outside/fullchain.pem"
check_not "the link itself, for an unlisted name, is removed" test -L "$CERTS/linked.example.com"

# A week later. Also a forged note for names that are not ours: it must lead nowhere.
for n in gone.example.com orphan.example.com staging-sites.luranai.com api.luranai.com other-project.example.org; do ago "$n" 8; done
reset_certbot_log
run
check_not "after 7 days the removed name's lineage is deleted" test -e "$LE/live/luran-custom-gone.example.com"
check_not "and the orphan lineage" test -e "$LE/renewal/luran-custom-orphan.example.com.conf"
check "certbot delete names our lineage" grep -qxF "delete --non-interactive --config-dir $LE --cert-name luran-custom-gone.example.com" "$S/stub/certbot.log"
check_eq "exactly the two unlisted lineages are deleted" 2 "$(delete_count)"
check_not "certbot never deletes without our prefix" grep -qvE '^delete .* --cert-name luran-custom-[a-z0-9][a-z0-9.-]*$' "$S/stub/certbot.log"
check_eq "every other certificate on the machine is untouched" "$before_foreign" "$(foreign)"
check "a lineage with our prefix but no valid name is left alone" test -e "$LE/renewal/luran-custom-not_a_name.conf"
check_eq "no notes are left" "" "$(ls -A "$S/state/unlisted")"

reset_certbot_log
list
run
check_not "an empty list stops serving the last customer domain at once" test -e "$CERTS/keep.example.com"
check "but keeps its certificate" test -e "$LE/live/luran-custom-keep.example.com/privkey.pem"
check_eq "nothing deleted" 0 "$(delete_count)"
ago keep.example.com 8
run
check_not "until a week has passed" test -e "$LE/live/luran-custom-keep.example.com"
check_eq "only that lineage is deleted" 1 "$(delete_count)"
check_eq "still every other certificate is untouched" "$before_foreign" "$(foreign)"

# =====================================================================================================================
new_sandbox "d3: a name that comes back"
list back.example.com stays.example.com
run
check "seed" has back.example.com
list stays.example.com; run
check_not "unlisted: not served" test -e "$CERTS/back.example.com"
ago back.example.com 6
reset_certbot_log
list back.example.com stays.example.com; run
check "listed again: served" has back.example.com
check "with the certificate it had" same "$CERTS/back.example.com/fullchain.pem" "$LE/live/luran-custom-back.example.com/fullchain.pem"
check_eq "without certbot" "" "$(cat "$S/stub/certbot.log" 2>/dev/null)"
check_not "the note is cleared" test -e "$S/state/unlisted/back.example.com"
list stays.example.com; run
ago back.example.com 6
run
check_eq "unlisted again, the week starts over: still kept after 6 days" 0 "$(delete_count)"
now_s="$(date +%s)"
echo "$((now_s - 604800 + 600))" > "$S/state/unlisted/back.example.com"; run
check_eq "10 minutes short of 7 days: kept" 0 "$(delete_count)"
echo "rubbish" > "$S/state/unlisted/back.example.com"; run
check_eq "an unreadable note deletes nothing" 0 "$(delete_count)"
check "and is written again" grep -qE '^[0-9]+$' "$S/state/unlisted/back.example.com"
echo "$((now_s - 604800 - 1))" > "$S/state/unlisted/back.example.com"; run
check_eq "past 7 days: exactly one delete" 1 "$(delete_count)"
check "of the exact prefixed name" grep -qxF "delete --non-interactive --config-dir $LE --cert-name luran-custom-back.example.com" "$S/stub/certbot.log"
check "the listed name is untouched" has stays.example.com
ago stays.example.com 30
reset_certbot_log; run
check_eq "a note left for a listed name never deletes it" 0 "$(delete_count)"
check_not "and is removed" test -e "$S/state/unlisted/stays.example.com"

new_sandbox "d4: a failed list does not start or finish the week"
list a.example.com; run
printf '500' > "$S/stub/code"; list; run
check_not "no note from a failed list" test -e "$S/state/unlisted/a.example.com"
printf '200' > "$S/stub/code"; list; run
ago a.example.com 8
printf '500' > "$S/stub/code"; reset_certbot_log; run
check_eq "no delete on a failed list" 0 "$(delete_count)"
check "certificate kept" test -e "$LE/live/luran-custom-a.example.com/privkey.pem"

# =====================================================================================================================
new_sandbox "d2: customer-certs must be a directory of that name"
mkdir -p "$LE/live/staging-sites.luranai.com"; cp "$TOP/fix/long/fullchain.pem" "$TOP/fix/long/privkey.pem" "$LE/live/staging-sites.luranai.com/"
list
CERTS="$LE/live"; run
check_not "LURAN_CERT_DIR=/etc/letsencrypt/live is refused" test "$RC" = 0
check "and nothing is removed" test -f "$LE/live/staging-sites.luranai.com/privkey.pem"
CERTS="$S/nginx/customer-certs"; ln -s "$LE/live" "$CERTS"; run
check_not "a customer-certs that is a link is refused" test "$RC" = 0
check "and nothing is removed through it" test -f "$LE/live/staging-sites.luranai.com/privkey.pem"

# =====================================================================================================================
new_sandbox "e: at most 10 certificates a run"
names=""; for i in $(seq 10 34); do names="$names n$i.example.com"; done
list $names
run; check_eq "first run" 10 "$(certonly_count)"; check_eq "first run exit" 0 "$RC"
reset_certbot_log; run; check_eq "second run" 10 "$(certonly_count)"
reset_certbot_log; run; check_eq "third run" 5 "$(certonly_count)"
reset_certbot_log; run; check_eq "fourth run" 0 "$(certonly_count)"
check_eq "all 25 are installed" 25 "$(ls "$CERTS" | wc -l | tr -d ' ')"

new_sandbox "e2: the cap also counts failures"
names=""; for i in $(seq 10 34); do names="$names n$i.example.com"; : > "$S/stub/fail/n$i.example.com"; done
list $names
run; check_eq "first run" 10 "$(certonly_count)"
reset_certbot_log; run; check_eq "second run takes the next ten" 10 "$(certonly_count)"
check_not "not the ones that just failed" grep -q -- '-d n10.example.com ' "$S/stub/certbot.log"

# =====================================================================================================================
new_sandbox "f: a failed name waits an hour"
: > "$S/stub/fail/bad.example.com"
list bad.example.com good.example.com
run
check_eq "a certificate failure is not a failed run" 0 "$RC"
check "the other name is served" has good.example.com
check_not "no files for the failed name" test -e "$CERTS/bad.example.com"
check "the failure is logged" grep -q 'bad.example.com' "$S/out"
reset_certbot_log; run
check_eq "not retried straight away" 0 "$(certonly_count)"
echo "$(($(date +%s) - 3500))" > "$S/state/failed/bad.example.com"
run; check_eq "not retried after 58 minutes" 0 "$(certonly_count)"
echo "$(($(date +%s) - 3601))" > "$S/state/failed/bad.example.com"
rm "$S/stub/fail/bad.example.com"
run
check_eq "retried after an hour" 1 "$(certonly_count)"
check "and then served" has bad.example.com
check_not "the wait is forgotten" test -e "$S/state/failed/bad.example.com"

# =====================================================================================================================
new_sandbox "renewal"
list due.example.com fine.example.com
run
check "seed" has fine.example.com
cp "$TOP/fix/short/fullchain.pem" "$LE/archive/luran-custom-due.example.com/fullchain1.pem"
cp "$TOP/fix/short/privkey.pem" "$LE/archive/luran-custom-due.example.com/privkey1.pem"
# certbot.timer renewed this one by itself
cp "$TOP/fix/long2/fullchain.pem" "$LE/archive/luran-custom-fine.example.com/fullchain1.pem"
cp "$TOP/fix/long2/privkey.pem" "$LE/archive/luran-custom-fine.example.com/privkey1.pem"
reset_certbot_log
run
check_eq "certbot is called only for the one expiring within 30 days" 1 "$(certonly_count)"
check "for that one" grep -q -- '-d due.example.com ' "$S/stub/certbot.log"
check "the renewed certificate is copied without certbot" same "$TOP/fix/long2/fullchain.pem" "$CERTS/fine.example.com/fullchain.pem"
check "with its key" same "$TOP/fix/long2/privkey.pem" "$CERTS/fine.example.com/privkey.pem"
check_eq "copy keeps mode 640" "-rw-r-----" "$(mode_of "$CERTS/fine.example.com/privkey.pem")"
check "the new certificate of the due name is installed" same "$TOP/fix/long/fullchain.pem" "$CERTS/due.example.com/fullchain.pem"

new_sandbox "renewal that fails keeps what is there"
echo short > "$S/stub/issue_kind"
list due.example.com
run
check "seed (a certificate inside the window)" has due.example.com
rm -f "$S/state/failed/due.example.com"
: > "$S/stub/fail/due.example.com"; : > "$S/stub/fail/new.example.com"
list due.example.com new.example.com
run
check_eq "exit status" 0 "$RC"
check "the existing certificate is still installed" same "$TOP/fix/short/fullchain.pem" "$CERTS/due.example.com/fullchain.pem"
check_eq "nothing was deleted" 0 "$(delete_count)"
printf '7' > "$S/stub/curl_exit"; run
check "a failed list fetch keeps it too" has due.example.com

new_sandbox "certbot keeps a certificate that is still inside the window"
echo short > "$S/stub/issue_kind"
list due.example.com
run; reset_certbot_log; run
check_eq "it is not asked again for an hour" 0 "$(certonly_count)"
check "and stays installed" has due.example.com

new_sandbox "new names come before renewals"
echo short > "$S/stub/issue_kind"
names=""; for i in $(seq 10 21); do names="$names a$i.example.com"; done
list $names; run; run
rm -rf "$S/state/failed"; mkdir -p "$S/state/failed"; reset_certbot_log
list $names zz-new.example.com; run
check "the name with no certificate gets one in the first run" has zz-new.example.com
check_eq "still ten calls" 10 "$(certonly_count)"

new_sandbox "a mismatched pair is never installed"
list shop.example.com; run
cp "$TOP/fix/long2/fullchain.pem" "$LE/archive/luran-custom-shop.example.com/fullchain1.pem"   # certificate changed, key not yet
run
check_not "the run reports it" test "$RC" = 0
check "the old certificate stays" same "$TOP/fix/long/fullchain.pem" "$CERTS/shop.example.com/fullchain.pem"
check "with the old key" same "$TOP/fix/long/privkey.pem" "$CERTS/shop.example.com/privkey.pem"
check_eq "no half-written files" "fullchain.pem privkey.pem " "$(ls -A "$CERTS/shop.example.com" | tr '\n' ' ')"

# =====================================================================================================================
new_sandbox "h: certbot is busy (certbot.timer holds its lock)"
: > "$S/stub/busy"
list a.example.com b.example.com c.example.com
run
check_eq "it is not an error" 0 "$RC"
check_eq "no further name is tried in this run" 1 "$(certonly_count)"
check_eq "only the name that was tried waits" "a.example.com" "$(ls -A "$S/state/failed")"
check "for 5 minutes, not the hour: 55 of the 60 minutes are already counted" test "$(marker_age a.example.com)" -ge 3300
check "and not less than 5 minutes" test "$(marker_age a.example.com)" -le 3330
rm "$S/stub/busy"; reset_certbot_log; run
check_eq "the next run gets the others" 2 "$(certonly_count)"
check_not "the tried name still waits" has a.example.com
later a.example.com 301; reset_certbot_log; run
check_eq "5 minutes later it is asked again" 1 "$(certonly_count)"
check "served" has a.example.com

# A customer's own web server chooses part of certbot's output (the challenge response it quotes).
BUSY="Another instance of Certbot is already running."
hostile() { # hostile <label> <certbot output line>...
  local label="$1"; shift
  new_sandbox "h2: $label"
  printf '%s\n' "$@" > "$S/stub/says/a.example.com"
  list a.example.com b.example.com
  run
  check "the other name is still served" has b.example.com
  check "it counts as this name's failure" grep -q 'could not get a certificate for a.example.com' "$S/out"
  check_not "nobody is told certbot is busy" grep -q 'cert-sync: certbot is busy' "$S/out"
  check "the full hour wait applies" test "$(marker_age a.example.com)" -lt 60
}
hostile "the phrase quoted inside a line" "urn:ietf:params:acme:error:unauthorized \"$BUSY\""
hostile "a line of its own in an error detail" "  Detail: 203.0.113.7: Invalid response from http://a.example.com/x: \"" "$BUSY" "\""
hostile "a line of its own beside 'Challenge failed'" "Challenge failed for domain a.example.com" "$BUSY"
hostile "a line of its own beside 'failed to authenticate'" "Certbot failed to authenticate some domains (authenticator: webroot)." "$BUSY"

# =====================================================================================================================
new_sandbox "i: the wait is noted before certbot is called"
list a.example.com
run
check "the marker exists while certbot works" grep -qx a.example.com "$S/stub/marked_before_call"
check_eq "and is cleared on success" "" "$(ls -A "$S/state/failed")"
check "certbot runs under a hard time limit" grep -q '^timeout -k 10 120 certbot certonly ' "$S/stub/timeout.log"

new_sandbox "i2: a run killed while certbot works still backs off"
: > "$S/stub/kill/a.example.com"
list a.example.com
{ run; } 2>/dev/null
check_not "the run died" test "$RC" = 0
check "the name is marked" test -f "$S/state/failed/a.example.com"
rm "$S/stub/kill/a.example.com"; reset_certbot_log; run
check_eq "so the next run does not hammer the certificate authority" 0 "$(certonly_count)"

new_sandbox "i3: certbot that hangs is cut off and counts as a failure"
: > "$S/stub/hang/a.example.com"
list a.example.com b.example.com
run
check_eq "exit status" 0 "$RC"
check "the other name is served" has b.example.com
check "the hung name waits" test -f "$S/state/failed/a.example.com"

new_sandbox "i4: no new certificate request late in a run"
list a.example.com; run
cp "$TOP/fix/long2/fullchain.pem" "$LE/archive/luran-custom-a.example.com/fullchain1.pem"
cp "$TOP/fix/long2/privkey.pem" "$LE/archive/luran-custom-a.example.com/privkey1.pem"
list a.example.com b.example.com; reset_certbot_log
WINDOW=0; run; WINDOW=""
check_eq "no certbot call once the window has passed" 0 "$(certonly_count)"
check_eq "exit status" 0 "$RC"
check "certificates are still copied" same "$TOP/fix/long2/fullchain.pem" "$CERTS/a.example.com/fullchain.pem"
check_eq "nothing is marked failed" "" "$(ls -A "$S/state/failed")"
names=""; for i in $(seq 10 17); do names="$names s$i.example.com"; done
list a.example.com $names; : > "$S/stub/slow"; reset_certbot_log
WINDOW=4; run; WINDOW=""
slow_calls="$(certonly_count)"
check "a slow run stops starting new requests (got $slow_calls of 8)" test "$slow_calls" -ge 1 -a "$slow_calls" -le 4

# =====================================================================================================================
new_sandbox "j: certbot saves the certificate under another name (broken renewal file)"
: > "$S/stub/broken_conf/a.example.com"
list a.example.com b.example.com
run
check_not "the run fails, so someone sees it" test "$RC" = 0
check "and says what is wrong" grep -q 'luran-custom-a.example.com.*renewal' "$S/out"
check "the other name is served" has b.example.com
check_not "nothing is installed for the broken one" test -e "$CERTS/a.example.com"
reset_certbot_log; run
check_eq "not asked again" 0 "$(certonly_count)"
ago_in broken a.example.com 7200; run
check_eq "not after two hours either" 0 "$(certonly_count)"
ago_in broken a.example.com 86401; rm "$S/stub/broken_conf/a.example.com"; run
check_eq "asked again after a day" 1 "$(certonly_count)"
check "and served" has a.example.com

new_sandbox "j2: the same during a renewal"
list a.example.com; run
cp "$TOP/fix/short/fullchain.pem" "$LE/archive/luran-custom-a.example.com/fullchain1.pem"
cp "$TOP/fix/short/privkey.pem" "$LE/archive/luran-custom-a.example.com/privkey1.pem"
: > "$S/stub/broken_conf/a.example.com"; reset_certbot_log
run
check_eq "one request" 1 "$(certonly_count)"
check_not "the run fails" test "$RC" = 0
check "what was there stays" same "$TOP/fix/short/fullchain.pem" "$CERTS/a.example.com/fullchain.pem"
ago_in failed a.example.com 7200; reset_certbot_log; run
check_eq "not one more lineage an hour later" 0 "$(certonly_count)"

new_sandbox "j3: an old stray lineage does not flag a healthy renewal"
list a.example.com; run
: > "$LE/renewal/luran-custom-a.example.com-0001.conf"
cp "$TOP/fix/short/fullchain.pem" "$LE/archive/luran-custom-a.example.com/fullchain1.pem"
cp "$TOP/fix/short/privkey.pem" "$LE/archive/luran-custom-a.example.com/privkey1.pem"
run
check_eq "exit status" 0 "$RC"
check_not "not marked broken" test -e "$S/state/broken/a.example.com"
check "renewed" same "$TOP/fix/long/fullchain.pem" "$CERTS/a.example.com/fullchain.pem"

# =====================================================================================================================
new_sandbox "k: without a list, what is already served stays fresh"
list a.example.com b.example.com gone.example.com left.example.com; run
list a.example.com b.example.com; run          # gone and left: unlisted, directories removed, lineages kept
ago gone.example.com 8
mkdir -p "$CERTS/left.example.com"; echo mine > "$CERTS/left.example.com/notes.txt"   # a directory that is not being served
cp "$TOP/fix/long2/fullchain.pem" "$LE/archive/luran-custom-a.example.com/fullchain1.pem"   # certbot.timer renewed a
cp "$TOP/fix/long2/privkey.pem" "$LE/archive/luran-custom-a.example.com/privkey1.pem"
cp "$TOP/fix/short/fullchain.pem" "$LE/archive/luran-custom-b.example.com/fullchain1.pem"   # b is due
cp "$TOP/fix/short/privkey.pem" "$LE/archive/luran-custom-b.example.com/privkey1.pem"
reset_certbot_log
note_before="$(cat "$S/state/unlisted/gone.example.com")"; entries_before="$(entries)"
printf '500' > "$S/stub/code"; run
check_not "the run still fails" test "$RC" = 0
check "a's renewed certificate flows" same "$TOP/fix/long2/fullchain.pem" "$CERTS/a.example.com/fullchain.pem"
check "with its key" same "$TOP/fix/long2/privkey.pem" "$CERTS/a.example.com/privkey.pem"
check_eq "no certbot call, not even for the due name" "" "$(cat "$S/stub/certbot.log" 2>/dev/null)"
check_eq "no name added or removed" "$entries_before" "$(entries)"
check_not "nothing written into a directory that was not being served" test -e "$CERTS/left.example.com/fullchain.pem"
check_eq "the 7 day clock is untouched" "$note_before" "$(cat "$S/state/unlisted/gone.example.com")"
check_not "no new clock" test -e "$S/state/unlisted/a.example.com"
cp "$TOP/fix/long/fullchain.pem" "$LE/archive/luran-custom-a.example.com/fullchain1.pem"
cp "$TOP/fix/long/privkey.pem" "$LE/archive/luran-custom-a.example.com/privkey1.pem"
printf '200' > "$S/stub/code"; printf '<html>' > "$S/stub/body"; run
check "the same when the list cannot be parsed" same "$TOP/fix/long/fullchain.pem" "$CERTS/a.example.com/fullchain.pem"
printf '7' > "$S/stub/curl_exit"
cp "$TOP/fix/long2/fullchain.pem" "$LE/archive/luran-custom-a.example.com/fullchain1.pem"
cp "$TOP/fix/long2/privkey.pem" "$LE/archive/luran-custom-a.example.com/privkey1.pem"
run
check "and when the API cannot be reached" same "$TOP/fix/long2/fullchain.pem" "$CERTS/a.example.com/fullchain.pem"

# =====================================================================================================================
new_sandbox "runs do not overlap"
list shop.example.com
: > "$S/stub/locked"
run
check_eq "a second run exits quietly" 0 "$RC"
check_not "without fetching" test -e "$S/stub/curl.argv"
check_not "without certificates" test -e "$CERTS/shop.example.com"

# =====================================================================================================================
new_sandbox "the env file"
list
env_refused() { # env_refused <label>
  rm -f "$S/stub/curl.argv"; run
  check_not "$1: refused" test "$RC" = 0
  check_not "$1: no request is made" test -e "$S/stub/curl.argv"
}
chmod 640 "$S/env"; env_refused "group readable"
chmod 604 "$S/env"; env_refused "world readable"
chmod 600 "$S/env"
printf 'LURAN_CERT_API=http://127.0.0.1:8000\n' > "$S/env"; env_refused "no key"
printf 'LURAN_EDGE_KEY=%s\n' "$KEY" > "$S/env"; env_refused "no API"
printf 'LURAN_CERT_API=http://api.example.com\nLURAN_EDGE_KEY=%s\n' "$KEY" > "$S/env"; env_refused "plain http to another machine"
printf 'LURAN_CERT_API=http://127.0.0.1.example.com\nLURAN_EDGE_KEY=%s\n' "$KEY" > "$S/env"; env_refused "a name that only looks like loopback"
printf 'LURAN_CERT_API=http://127.0.0.1:8000@example.com\nLURAN_EDGE_KEY=%s\n' "$KEY" > "$S/env"; env_refused "user info in the URL"
printf 'LURAN_CERT_API=http://127.0.0.1:8000\nLURAN_EDGE_KEY=%s"\\nurl = http://example.com\n' "$KEY" > "$S/env"; env_refused "a key that would add curl options"
rm "$S/env"; env_refused "missing file"
printf '# comment\r\nLURAN_CERT_API="https://api.example.com/"\r\nLURAN_EDGE_KEY=\x27%s\x27' "$KEY" > "$S/env"; chmod 600 "$S/env"
rm -f "$S/stub/curl.argv"; run
check_eq "quotes, CRLF, https and a trailing slash are fine" 0 "$RC"
check "the URL has one slash" grep -q 'https://api.example.com/api/v1/internal/site-domains/certificates' "$S/stub/curl.argv"
check "the key is unquoted" grep -qxF "header = \"X-Edge-Key: $KEY\"" "$S/stub/curl.config"
printf 'LURAN_CERT_API=$(touch %s/executed)\nLURAN_EDGE_KEY=%s\n' "$S" "$KEY" > "$S/env"; run
check_not "the env file is read, never executed" test -e "$S/executed"

# =====================================================================================================================
CASE="g: the key is never shown"; S=""
check "curl was run (the check below is not vacuous)" grep -q '^curl ' "$ALL_ARGV"
check "certbot was run" grep -q '^certonly ' "$ALL_ARGV"
check_not "not in any argument list" grep -qF "$KEY" "$ALL_ARGV"
check_not "not in any output" grep -qF "$KEY" "$ALL_OUTPUT"
check_not "not in the environment of curl or certbot" grep -qF "$KEY" "$ALL_ENV"
CASE="g: with bash -x"; new_sandbox "g: with bash -x"
list shop.example.com
env PATH="$BIN:$PATH" STUB_DIR="$S/stub" STUB_STATE="$S/state" TMPDIR="$S/tmp" LURAN_CERT_SYNC_ENV="$S/env" LURAN_CERT_DIR="$CERTS" LURAN_LE_DIR="$LE" \
  LURAN_ACME_WEBROOT="$S/www/luran-acme" LURAN_CERT_STATE_DIR="$S/state" LURAN_CERT_GROUP="$GROUP" "$BASH" -x "$SCRIPT" > "$S/out" 2>&1
check "it still works" has shop.example.com
check_not "tracing the script does not print the key" grep -qF "$KEY" "$S/out"

echo "cert-sync.test: $PASSED passed, $FAILED failed"
[ "$FAILED" = 0 ]
