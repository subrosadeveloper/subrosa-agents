#!/bin/bash
# rehearse.sh --harness only talks to a local anvil with chain id 31337: a local anvil on chain 46630 and a remote URL
# are both refused before any call is made. Starts one anvil and stops only that pid.
set -eu
TL="$(cd "$(dirname "$0")/.." && pwd -P)"
ANVIL="$HOME/.foundry/bin/anvil"; CAST="$HOME/.foundry/bin/cast"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-rehearse-refuse.XXXXXX")"
PID=""
cleanup() { if [ -n "$PID" ]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi; rm -rf "$WORK"; }
trap cleanup EXIT
fail() { printf 'FAIL test_rehearse_refuses_other_chains: %s\n' "$*"; exit 1; }
ok() { printf 'ok   test_rehearse_refuses_other_chains: %s\n' "$*"; }
port=""; t=0
while [ $t -lt 50 ]; do p=$(( (RANDOM % 20000) + 30000 )); if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then port=$p; break; fi; t=$((t + 1)); done
[ -n "$port" ] || fail "no free port"
"$ANVIL" --port "$port" --chain-id 46630 > "$WORK/anvil.log" 2>&1 &
PID=$!
i=0; while ! "$CAST" chain-id --rpc-url "http://127.0.0.1:$port" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 120 ] || fail "anvil did not start"; sleep 0.5; done
mkdir -p "$WORK/fork"
echo "$PID" > "$WORK/fork/anvil.pid"; echo "http://127.0.0.1:$port" > "$WORK/fork/anvil.rpc"; echo "SAFE=0x00000000000000000000000000000000005AFE01" > "$WORK/fork/env.sh"
n0="$("$CAST" block-number --rpc-url "http://127.0.0.1:$port")"
if SUBROSA_FORK_OUT="$WORK/fork" /bin/bash "$TL/rehearse.sh" --harness > "$WORK/o" 2>&1; then fail "ran on chain 46630"; fi
grep -q 'STOP: refusing .*chain id is not 31337' "$WORK/o" || fail "$(cat "$WORK/o")"
[ "$("$CAST" block-number --rpc-url "http://127.0.0.1:$port")" = "$n0" ] || fail "a block was mined on the refused chain"
ok "local anvil on chain 46630 refused, no block mined"
echo "https://rpc.mainnet.chain.robinhood.com" > "$WORK/fork/anvil.rpc"
if SUBROSA_FORK_OUT="$WORK/fork" /bin/bash "$TL/rehearse.sh" --harness > "$WORK/o" 2>&1; then fail "ran on a remote RPC"; fi
grep -q 'STOP: refusing https://.*only talks to a local anvil' "$WORK/o" || fail "$(cat "$WORK/o")"
ok "a remote RPC is refused before it is contacted"
if /bin/bash "$TL/rehearse.sh" --rpc http://127.0.0.1:1 > "$WORK/o" 2>&1; then fail "unknown flag accepted"; fi
printf 'PASS test_rehearse_refuses_other_chains\n'
