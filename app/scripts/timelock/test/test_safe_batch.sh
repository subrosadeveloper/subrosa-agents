#!/bin/bash
# safe-batch.sh on a fresh local deploy (chain 31337): writes a Safe Transaction Builder JSON whose single call matches
# the .txt line and is signed by the on-chain owner; sends nothing; queues, applies and removes a venue gateway (B:86-87), refuses a call the Safe could not
# make (price above MAX_PRICE_USD6), a cancel that would remove a live item, and an unknown action.
set -eu
TL="$(cd "$(dirname "$0")/.." && pwd -P)"
. "$TL/lib.sh"
ANVIL="$HOME/.foundry/bin/anvil"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-safe-batch.XXXXXX")"
PID=""
cleanup() { if [ -n "$PID" ]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi; rm -rf "$WORK"; }
trap cleanup EXIT
fail() { printf 'FAIL test_safe_batch: %s\n' "$*"; exit 1; }
ok() { printf 'ok   test_safe_batch: %s\n' "$*"; }
export SUBROSA_DEPLOYMENTS_DIR="$WORK/dep" SUBROSA_OUT_DIR="$WORK/out" SUBROSA_TIMELOCK_OUT="$WORK/tl"
mkdir -p "$WORK/dep" "$WORK/out"
DEPLOY_DIR="$WORK/dep"
port=""; t=0
while [ $t -lt 50 ]; do p=$(( (RANDOM % 20000) + 30000 )); if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then port=$p; break; fi; t=$((t + 1)); done
[ -n "$port" ] || fail "no free port"
"$ANVIL" --port "$port" --chain-id 31337 > "$WORK/anvil.log" 2>&1 &
PID=$!
RPC="http://127.0.0.1:$port"; i=0
while ! "$CAST" chain-id --rpc-url "$RPC" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 120 ] || fail "anvil did not start"; sleep 0.5; done
/bin/bash "$ROOT/app/scripts/deploy/deploy.sh" 31337 "$RPC" > "$WORK/deploy.log" 2>&1 || fail "deploy: $(tail -1 "$WORK/deploy.log")"
SB() { /bin/bash "$TL/safe-batch.sh" 31337 "$RPC" "$@" > "$WORK/o" 2>&1; }
blk="$("$CAST" block-number --rpc-url "$RPC")"
SB queue-adapter UniswapV4Adapter || fail "queue-adapter: $(cat "$WORK/o")"
J="$(grep '^batch:' "$WORK/o" | awk '{print $2}')"; X="${J%.json}.txt"
REG="$(deployed_addr 31337 AgentRegistry)"; V4="$(deployed_addr 31337 UniswapV4Adapter)"
[ -f "$WORK/dep/31337.json" ] && [ -n "$REG" ] || fail "no test deployments file"
SAFE="$("$CAST" call "$REG" 'owner()(address)' --rpc-url "$RPC")"
[ "$("$JQ" -r '.chainId' "$J")" = "31337" ] && [ "$("$JQ" -r '.version' "$J")" = "1.0" ] || fail "json header"
[ "$(lower "$("$JQ" -r '.meta.createdFromSafeAddress' "$J")")" = "$(lower "$SAFE")" ] || fail "json Safe"
[ "$("$JQ" '.transactions | length' "$J")" = "1" ] || fail "json length"
[ "$(lower "$("$JQ" -r '.transactions[0].to' "$J")")" = "$(lower "$REG")" ] && [ "$("$JQ" -r '.transactions[0].value' "$J")" = "0" ] || fail "json to/value"
[ "$("$JQ" -r '.transactions[0].data' "$J")" = "$("$CAST" calldata 'queueAdapter(address)' "$V4")" ] || fail "json data"
[ "$(awk '{print $2}' "$X")" = "$("$JQ" -r '.transactions[0].data' "$J")" ] || fail "txt and json differ"
grep -q '^ready:  no earlier than 20' "$WORK/o" || fail "no ready time printed"
[ "$("$CAST" block-number --rpc-url "$RPC")" = "$blk" ] || fail "a transaction was sent"
ok "queue-adapter: Transaction Builder JSON (Safe, to, value 0, calldata) matches the .txt line; ready time printed; 0 blocks mined"
SB queue-plan 1 20000000000 2592000 && fail "plan above MAX_PRICE_USD6 accepted"
grep -q "the Safe's call would revert" "$WORK/o" || fail "revert reason: $(cat "$WORK/o")"
SB nonsense && fail "unknown action accepted"
SB queue-delay 3600 && fail "delay below MIN_DELAY accepted"
n="$(ls "$WORK/tl/31337" | wc -l | tr -d ' ')"; [ "$n" = "2" ] || fail "refused actions wrote files ($n)"
ok "a reverting plan, a too-short delay and an unknown action are refused and write no batch"
"$CAST" rpc anvil_impersonateAccount "$SAFE" --rpc-url "$RPC" >/dev/null
"$CAST" rpc anvil_setBalance "$SAFE" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null
"$CAST" send --unlocked --from "$SAFE" --rpc-url "$RPC" "$REG" "$(awk '{print $2}' "$X")" >/dev/null
"$CAST" rpc evm_increaseTime 172800 --rpc-url "$RPC" >/dev/null; "$CAST" rpc evm_mine --rpc-url "$RPC" >/dev/null
/bin/bash "$TL/apply.sh" 31337 "$RPC" adapter UniswapV4Adapter > "$WORK/a" 2>&1 || fail "apply: $(cat "$WORK/a")"
SB queue-adapter UniswapV4Adapter; grep -q 'already live' "$WORK/o" || fail "re-queue of a live adapter: $(cat "$WORK/o")"
SB cancel-adapter UniswapV4Adapter; grep -q 'nothing to do' "$WORK/o" || fail "cancel with nothing pending"
SB remove-adapter UniswapV4Adapter || fail "remove: $(cat "$WORK/o")"
grep -q 'PAUSE (instant)' "$WORK/o" || fail "remove label"
ok "a live adapter: queue says 'already live', cancel says 'nothing to do', remove is labelled PAUSE (instant)"
# B:86-87: a venue gateway is queued through the timelock, applied after the delay, and removed instantly
GW_CODE="$("$JQ" -r '.bytecode.object' "$ROOT/contracts/out/DepositWalletGateway.sol/DepositWalletGateway.json")"
DEPLOYER="$("$CAST" rpc eth_accounts --rpc-url "$RPC" | "$JQ" -r '.[0]')"
GW="$("$CAST" send --unlocked --from "$DEPLOYER" --rpc-url "$RPC" --create "$GW_CODE" --json | "$JQ" -r '.contractAddress')"
[ "${#GW}" = "42" ] || fail "gateway deploy"
SB queue-venue "$GW" || fail "queue-venue: $(cat "$WORK/o")"
J="$(grep '^batch:' "$WORK/o" | awk '{print $2}')"; X="${J%.json}.txt"
[ "$("$JQ" -r '.transactions[0].data' "$J")" = "$("$CAST" calldata 'queueVenue(address)' "$GW")" ] || fail "queue-venue data"
grep -q '^ready:  no earlier than 20' "$WORK/o" || fail "queue-venue: no ready time"
"$CAST" send --unlocked --from "$SAFE" --rpc-url "$RPC" "$REG" "$(awk '{print $2}' "$X")" >/dev/null
SB queue-venue "$GW"; grep -q 'already queued' "$WORK/o" || fail "re-queue of a pending venue: $(cat "$WORK/o")"
/bin/bash "$TL/apply.sh" 31337 "$RPC" venue "$GW" > "$WORK/a" 2>&1; grep -qi 'too early\|not before\|ready' "$WORK/a" || fail "early apply: $(cat "$WORK/a")"
[ "$("$CAST" call "$REG" 'isVenue(address)(bool)' "$GW" --rpc-url "$RPC")" = "false" ] || fail "venue live before the delay"
"$CAST" rpc evm_increaseTime 172800 --rpc-url "$RPC" >/dev/null; "$CAST" rpc evm_mine --rpc-url "$RPC" >/dev/null
/bin/bash "$TL/apply.sh" 31337 "$RPC" venue "$GW" > "$WORK/a" 2>&1 || fail "apply venue: $(cat "$WORK/a")"
[ "$("$CAST" call "$REG" 'isVenue(address)(bool)' "$GW" --rpc-url "$RPC")" = "true" ] || fail "venue not live after apply"
SB queue-venue "$GW"; grep -q 'already live' "$WORK/o" || fail "re-queue of a live venue: $(cat "$WORK/o")"
SB cancel-venue "$GW"; grep -q 'nothing to do' "$WORK/o" || fail "cancel-venue with nothing pending"
SB remove-venue "$GW" || fail "remove-venue: $(cat "$WORK/o")"
grep -q 'PAUSE (instant)' "$WORK/o" || fail "remove-venue label"
J="$(grep '^batch:' "$WORK/o" | awk '{print $2}')"
[ "$("$JQ" -r '.transactions[0].data' "$J")" = "$("$CAST" calldata 'removeVenue(address)' "$GW")" ] || fail "remove-venue data"
ok "a venue gateway: queue-venue writes queueVenue, apply venue waits the delay then lists it, remove-venue is removeVenue (instant)"
printf 'PASS test_safe_batch\n'
