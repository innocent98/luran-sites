#!/usr/bin/env bash
# Certificates for customer domains at the edge. Runs as root every 2 minutes (deploy/systemd/luran-cert-sync.*),
# installed as /usr/local/sbin/luran-cert-sync. nginx side: deploy/edge/luran-sites-custom.conf.
#
# One run: ask the API which hostnames may hold a certificate; remove the files of names no longer listed; get a certificate (certbot,
# HTTP-01 webroot) for names that have none or one expiring within 30 days; copy certbot's files where nginx reads them.
#
# A name that drops off the list loses its customer-certs/ directory in that run (no new TLS handshake succeeds; open connections
# and resumed sessions survive a while, and content stops because the renderer asks the API), but its certbot
# certificate is deleted only after 7 days off the list: a wrong or restored database can answer with a short or empty list, and
# issuing everything again would run into Let's Encrypt's rate limits. A name listed again within the week is served from the
# certificate it had.
#
# This host holds OTHER projects' certificates. The only things this script ever removes are
#   - certbot certificates called luran-custom-<hostname>, and
#   - fullchain.pem / privkey.pem inside customer-certs/<hostname>/ (then that directory, if it is empty).
# A list it cannot fully trust (no 200, not the expected JSON, no usable name in a non-empty list) adds and removes no name:
# only the copies of names already served are refreshed (certbot.timer goes on renewing them), and the run exits non-zero.
# A valid EMPTY list is obeyed: the files of every customer domain are removed, on purpose.
#
# Needs: bash, curl, jq, openssl, certbot (with an account already registered), flock, timeout.
# Env file (/etc/luran-cert-sync.env, root:root, mode 600), read as data and never executed:
#   LURAN_CERT_API=http://127.0.0.1:8000     # base URL of the API; plain http only to this machine
#   LURAN_EDGE_KEY=...                       # one of the API's SITE_DOMAIN_ASK_KEYS; never printed, never in argv
set +x   # tracing would print the key
set -euo pipefail
export LC_ALL=C
umask 077
SECONDS=0   # how long this run has taken

# Overridable for the tests (deploy/cert-sync.test.sh); the defaults are what runs on the VPS.
ENV_FILE="${LURAN_CERT_SYNC_ENV:-/etc/luran-cert-sync.env}"
CERT_DIR="${LURAN_CERT_DIR:-/etc/nginx/customer-certs}"
LE_DIR="${LURAN_LE_DIR:-/etc/letsencrypt}"
WEBROOT="${LURAN_ACME_WEBROOT:-/var/www/luran-acme}"
STATE_DIR="${LURAN_CERT_STATE_DIR:-/var/lib/luran-cert-sync}"
CERT_GROUP="${LURAN_CERT_GROUP:-www-data}"   # nginx's workers read the certificate at each handshake

PREFIX="luran-custom-"      # every certbot certificate this script owns, and the only ones it may delete
MAX_ISSUE=10                # certbot issuance calls per run
RETRY_AFTER=3600            # seconds a failed name waits
BROKEN_AFTER=86400          # seconds a name waits when certbot saved its certificate under another name
BUSY_AFTER=300              # seconds a name waits when certbot was busy
ISSUE_WINDOW="${LURAN_CERT_ISSUE_WINDOW:-90}"   # no new certbot call after this many seconds of the run
CERTBOT_LIMIT=120           # one certbot call is cut off after this (worst run: about 20 + 90 + 130 seconds)
RENEW_WINDOW=2592000        # 30 days
DELETE_AFTER=604800         # 7 days off the list before certbot's certificate is deleted
HOST_RE='^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$'

log() { printf 'cert-sync: %s\n' "$*"; }
die() { printf 'cert-sync: %s\n' "$*" >&2; exit 1; }

