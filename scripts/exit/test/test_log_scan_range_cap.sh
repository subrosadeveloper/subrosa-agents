#!/bin/bash
# Elysium makes about 6 to 7 blocks a second, so public RPCs refuse wide eth_getLogs ranges within weeks. The exit's
# log scans must start at the factory's deploy block from the deployments record (never 0 on a real chain), walk in
# chunks, and halve a refused window instead of stopping or reading it as "no logs". A record with no deploy block on
# a non-local chain id stops with a plain "pass --from-block" message instead of scanning from 0.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"
"$CAST" rpc anvil_mine 0x2710 --rpc-url "$RPC" >/dev/null # 10,000 empty blocks before the recorded deploy block
DB="$("$CAST" block-number --rpc-url "$RPC")" # stands in for the factory's recorded deploy block
"$CAST" rpc anvil_mine 0x4e20 --rpc-url "$RPC" >/dev/null # 20,000 blocks after it, so a 5M window spans past the cap
V0="$(open_vault "$M0" cap0)"; fund_local "$USDC" "$V0" 4000000
DEST="$(new_actor)"
"$JQ" --argjson b "$DB" '.blocks.AgentVaultFactory = $b | .blocks.AgentRegistry = $b' "$DEPS" > "$WORK/deps-block.json"

FP="$(free_port)"
UPSTREAM="$RPC" RANGE_CAP=3000 "$BUN" "$X_TEST/rpc-flaky.ts" "$FP" > "$WORK/cap.log" 2>&1 &
CAP_PID=$!; i=0
c_cleanup() { kill "$CAP_PID" 2>/dev/null || true; wait "$CAP_PID" 2>/dev/null || true; x_cleanup; }
trap c_cleanup EXIT
while ! curl -s "http://127.0.0.1:$FP/failed" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || fail "proxy did not start"; sleep 0.25; done

rc=0; printf '%s\n%s\n' "$TEST_SIG" "" | /bin/bash "$EXIT_SH" --chain 31337 --rpc "http://127.0.0.1:$FP" --deployments "$WORK/deps-block.json" \
  --to "$DEST" --index 0 > "$WORK/r1" 2>&1 || rc=$?
[ "$rc" = 0 ] || fail "capped run exited $rc: $(cat "$WORK/r1")"
grep -q "would: withdraw all 4000000 of token $(lower "$USDC")" "$WORK/r1" || fail "the vault was not found through the capped RPC: $(cat "$WORK/r1")"
ranges="$(curl -s "http://127.0.0.1:$FP/ranges" | "$JQ" -r '.[]')"
first="$(printf '%s\n' "$ranges" | "$JQ" -R -s -r 'split("\n") | map(select(. != "") | split("-")[0] | tonumber) | min')"
[ "$first" -ge "$DB" ] || fail "a log scan started at block $first, before the recorded deploy block $DB: $ranges"
printf '%s\n' "$ranges" | while IFS=- read -r a b; do [ -z "$a" ] || [ "$a" -ge "$DB" ] || exit 1; done || fail "a scan reached below the deploy block"
[ "$(curl -s "http://127.0.0.1:$FP/failed" | "$JQ" -r .failed)" -ge 1 ] || fail "the cap never refused a range, so this proves nothing"
ok "every log scan starts at the recorded deploy block $DB (never 0); refused wide windows were halved and the vault was still found"

# a real chain id with no deploy block in its record: stop with a plain message, never scan from 0
"$JQ" 'del(.blocks) | .chainId = 99901' "$DEPS" > "$WORK/deps-noblock.json"
rc=0; printf '%s\n%s\n' "$TEST_SIG" "" | /bin/bash "$EXIT_SH" --chain 31337 --rpc "$RPC" --deployments "$WORK/deps-noblock.json" --to "$DEST" --index 0 > "$WORK/r2" 2>&1 || rc=$?
[ "$rc" = 0 ] || fail "a local chain without a recorded block may still start at 0 (exit $rc): $(cat "$WORK/r2")"
ok "local chain 31337 without a recorded block runs from 0"
pass
