#!/bin/bash
# Stops only what app/scripts/staging/up.sh started: the pids in out/pids (site, relayer, statements, anvil), the
# private Postgres by its own pg_ctl, and the simulator containers through sim-down.sh when up.sh started them.
# Never by pattern. --keep keeps out/ (logs, report inputs); without it out/ stays too, only the processes stop.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
[ -s "$PIDS" ] || { say "no staging stack recorded"; exit 0; }
for n in site relayer statements; do stop_pid "$n"; done
if grep -q '^enclave-sim docker' "$PIDS"; then
  EN_PORT="$(sed -n 's/^EN_URL=http:\/\/127.0.0.1://p' "$STG_ENV" 2>/dev/null)"
  SUBROSA_SIM_PORT="${EN_PORT:-19787}" /bin/bash "$APP_DIR/scripts/enclave/sim-down.sh" > "$LOGS/enclave-sim-down.log" 2>&1 && say "stopped the enclave simulator (3 containers)" || say "sim-down.sh failed: see $LOGS/enclave-sim-down.log"
  awk '$1!="enclave-sim"' "$PIDS" > "$PIDS.tmp" && mv "$PIDS.tmp" "$PIDS"
fi
if [ -n "$(pid_of postgres)" ]; then
  "$PG_BIN/pg_ctl" -D "$STG_OUT/pg" -m fast -w stop >/dev/null 2>&1 && say "stopped postgres" || say "postgres was not running"
  awk '$1!="postgres"' "$PIDS" > "$PIDS.tmp" && mv "$PIDS.tmp" "$PIDS"
fi
if [ -n "$(pid_of anvil)" ]; then
  /bin/bash "$STG_DIR/../fork/down.sh" || true
  awk '$1!="anvil"' "$PIDS" > "$PIDS.tmp" && mv "$PIDS.tmp" "$PIDS"
fi
[ -s "$PIDS" ] && say "left in $PIDS: $(tr '\n' ' ' < "$PIDS")" || { rm -f "$PIDS"; say "staging stopped"; }