# --- settings -------------------------------------------------------------------------------------------------------
# The only deletions happen under CERT_DIR: insist that it is a real directory with our name, never (say) certbot's live/.
case "$CERT_DIR" in
  /*/customer-certs) ;;
  *) die "LURAN_CERT_DIR must be an absolute path ending in /customer-certs" ;;
esac
[ ! -L "$CERT_DIR" ] || die "$CERT_DIR must not be a symbolic link"
[[ $ISSUE_WINDOW =~ ^[0-9]{1,5}$ ]] || die "LURAN_CERT_ISSUE_WINDOW must be a number of seconds"
for tool in curl jq openssl certbot flock timeout; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed"
done

unset LURAN_CERT_API LURAN_EDGE_KEY api_base edge_key   # so no inherited export attribute can hand the key to curl or certbot
[ -f "$ENV_FILE" ] || die "env file $ENV_FILE not found"
[ -O "$ENV_FILE" ] || die "env file $ENV_FILE must belong to the user running this"
[ -z "$(find -H "$ENV_FILE" -prune \( -perm -040 -o -perm -004 -o -perm -020 -o -perm -002 \) -print)" ] \
  || die "env file $ENV_FILE is open to others: chmod 600"

api_base=""; edge_key=""
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  case "$line" in
    LURAN_CERT_API=*|LURAN_EDGE_KEY=*) ;;
    *) continue ;;
  esac
  value="${line#*=}"
  case "$value" in
    \"*\") value="${value#\"}"; value="${value%\"}" ;;
    \'*\') value="${value#\'}"; value="${value%\'}" ;;
  esac
  case "$line" in
    LURAN_CERT_API=*) api_base="$value" ;;
    *) edge_key="$value" ;;
  esac
done < "$ENV_FILE"
unset line value

api_re='^(https://[A-Za-z0-9.-]+|http://(127\.0\.0\.1|localhost|\[::1\]))(:[0-9]{1,5})?(/[A-Za-z0-9._/-]*)?$'
key_re='^[A-Za-z0-9._~+/=-]+$'   # it is written into a curl config file: nothing that could end the string
[[ $api_base =~ $api_re ]] || die "LURAN_CERT_API must be set in $ENV_FILE: https://..., or http:// on this machine"
[[ $edge_key =~ $key_re ]] || die "LURAN_EDGE_KEY is missing or has unexpected characters in $ENV_FILE"

# --- one run at a time ------------------------------------------------------------------------------------------------
mkdir -p "$STATE_DIR/failed" "$STATE_DIR/broken" "$STATE_DIR/unlisted"
exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "another run is in progress; nothing to do"; exit 0; }

work="$(mktemp -d "${TMPDIR:-/tmp}/luran-cert-sync.XXXXXX")"
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM

# --- helpers ------------------------------------------------------------------------------------------------------------
errors=0
problem() { log "$*"; errors=1; }

valid_hostname() { # lowercase labels that start and end alphanumeric, 63 each at most, 253 in all, at least two
  [ "${#1}" -le 253 ] || return 1
  [[ $1 =~ $HOST_RE ]] || return 1
  [[ ! $1 =~ [^.]{64} ]]
}

pair_matches() { # certificate file, key file
  local from_cert from_key
  from_cert="$(openssl x509 -in "$1" -noout -pubkey 2>/dev/null)" || return 1
  from_key="$(openssl pkey -in "$2" -pubout 2>/dev/null </dev/null)" || return 1
  [ -n "$from_cert" ] && [ "$from_cert" = "$from_key" ]
}

# Copy certbot's pair into customer-certs/<name>/ (640, group CERT_GROUP) if it differs. Returns 1 if it could not.
install_cert() {
  local name="$1" live dest part
  live="$LE_DIR/live/$PREFIX$name"; dest="$CERT_DIR/$name"
  [ -f "$live/fullchain.pem" ] && [ -f "$live/privkey.pem" ] || return 0
  if cmp -s "$live/fullchain.pem" "$dest/fullchain.pem" && cmp -s "$live/privkey.pem" "$dest/privkey.pem"; then return 0; fi
  [ ! -L "$dest" ] || { log "$dest is a link; not writing through it"; return 1; }
  mkdir -p "$dest" && chgrp "$CERT_GROUP" "$dest" && chmod 750 "$dest" || return 1
  for part in fullchain privkey; do
    rm -f -- "$dest/.$part.pem.new"
    cp -- "$live/$part.pem" "$dest/.$part.pem.new" && chgrp "$CERT_GROUP" "$dest/.$part.pem.new" && chmod 640 "$dest/.$part.pem.new" || return 1
  done
  # certbot.timer may be half way through a renewal: never put a certificate next to another one's key.
  if ! pair_matches "$dest/.fullchain.pem.new" "$dest/.privkey.pem.new"; then
    rm -f -- "$dest/.fullchain.pem.new" "$dest/.privkey.pem.new"
    log "certificate and key of $PREFIX$name do not match; keeping what is installed"
    return 1
  fi
  mv -f -- "$dest/.privkey.pem.new" "$dest/privkey.pem" && mv -f -- "$dest/.fullchain.pem.new" "$dest/fullchain.pem" || return 1
  log "installed the certificate of $name"
}

# No list to go by: add and remove nothing, call no certbot, start no 7 day clock. What is being served is still refreshed.
without_list() {
  local dir name
  for dir in "$CERT_DIR"/*; do
    name="${dir##*/}"
    valid_hostname "$name" || continue
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    [ -f "$dir/fullchain.pem" ] || [ -f "$dir/privkey.pem" ] || continue
    install_cert "$name" || log "could not refresh the certificate of $name"
  done
  die "$1; no name added or removed"
}

