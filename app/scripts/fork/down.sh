#!/bin/bash
# Stops the fork started by app/scripts/fork/run.sh: only the pid recorded in app/scripts/fork/out/anvil.pid, never by pattern.
# anvil writes its state to app/scripts/fork/out/state.json on the way out.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
[ -f "$PID_FILE" ] || { say "no fork recorded"; exit 0; }
pid="$(cat "$PID_FILE")"
if kill -0 "$pid" 2>/dev/null && ps -p "$pid" -o comm= | grep -q anvil; then
  kill "$pid"; n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 40 ]; do sleep 0.25; n=$((n + 1)); done
  say "stopped anvil pid $pid"
else
  say "pid $pid is not running (or not anvil): nothing stopped"
fi
rm -f "$PID_FILE" "$RPC_FILE"
