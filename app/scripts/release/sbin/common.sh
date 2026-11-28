#!/bin/bash
# Shared by the root-owned wrappers in /usr/local/sbin. umask 022 inside every wrapper (sudo-rs keeps the caller's).
umask 022
set -euo pipefail
export SUBROSA_RELEASE_CONF="${SUBROSA_RELEASE_CONF:-/etc/subrosa-release/paths.conf}"
RUNNER=/opt/subrosa-release/release.py
RUSER=subrosa-release
as_runner() { # run release.py as the release user, never as root
  if [ "$(id -u)" = 0 ]; then exec runuser -u "$RUSER" -- env SUBROSA_RELEASE_CONF="$SUBROSA_RELEASE_CONF" python3 "$RUNNER" "$@"; fi
  exec python3 "$RUNNER" "$@"
}
slot_arg() { [[ "${1:-}" =~ ^[1-9][0-9]?$ ]] || { echo "refused: slot must be a number 1-99" >&2; exit 2; }; }