# --- the list ---------------------------------------------------------------------------------------------------------
printf 'header = "X-Edge-Key: %s"\n' "$edge_key" > "$work/curl.cfg"
unset edge_key
# -q: ignore any curlrc. No -L: a redirect must not carry the key elsewhere. --noproxy: never through a proxy.
code="$(curl -q -sS --noproxy '*' --proto '=http,https' --connect-timeout 5 --max-time 20 --max-filesize 1048576 \
  -K "$work/curl.cfg" -o "$work/list.json" -w '%{http_code}' \
  "${api_base%/}/api/v1/internal/site-domains/certificates" 9>&-)" || without_list "could not fetch the list of hostnames"
rm -f "$work/curl.cfg"
[ "$code" = "200" ] || without_list "the list of hostnames answered HTTP $code"
jq -s -e 'length == 1 and (.[0] | type == "object" and (.hostnames | type == "array") and all(.hostnames[]; type == "string"))' \
  "$work/list.json" >/dev/null 2>&1 || without_list "the list of hostnames is not the expected JSON"

# Printable ASCII only leaves jq, so one entry is always one line; the shell then applies the hostname rule.
total="$(jq '.hostnames | length' "$work/list.json")"
jq -r '.hostnames[] | select(explode | all(. > 32 and . < 127))' "$work/list.json" > "$work/raw"

: > "$work/valid"
while IFS= read -r name; do
  if valid_hostname "$name"; then printf '%s\n' "$name" >> "$work/valid"; fi
done < "$work/raw"
accepted="$(wc -l < "$work/valid" | tr -d ' ')"
names="$(sort -u "$work/valid")"
[ "$total" = "$accepted" ] || log "skipped $((total - accepted)) entries that are not valid hostnames"
if [ "$total" != 0 ] && [ -z "$names" ]; then without_list "none of the $total listed entries is a valid hostname"; fi

is_listed() { case $'\n'"$names"$'\n' in *$'\n'"$1"$'\n'*) return 0 ;; esac; return 1; }

