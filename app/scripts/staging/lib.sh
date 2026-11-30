# Helpers for app/scripts/staging/*.sh (sourced, never run). macOS /bin/bash 3.2 safe.
# Staging stands in for Elysium testnet 99801 (D78: its faucet refuses addresses with no mainnet balance). Everything
# runs on this Mac against an anvil fork of Elysium mainnet (chain id 31337, so nothing made here replays on 99901).
STG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
STG_OUT="${SUBROSA_STAGING_OUT:-$STG_DIR/out}"
export SUBROSA_FORK_OUT="$STG_OUT/fork"   # the fork scripts' own out dir, kept apart from app/scripts/fork/out
. "$STG_DIR/../fork/lib.sh"
APP_DIR="$(cd "$STG_DIR/../.." && pwd -P)"
WEB_DIR="$(cd "$APP_DIR/../web" && pwd -P)"
PIDS="$STG_OUT/pids"          # one "<name> <pid>" line per process up.sh started; down.sh stops only these
STG_ENV="$STG_OUT/staging.env" # ports and URLs of the running stack (no secrets)
PG_BIN=/opt/homebrew/bin
LOGS="$STG_OUT/logs"

record_pid() { echo "$1 $2" >> "$PIDS"; }
pid_of() { [ -f "$PIDS" ] && awk -v n="$1" '$1==n {p=$2} END {print p}' "$PIDS"; }
alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }

# wait_http <url> <tries>: until the URL answers (any status)
wait_http() {
  local i=0
  while ! "$CURL" -s -m 2 -o /dev/null "$1"; do i=$((i + 1)); [ $i -lt "$2" ] || return 1; sleep 0.5; done
}

# stop_pid <name>: stop the process recorded under <name> (TERM, then wait); never by pattern
stop_pid() {
  local p; p="$(pid_of "$1")"
  if alive "$p"; then kill "$p" 2>/dev/null || true; local n=0; while alive "$p" && [ $n -lt 40 ]; do sleep 0.25; n=$((n + 1)); done; say "stopped $1 (pid $p)"; fi
  if [ -f "$PIDS" ]; then awk -v n="$1" '$1!=n' "$PIDS" > "$PIDS.tmp" && mv "$PIDS.tmp" "$PIDS"; fi
}

load_staging() { [ -f "$STG_ENV" ] || die "no staging stack recorded: run app/scripts/staging/up.sh"; . "$STG_ENV"; . "$SUBROSA_FORK_OUT/env.sh"; need_fork "$RPC"; }
