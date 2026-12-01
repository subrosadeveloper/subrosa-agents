#!/bin/bash
# D84: makes the edge secret the api host Caddy sends to the CVM services as x-subrosa-edge. No owner input: nothing is
# typed and nothing is shown.
#   On the box (root over ssh): a random 32-byte secret goes straight into /etc/caddy/subrosa-edge.env (root:root 600,
#   one line SUBROSA_EDGE_SECRET=...), and a systemd drop-in makes Caddy's unit read that file
#   (/etc/systemd/system/caddy.service.d/subrosa-edge.conf). The unit reads it when Caddy starts: see the launch steps.
#   On this Mac: only the sha256 comes back, appended as ENCLAVE_EDGE_SECRET_SHA256 to the operator env
#   (~/.subrosa/phala/<chain>.operator.env, mode 600) that phala-deploy.sh seals into the CVM.
# Neither the secret nor its hash is printed, logged or put on a command line. Refuses to overwrite either side
# (rotation: app/hosting/README.md). macOS bash 3.2:
#   SUBROSA_SSH=<the server's root ssh alias> /bin/bash app/hosting/owner/make-edge-secret.sh [chain, default 99901]
set -eu
umask 077
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
HOST="${SUBROSA_SSH:-}"
case "$HOST" in *[!A-Za-z0-9@._-]*|'') die "set SUBROSA_SSH to the server's root ssh alias (letters, digits, @ . _ -)" ;; esac
CHAIN="${1:-99901}"
case "$CHAIN" in *[!0-9]*|'') die "chain must be a number" ;; esac
SSH="${SUBROSA_EDGE_SSH:-/usr/bin/ssh}" # the test swaps in a stub; nothing else sets it
DIR="${SUBROSA_PHALA_DIR:-$HOME/.subrosa/phala}"
OPE="$DIR/$CHAIN.operator.env"
/bin/mkdir -p "$DIR"
if [ -f "$OPE" ] && /usr/bin/grep -q '^ENCLAVE_EDGE_SECRET_SHA256=' "$OPE"; then
  die "$OPE already has ENCLAVE_EDGE_SECRET_SHA256 (rotation: app/hosting/README.md)"
fi
# the server step, fed to a root bash over ssh on stdin (a function, not a heredoc inside $(): bash 3.2 expands those)
remote() { /bin/cat <<'REMOTE'
set -eu
umask 077
[ "$(/usr/bin/id -u)" = 0 ] || { echo "STOP: run as root on the server (the ssh alias logs in as root)" >&2; exit 1; }
F=/etc/caddy/subrosa-edge.env
[ ! -e "$F" ] || { echo "STOP: $F exists (rotation: app/hosting/README.md)" >&2; exit 1; }
S="$(/usr/bin/openssl rand -hex 32)"
case "$S" in *[!0-9a-f]*|'') echo "STOP: openssl gave no secret" >&2; exit 1 ;; esac
/usr/bin/mkdir -p /etc/caddy /etc/systemd/system/caddy.service.d
printf 'SUBROSA_EDGE_SECRET=%s\n' "$S" > "$F.new"
/usr/bin/chown root:root "$F.new"; /usr/bin/chmod 600 "$F.new"; /usr/bin/mv "$F.new" "$F"
printf '[Service]\nEnvironmentFile=/etc/caddy/subrosa-edge.env\n' > /etc/systemd/system/caddy.service.d/subrosa-edge.conf
/usr/bin/chmod 644 /etc/systemd/system/caddy.service.d/subrosa-edge.conf
/usr/bin/systemctl daemon-reload
printf '%s' "$S" | /usr/bin/sha256sum | /usr/bin/cut -d' ' -f1
unset S
REMOTE
}
H="$(remote | "$SSH" "$HOST" /bin/bash -s)" || die "the server step failed (see the line above); nothing was added to $OPE"
case "$H" in *[!0-9a-f]*|'') die "no sha256 came back from the server; nothing was added to $OPE" ;; esac
[ "${#H}" = 64 ] || die "no sha256 came back from the server; nothing was added to $OPE"
printf 'ENCLAVE_EDGE_SECRET_SHA256=%s\n' "$H" >> "$OPE"
unset H
/bin/chmod 600 "$OPE"
printf 'edge secret: written root-only on the server (/etc/caddy/subrosa-edge.env, read by the caddy unit)\n'
printf 'edge hash: added to %s as ENCLAVE_EDGE_SECRET_SHA256 (mode 600); neither value shown\n' "$OPE"