now="$(date +%s)"
stamp() { # the time noted in a state file; fails if there is none or it is not a number
  local at=""
  [ -f "$1" ] || return 1
  read -r at < "$1" || true
  [[ $at =~ ^[0-9]{1,12}$ ]] || return 1
  printf '%s' "$((10#$at))"
}
noted_within() { local at; at="$(stamp "$1")" || return 1; [ $((now - at)) -lt "$2" ]; }
is_waiting() { noted_within "$STATE_DIR/failed/$1" "$RETRY_AFTER" || noted_within "$STATE_DIR/broken/$1" "$BROKEN_AFTER"; }
# certbot, cut off after CERTBOT_LIMIT; no stdin and no lock descriptor; umask 022 because nginx reads the challenge file.
run_certbot() { (umask 022; exec timeout -k 10 "$CERTBOT_LIMIT" certbot "$@") </dev/null >"$work/certbot.out" 2>&1 9>&-; }

(umask 022; mkdir -p "$CERT_DIR")
chgrp "$CERT_GROUP" "$CERT_DIR" || die "cannot give $CERT_DIR to group $CERT_GROUP"
chmod 750 "$CERT_DIR"

# --- names no longer listed: their files go in this run ------------------------------------------------------------------
for dir in "$CERT_DIR"/*; do
  name="${dir##*/}"
  valid_hostname "$name" || continue          # not one of ours
  is_listed "$name" && continue
  if [ -L "$dir" ]; then
    rm -f -- "$dir"                           # the link only, never what it points at
  elif [ -d "$dir" ]; then
    rm -f -- "$dir/fullchain.pem" "$dir/privkey.pem" "$dir/.fullchain.pem.new" "$dir/.privkey.pem.new"
    rmdir -- "$dir" || problem "$dir holds files this script did not write; left in place"
  else
    continue
  fi
  log "removed the certificate files of $name"
done

# certbot's side, 7 days later; this covers a certificate that was issued but never installed too. STATE_DIR/unlisted/<name> says
# since when. The name handed to certbot is always PREFIX + a valid hostname.
for conf in "$LE_DIR/renewal/$PREFIX"*.conf; do
  [ -e "$conf" ] || continue
  name="${conf##*/}"; name="${name#"$PREFIX"}"; name="${name%.conf}"
  valid_hostname "$name" || continue
  is_listed "$name" && continue
  if ! unlisted_at="$(stamp "$STATE_DIR/unlisted/$name")"; then
    printf '%s\n' "$now" > "$STATE_DIR/unlisted/$name" || problem "cannot write to $STATE_DIR"
    continue
  fi
  [ $((now - unlisted_at)) -ge "$DELETE_AFTER" ] || continue
  [ "$SECONDS" -lt "$ISSUE_WINDOW" ] || continue   # the next run goes on
  if run_certbot delete --non-interactive --config-dir "$LE_DIR" --cert-name "$PREFIX$name"; then
    rm -f -- "$STATE_DIR/unlisted/$name"
    log "deleted certificate $PREFIX$name"
  else
    problem "could not delete certificate $PREFIX$name: $(tail -n 3 "$work/certbot.out")"
  fi
done

# A name that is listed again starts from nothing the next time it drops off.
for note in "$STATE_DIR/unlisted"/*; do
  [ -f "$note" ] || continue
  name="${note##*/}"
  if is_listed "$name" || [ ! -e "$LE_DIR/renewal/$PREFIX$name.conf" ]; then rm -f -- "$note"; fi
