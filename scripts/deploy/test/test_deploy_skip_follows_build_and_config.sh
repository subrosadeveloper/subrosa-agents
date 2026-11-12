#!/bin/bash
# EVM-1 (Path 18): a re-run skips a stage only when the recorded code is live AND it was built from the current
# build and config. A changed payee in the config redeploys the router; a recorded stage from another build
# (its init-code digest differs) is redeployed; nothing else moves.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
export SUBROSA_CONFIG_DIR="$WORK/config"
mkdir -p "$SUBROSA_CONFIG_DIR"
cp "$CONTRACTS/script/config/31337.json" "$SUBROSA_CONFIG_DIR/31337.json"
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run1" || fail "run 1"
r1="$(deployed_addr 31337 SubscriptionRouter)"

# config change: a new ops payee. The router (constructor argument) must deploy again; every other stage skips.
"$JQ" '.payees.ops = "0x0000000000000000000000000000000000000009"' "$CONTRACTS/script/config/31337.json" \
  > "$SUBROSA_CONFIG_DIR/31337.json"
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run2" || fail "run 2"
grep -q 'stage SubscriptionRouter: deploy' "$WORK/run2" || fail "router skipped after a config change: $(grep Router "$WORK/run2")"
[ "$(grep -c ': deploy' "$WORK/run2")" = "1" ] || fail "run 2 deployed more than the router: $(grep ': deploy' "$WORK/run2")"
r2="$(deployed_addr 31337 SubscriptionRouter)"
[ "$(lower "$r2")" != "$(lower "$r1")" ] || fail "router address did not change"
o="$("$CAST" call "$r2" "ops()(address)" --rpc-url "$RPC")"
[ "$(lower "$o")" = "0x0000000000000000000000000000000000000009" ] || fail "new router ops is $o"
ok "a config change redeploys the router only"

# build change: the recorded ReceiptBoard came from another build (same live code, other init-code digest)
f="$DEPLOY_DIR/31337.json"
"$JQ" '.initcode.ReceiptBoard = "'"$(printf '%064d' 0)"'"' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run3" || fail "run 3"
grep -q 'stage ReceiptBoard: deploy' "$WORK/run3" || fail "ReceiptBoard skipped though its build differs"
[ "$(grep -c ': deploy' "$WORK/run3")" = "1" ] || fail "run 3 deployed more than ReceiptBoard"
ok "a stage recorded from another build is redeployed"

# a file from before the digest existed (no initcode section) skips nothing
"$JQ" 'del(.initcode)' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run4" || fail "run 4"
! grep -q ': skip' "$WORK/run4" || fail "run 4 skipped a stage with no recorded digest"
ok "no recorded digest: every stage deploys"
pass
