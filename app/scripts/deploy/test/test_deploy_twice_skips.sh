#!/bin/bash
# R2: the second run skips every stage and sends zero transactions; a stage whose recorded code changed is redeployed.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run1" || fail "run 1"
n1="$(nonce "$ANVIL_ACCOUNT0")"; b1="$(blocknum)"
d1="$(grep -c ': deploy' "$WORK/run1")"
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run2" || fail "run 2"
[ "$(nonce "$ANVIL_ACCOUNT0")" = "$n1" ] && [ "$(blocknum)" = "$b1" ] || fail "run 2 sent transactions"
[ "$(grep -c ': skip' "$WORK/run2")" = "$d1" ] || fail "run 2 did not skip all $d1 stages"
! grep -q ': deploy' "$WORK/run2" || fail "run 2 deployed something"
ok "run 2: $d1 skip, 0 transactions"
# tamper: different code at the recorded ReceiptBoard address -> only that stage deploys again
rb="$(deployed_addr 31337 ReceiptBoard)"
"$CAST" rpc anvil_setCode "$rb" 0x6001600055 --rpc-url "$RPC" >/dev/null
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run3" || fail "run 3"
[ "$(grep -c ': deploy' "$WORK/run3")" = "1" ] && grep -q 'stage ReceiptBoard: deploy' "$WORK/run3" || fail "run 3 should redeploy only ReceiptBoard"
ok "changed code at a recorded address is redeployed, nothing else"
pass