done
# A wait after a failure holds even if the name leaves the list and comes back.
for marker in "$STATE_DIR/failed"/* "$STATE_DIR/broken"/*; do
  [ -f "$marker" ] || continue
  is_listed "${marker##*/}" || is_waiting "${marker##*/}" || rm -f -- "$marker"
done

# --- listed names -----------------------------------------------------------------------------------------------------
has_certificate() { [ -f "$LE_DIR/live/$PREFIX$1/fullchain.pem" ] && [ -f "$LE_DIR/live/$PREFIX$1/privkey.pem" ]; }
is_due() { ! openssl x509 -in "$LE_DIR/live/$PREFIX$1/fullchain.pem" -noout -checkend "$RENEW_WINDOW" >/dev/null 2>&1; }

# The other lineages certbot made for a name because it could not use ours (luran-custom-<name>-0001 and so on).
strays() {
  local conf
  for conf in "$LE_DIR/renewal/$PREFIX$1"-[0-9][0-9][0-9][0-9].conf; do
    if [ -e "$conf" ]; then printf '%s ' "${conf##*/}"; fi
  done
}

# Did certbot stop only because another certbot holds its lock? Its output can quote what a customer's web server answered,
# so the message counts only as a whole line of output that reports no failed challenge.
certbot_was_busy() {
  grep -qxF 'Another instance of Certbot is already running.' "$work/certbot.out" \
    && ! grep -qF -e 'Detail:' -e 'Challenge failed' -e 'Certbot failed to authenticate' "$work/certbot.out"
}

issued=0
stop_issuing=0
issue() {
  local name="$1" before
  [ "$stop_issuing" = 0 ] || return 0
  is_waiting "$name" && return 0
  [ "$issued" -lt "$MAX_ISSUE" ] || return 0
  if [ "$SECONDS" -ge "$ISSUE_WINDOW" ]; then
    stop_issuing=1
    log "this run has taken ${SECONDS}s; the remaining certificates are left to the next one"
    return 0
  fi
  # Noted BEFORE the call, so a run that is killed half way still backs off.
  date +%s > "$STATE_DIR/failed/$name" || { problem "cannot write to $STATE_DIR"; return 0; }
  issued=$((issued + 1))
  before="$(strays "$name")"
  if run_certbot certonly --non-interactive --config-dir "$LE_DIR" --webroot -w "$WEBROOT" \
      --cert-name "$PREFIX$name" -d "$name" --keep-until-expiring; then
    if ! has_certificate "$name" || [ "$(strays "$name")" != "$before" ]; then
      # Asking again would only make another copy and use up the certificate authority's limits.
      date +%s > "$STATE_DIR/broken/$name" || problem "cannot write to $STATE_DIR"
      rm -f -- "$STATE_DIR/failed/$name"
      problem "certbot did not save $PREFIX$name under its own name: check $LE_DIR/renewal/$PREFIX$name.conf (broken renewal file?). Not asking again for 24 hours"
      return 0
    fi
    install_cert "$name" || problem "could not install the certificate of $name"
    # A certificate we still call due: the marker stays, ask again in an hour, not in two minutes.
    is_due "$name" || rm -f -- "$STATE_DIR/failed/$name" "$STATE_DIR/broken/$name"
  elif certbot_was_busy; then
    # Probably certbot.timer, not this name's fault. Still a short wait, in case the output lied: the marker is dated back so
    # that it runs out after BUSY_AFTER.
    printf '%s\n' "$(($(date +%s) - RETRY_AFTER + BUSY_AFTER))" > "$STATE_DIR/failed/$name" || problem "cannot write to $STATE_DIR"
    stop_issuing=1
    log "certbot is busy; $name is tried again in 5 minutes, the others on the next run"
  else
    log "certbot could not get a certificate for $name; next try in an hour: $(tail -n 3 "$work/certbot.out")"
  fi
}

[ -d "$WEBROOT" ] || (umask 022; mkdir -p "$WEBROOT")

# First what needs no certbot, so a slow certificate authority delays none of it.
while IFS= read -r name; do
  [ -n "$name" ] || continue
  install_cert "$name" || problem "could not install the certificate of $name"
done <<< "$names"
# Then names with no certificate, then renewals: under the cap, a new domain is not queued behind renewals.
while IFS= read -r name; do
  [ -n "$name" ] || continue
  has_certificate "$name" || issue "$name"
done <<< "$names"
while IFS= read -r name; do
  [ -n "$name" ] || continue
  if has_certificate "$name" && is_due "$name"; then issue "$name"; fi
done <<< "$names"

[ "$errors" = 0 ]
