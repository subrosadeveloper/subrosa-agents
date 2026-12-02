#!/usr/bin/env bash
# Launch-day token bot: install on the release server, as root, from the runner's backend checkout.
#   bash app/scripts/token-ca/install.sh [--settings FILE]   install (nothing started); FILE becomes /etc/subrosa/token-ca.json
#   bash app/scripts/token-ca/install.sh --enable            start the listener and the path unit (refused while the
#                                                        settings are incomplete: decimals and totalSupply are required)
#   bash app/scripts/token-ca/install.sh --disable           stop both (state and spool stay)
#   bash app/scripts/token-ca/install.sh --verify            what is installed and running
# The listener gets only TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (a root-only copy of two lines of release.env, handed
# over by systemd LoadCredential). No value is ever printed. TL_ROOT=<dir> installs into a test tree (no users, no systemd).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${TL_ROOT:-}"
LIBD="$ROOT/usr/local/lib/subrosa-release"; SBIN="$ROOT/usr/local/sbin"; UNITS="$ROOT/etc/systemd/system"
SECRETS="$ROOT/etc/subrosa/release.env"; CRED="$ROOT/etc/subrosa/token-listen.env"; SETTINGS="$ROOT/etc/subrosa/token-ca.json"
BOTU=subrosa-tokenbot  # the listener's system user (a user, not a unit: the unit is subrosa-token-listen)
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
die() { echo "install-token-ca: $*" >&2; exit 1; }
say() { echo "install-token-ca: $*"; }
[[ -n "$ROOT" || "$(id -u)" == 0 ]] || die "run as root"
SRC_SETTINGS=""
case "${1:-}" in
  --enable)
    [[ -r "$CRED" && -r "$LIBD/token_ca.py" ]] || die "not installed: run without arguments first"
    TL_SETTINGS="$SETTINGS" python3 -I "$LIBD/token_ca.py" check-settings || die "settings incomplete: fill $SETTINGS first"
    "$SYSTEMCTL" enable --now subrosa-token-ca.path subrosa-token-listen.service
    say "enabled: the listener polls the team group; the path unit starts the launch steps"; exit 0 ;;
  --disable)
    "$SYSTEMCTL" disable --now subrosa-token-listen.service subrosa-token-ca.path || true
    say "disabled"; exit 0 ;;
  --verify)
    for f in "$LIBD/token_ca.py" "$SBIN/subrosa-token-ca" "$UNITS/subrosa-token-listen.service" \
             "$UNITS/subrosa-token-ca.path" "$UNITS/subrosa-token-ca.service" "$CRED" "$SETTINGS"; do
      [[ -e "$f" ]] && echo "OK      $f" || echo "MISSING $f"
    done
    TL_SETTINGS="$SETTINGS" python3 -I "$LIBD/token_ca.py" check-settings || true
    echo "listener: $("$SYSTEMCTL" is-active subrosa-token-listen.service 2>/dev/null || true); path unit: $("$SYSTEMCTL" is-active subrosa-token-ca.path 2>/dev/null || true)"
    "$SBIN/subrosa-token-ca" status || true
    # /status and /roadmap read the runner's state dir as the listener user; say whether it can (no change is made)
    rh="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("releaseHomeDir") or "")' "$SETTINGS" 2>/dev/null || true)"
    rh="${rh:-/var/lib/subrosa-release/state}"
    if [[ -z "$ROOT" ]] && command -v runuser >/dev/null 2>&1; then
      if runuser -u "$BOTU" -- test -r "$rh/schedule.json" 2>/dev/null; then
        echo "team commands: the listener can read $rh (/status and /roadmap answer with the runner's schedule)"
      else
        echo "team commands: the listener CANNOT read $rh/schedule.json (/status says so); traverse-only grant: setfacl -m u:$BOTU:x $(dirname "$rh")"
      fi
    fi
    exit 0 ;;
  --settings) SRC_SETTINGS="${2:?--settings needs a file}" ;;
  "") ;;
  *) die "usage: install.sh [--settings FILE | --enable | --disable | --verify]" ;;
esac
[[ -r "$SECRETS" ]] || die "no $SECRETS"
n="$(grep -cE '^(TELEGRAM_BOT_TOKEN|TELEGRAM_CHAT_ID)=.+' "$SECRETS" || true)"
[[ "$n" -ge 2 ]] || die "$SECRETS lacks TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID"
if [[ -z "$ROOT" ]]; then
  # the listener's state dir is /var/lib/subrosa/token-listen (named after its unit); /var/lib/subrosa is 0750
  # root:subrosa from the box setup, so the user needs group subrosa to reach it
  getent group subrosa >/dev/null || die "no group subrosa (box setup first)"
  [[ -d /var/lib/subrosa ]] || die "no /var/lib/subrosa (box setup first)"
  if ! id -u "$BOTU" >/dev/null 2>&1; then
    useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin -G subrosa "$BOTU"
  elif ! id -nG "$BOTU" | tr ' ' '\n' | grep -qx subrosa; then
    usermod -aG subrosa "$BOTU"
  fi
fi
OWN=(-o root -g root); BOWN=(-o "$BOTU" -g "$BOTU")
[[ -n "$ROOT" ]] && { OWN=(); BOWN=(); }
install -d ${OWN[@]+"${OWN[@]}"} -m 0755 "$LIBD" "$SBIN" "$UNITS" "$ROOT/etc/subrosa" "$ROOT/var/lib/subrosa-token-ca"
install -d ${BOWN[@]+"${BOWN[@]}"} -m 0755 "$ROOT/var/lib/subrosa/token-listen" "$ROOT/var/lib/subrosa/token-listen/spool"
install ${OWN[@]+"${OWN[@]}"} -m 0644 "$HERE/token_ca.py" "$LIBD/token_ca.py"
install ${OWN[@]+"${OWN[@]}"} -m 0755 "$HERE/sbin/subrosa-token-ca" "$SBIN/subrosa-token-ca"
for u in subrosa-token-listen.service subrosa-token-ca.path subrosa-token-ca.service; do
  install ${OWN[@]+"${OWN[@]}"} -m 0644 "$HERE/systemd/$u" "$UNITS/$u"
done
if [[ -n "$SRC_SETTINGS" ]]; then
  install ${OWN[@]+"${OWN[@]}"} -m 0644 "$SRC_SETTINGS" "$SETTINGS"
elif [[ ! -e "$SETTINGS" ]]; then
  install ${OWN[@]+"${OWN[@]}"} -m 0644 "$HERE/settings.example.json" "$SETTINGS"
fi
( umask 077; grep -E '^(TELEGRAM_BOT_TOKEN|TELEGRAM_CHAT_ID)=' "$SECRETS" >"$CRED.tmp" )
chmod 0600 "$CRED.tmp"; mv -f "$CRED.tmp" "$CRED"
[[ -z "$ROOT" ]] && "$SYSTEMCTL" daemon-reload
TL_SETTINGS="$SETTINGS" python3 -I "$LIBD/token_ca.py" check-settings || say "settings incomplete: fill $SETTINGS before --enable"
say "installed (nothing started). Next: bash $HERE/install.sh --verify, then --enable"
