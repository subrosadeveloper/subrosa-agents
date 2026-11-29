#!/bin/bash
# Elysium testnet has no USDC (docs/research/elysium-facts.md section 10): config/99801.json sets testnetUsdc, so the
# deploy adds a stand-in MockUSDC, the router takes it as its USDC, check-deploy passes with the W1 rule, and the
# committed 99801 listings queue exactly that USDC at a fixed 1 USD. testnetUsdc on 99901 stops before forge.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 99801
use_test_config
S="$(new_actor)"
fill_owner_fields 99801 "$S"
SUBROSA_ARM=99801 SUBROSA_SENDER="$(new_actor)" /bin/bash "$D_DIR/deploy.sh" 99801 "$RPC" > "$WORK/d" 2>&1 || fail "deploy: $(tail -3 "$WORK/d")"
M="$(deployed_addr 99801 MockUSDC)"
[ -n "$M" ] || fail "no MockUSDC recorded"
[ "$("$CAST" call "$M" 'symbol()(string)' --rpc-url "$RPC")" = '"USDC"' ] || fail "stand-in symbol"
[ "$("$CAST" call "$M" 'decimals()(uint8)' --rpc-url "$RPC")" = "6" ] || fail "stand-in decimals"
[ "$(lower "$("$CAST" call "$(deployed_addr 99801 SubscriptionRouter)" 'usdc()(address)' --rpc-url "$RPC")")" = "$(lower "$M")" ] || fail "router usdc is not the stand-in"
grep -q '^final check: all [0-9]* items match' "$WORK/d" || fail "no final check line"
grep -q '^w1.venue.isVenue false$' "$OUT_DIR/99801/manifest-observed.txt" || fail "W1 rule did not run on 99801"
ok "99801: MockUSDC stand-in deployed, router uses it, check-deploy (W1) passes"
/bin/bash "$D_DIR/queue-listings.sh" 99801 "$RPC" > "$WORK/q" 2>&1 || fail "queue: $(grep STOP "$WORK/q")"
grep -q 'summary: 0 skipped, 0 differ, 1 to queue' "$WORK/q" || fail "queue: $(grep summary "$WORK/q")"
grep -q "queueAsset USDC $M" "$OUT_DIR/99801/queue-calls.txt" || fail "batch does not queue the stand-in"
ok "99801 listings: 1 call, queueAsset USDC on the stand-in"

kill "$ANVIL_PID"; wait "$ANVIL_PID" 2>/dev/null || true; ANVIL_PID=""
start_anvil 99901
fill_owner_fields 99901 "$(new_actor)"
jedit "$CONFIG_DIR/99901.json" '.testnetUsdc = true'
if echo 99901 | SUBROSA_ARM=99901 SUBROSA_SENDER="$(new_actor)" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/m" 2>&1; then fail "testnetUsdc accepted on 99901"; fi
grep -q 'testnetUsdc is only for the Elysium testnet' "$WORK/m" || fail "wrong stop: $(grep STOP "$WORK/m")"
[ ! -f "$DEPLOY_DIR/99901.json" ] || fail "99901 recorded a deployment"
ok "99901: testnetUsdc stops the run, nothing recorded"
pass
