#!/bin/bash
# R4: --self-submit: the master signs withdrawBySig / revokeBySig offline and the USER's wallet sends them (here an
# unlocked local account stands in for --wallet ledger); the full balance of every token reaches --to and the agent
# is revoked. (MockStock emits no Transfer event, so TSLA is named with --token, as a user would for such a token.) Also: the same exit through any relayer (--relayer, a local stand-in) and --direct (the master pays gas).
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"; M1="$(master_addr 1)"; M2="$(master_addr 2)"
V0="$(open_vault "$M0" s0)"; V1="$(open_vault "$M1" s1)"; V2="$(open_vault "$M2" s2)"
fund_local "$USDG" "$V0" 25000000; fund_local "$TSLA" "$V0" 3000000000000000000; fund_local "$USDG" "$V1" 7000000; fund_local "$USDG" "$V2" 9000000
DEST="$(new_actor)"; USER="$(new_actor)"

# dry run first: plans, sends nothing
b0="$(blocknum)"
run_exit "$WORK/dry" "" --to "$DEST" --token "$TSLA" --index 0 || fail "dry run: $(cat "$WORK/dry")"
[ "$(blocknum)" = "$b0" ] || fail "dry run sent a transaction"
grep -q "would: withdraw all 25000000 of token $(lower "$USDG")" "$WORK/dry" && grep -q 'would: revoke agent' "$WORK/dry" || fail "dry run plan: $(cat "$WORK/dry")"
ok "dry run lists revoke + 2 withdrawals and sends nothing"

SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/self" "$(last6 "$DEST")" --to "$DEST" --token "$TSLA" --index 0 --execute --self-submit || fail "self-submit: $(cat "$WORK/self")"
[ "$(bal "$USDG" "$DEST")" = 25000000 ] && [ "$(bal "$TSLA" "$DEST")" = 3000000000000000000 ] || fail "destination did not get the full balance: $(bal "$USDG" "$DEST") $(bal "$TSLA" "$DEST") $(cat "$WORK/self")"
[ "$(bal "$USDG" "$V0")" = 0 ] && [ "$(bal "$TSLA" "$V0")" = 0 ] || fail "vault not empty"
[ "$(lower "$(agent_of "$V0")")" = "$ZERO" ] || fail "agent not revoked"
[ "$(nonce "$M0")" = 1 ] || fail "the master sent a transaction in self-submit mode"
[ "$(nonce "$USER")" = 3 ] || fail "the user's wallet should have sent exactly 3 transactions, sent $(nonce "$USER")"
ok "self-submit: 3 transactions from the user's wallet; 25 USDG + 3 TSLA reached --to; agent revoked; master sent none"

start_mock '{}'
run_exit "$WORK/relay" "$(last6 "$DEST")" --to "$DEST" --index 1 --execute --relayer "$MOCK" || fail "relayer: $(cat "$WORK/relay") $(cat "$WORK/mock.log")"
[ "$(bal "$USDG" "$DEST")" = 32000000 ] && [ "$(lower "$(agent_of "$V1")")" = "$ZERO" ] || fail "relayer path did not exit vault 1"
ok "through a relayer: master 1 signed, the relayer submitted, 7 USDG reached --to"

"$CAST" rpc anvil_setBalance "$M2" 0x2386F26FC10000 --rpc-url "$RPC" >/dev/null   # 0.01 ETH of gas money
run_exit "$WORK/direct" "$(last6 "$DEST")" --to "$DEST" --index 2 --execute --direct || fail "direct: $(cat "$WORK/direct")"
[ "$(bal "$USDG" "$DEST")" = 41000000 ] && [ "$(lower "$(agent_of "$V2")")" = "$ZERO" ] && [ "$(nonce "$M2")" = 3 ] || fail "direct path: $(cat "$WORK/direct")"
ok "direct: master 2 sent revoke + withdraw itself; 9 USDG reached --to"
pass
