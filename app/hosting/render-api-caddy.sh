#!/bin/bash
# D83: renders the api host Caddyfile from the template app/hosting/api.Caddyfile and the CVM's gateway URLs.
#   /bin/bash app/hosting/render-api-caddy.sh [enclave record] [output]
# Defaults: app/deployments/99901.enclave.json (written by phala-deploy.sh --apply) and app/hosting/out/api.Caddyfile.
# The statements routes (@statements) and the enclave api routes (@enclave) go to the gateway over https, with the
# gateway host as the TLS server name and the Host header; the relayer and region routes stay on the box. Reads no
# secret and touches no server: installing the output is the launch-day step in app/scripts/deploy/README.md.
# macOS bash 3.2 and Linux bash.
set -eu
umask 022
export LC_ALL=C

H_DIR="$(cd "$(dirname "$0")" && pwd -P)"
APP_DIR="$(cd "$H_DIR/.." && pwd -P)"
TEMPLATE="${SUBROSA_API_CADDY_TEMPLATE:-$H_DIR/api.Caddyfile}"
REC="${1:-$APP_DIR/deployments/99901.enclave.json}"
OUT="${2:-$H_DIR/out/api.Caddyfile}"
JQ="$(command -v jq || true)"
ENCLAVE_PORT=8787
STATEMENTS_PORT=8790

die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
[ $# -le 2 ] || die "usage: render-api-caddy.sh [enclave record] [output]"
[ -n "$JQ" ] || die "jq not found"
[ -f "$TEMPLATE" ] || die "template not found: $TEMPLATE"
[ -f "$REC" ] || die "no enclave record at $REC (phala-deploy.sh --apply writes it)"
case "$(cd "$(dirname "$OUT")" 2>/dev/null && pwd -P)/$(basename "$OUT")" in
  "$(cd "$(dirname "$TEMPLATE")" && pwd -P)/$(basename "$TEMPLATE")") die "the output would overwrite the template" ;;
esac

# field <name> <port>: the URL must be https://<label>-<port>.<gateway domain>[:port], lower case, no path or query,
# so nothing from the record can add a Caddy token, and the enclave and statements URLs cannot be swapped.
field() {
  local v
  v="$("$JQ" -er --arg k "$1" '.[$k] | strings' "$REC" 2>/dev/null)" || die "$REC has no string field $1"
  v="${v%/}"
  case "$v" in *[!a-z0-9.:/-]*) die "$1 in $REC has a character outside a-z 0-9 . : / -" ;; esac
  printf '%s' "$v" | grep -Eq "^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?-$2\.[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?\$" \
    || die "$1 in $REC is not https://<app_id>-$2.<gateway> (lower case, no path)"
  printf '%s' "${v#https://}"
}
S_HP="$(field statementsUrl "$STATEMENTS_PORT")"
E_HP="$(field enclaveUrl "$ENCLAVE_PORT")"
S_HOST="${S_HP%%:*}"; E_HOST="${E_HP%%:*}"
case "$S_HP" in *:*) ;; *) S_HP="$S_HP:443" ;; esac
case "$E_HP" in *:*) ;; *) E_HP="$E_HP:443" ;; esac
[ "$S_HOST" != "$E_HOST" ] || die "statementsUrl and enclaveUrl name the same host"

mkdir -p "$(dirname "$OUT")"
TMP="$OUT.tmp.$$"
trap 'rm -f "$TMP"' EXIT
sed -e "s#@@STATEMENTS_HOSTPORT@@#$S_HP#g" -e "s#@@STATEMENTS_HOST@@#$S_HOST#g" \
    -e "s#@@ENCLAVE_HOSTPORT@@#$E_HP#g" -e "s#@@ENCLAVE_HOST@@#$E_HOST#g" \
    -e '/^# D83: TEMPLATE\./,/refuses anything left over\.$/d' "$TEMPLATE" > "$TMP"
if grep -q '@@' "$TMP"; then die "the template has a field this script does not fill: $(grep -o '@@[A-Z_]*@@' "$TMP" | head -1)"; fi
for h in "$S_HOST" "$E_HOST"; do
  [ "$(grep -c "tls_server_name $h\$" "$TMP")" = 1 ] || die "rendered file does not name $h as the TLS server name once"
done
{ printf '# RENDERED by app/hosting/render-api-caddy.sh from %s (%s); do not edit, re-render.\n' \
    "$(basename "$REC")" "$("$JQ" -r '.composeHash // "no composeHash"' "$REC")"; cat "$TMP"; } > "$OUT.new.$$"
rm -f "$TMP"
chmod 644 "$OUT.new.$$"
mv "$OUT.new.$$" "$OUT"
printf 'rendered %s\n  @statements -> https://%s (SNI and Host %s)\n  @enclave    -> https://%s (SNI and Host %s)\n  @relayer -> 127.0.0.1:8788, @region -> 127.0.0.1:8789 (on the box)\n' \
  "$OUT" "$S_HP" "$S_HOST" "$E_HP" "$E_HOST"
