#!/bin/bash
# R4: --self-submit: the master signs withdrawBySig / revokeBySig offline and the USER's wallet sends them (here an
# unlocked local account stands in for --wallet ledger); the full balance of every token reaches --to and the agent
# is revoked. (TOK2 is a second token named with --token, as a user would for a token the registry never listed.) Also: the same exit through any relayer (--relayer, a local stand-in) and --direct (the master pays gas).
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"; M1="$(master_addr 1)"; M2="$(master_addr 2)"
V0="$(open_vault "$M0" s0)"; V1="$(open_vault "$M1" s1)"; V2="$(open_vault "$M2" s2)"
fund_local "$USDC" "$V0" 25000000; fund_local "$TOK2" "$V0" 3000000000000000000; fund_local "$USDC" "$V1" 7000000; fund_local "$USDC" "$V2" 9000000
DEST="$(new_actor)"; USER="$(new_actor)"

# dry run first: plans, sends nothing
b0="$(blocknum)"
run_exit "$WORK/dry" "" --to "$DEST" --token "$TOK2" --index 0 || fail "dry run: $(cat "$WORK/dry")"
[ "$(blocknum)" = "$b0" ] || fail "dry run sent a transaction"
grep -q "would: withdraw all 25000000 of token $(lower "$USDC")" "$WORK/dry" && grep -q 'would: revoke agent' "$WORK/dry" || fail "dry run plan: $(cat "$WORK/dry")"
ok "dry run lists revoke + 2 withdrawals and sends nothing"

SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/self" "$(last6 "$DEST")" --to "$DEST" --token "$TOK2" --index 0 --execute --self-submit || fail "self-submit: $(cat "$WORK/self")"
[ "$(bal "$USDC" "$DEST")" = 25000000 ] && [ "$(bal "$TOK2" "$DEST")" = 3000000000000000000 ] || fail "destination did not get the full balance: $(bal "$USDC" "$DEST") $(bal "$TOK2" "$DEST") $(cat "$WORK/self")"
[ "$(bal "$USDC" "$V0")" = 0 ] && [ "$(bal "$TOK2" "$V0")" = 0 ] || fail "vault not empty"
[ "$(lower "$(agent_of "$V0")")" = "$ZERO" ] || fail "agent not revoked"
[ "$(nonce "$M0")" = 1 ] || fail "the master sent a transaction in self-submit mode"
[ "$(nonce "$USER")" = 3 ] || fail "the user's wallet should have sent exactly 3 transactions, sent $(nonce "$USER")"
ok "self-submit: 3 transactions from the user's wallet; 25 USDC + 3 TOK2 reached --to; agent revoked; master sent none"

start_mock '{}'
run_exit "$WORK/relay" "$(last6 "$DEST")" --to "$DEST" --index 1 --execute --relayer "$MOCK" || fail "relayer: $(cat "$WORK/relay") $(cat "$WORK/mock.log")"
[ "$(bal "$USDC" "$DEST")" = 32000000 ] && [ "$(lower "$(agent_of "$V1")")" = "$ZERO" ] || fail "relayer path did not exit vault 1"
ok "through a relayer: master 1 signed, the relayer submitted, 7 USDC reached --to"

"$CAST" rpc anvil_setBalance "$M2" 0x2386F26FC10000 --rpc-url "$RPC" >/dev/null   # 0.01 ETH of gas money
run_exit "$WORK/direct" "$(last6 "$DEST")" --to "$DEST" --index 2 --execute --direct || fail "direct: $(cat "$WORK/direct")"
[ "$(bal "$USDC" "$DEST")" = 41000000 ] && [ "$(lower "$(agent_of "$V2")")" = "$ZERO" ] && [ "$(nonce "$M2")" = 4 ] || fail "direct path: $(cat "$WORK/direct")"
grep -q 'signing nonce burned' "$WORK/direct" || fail "direct path: no invalidateNonce after the withdrawal"
ok "direct: master 2 sent revoke + withdraw + invalidateNonce (P-B-01) itself; 9 USDC reached --to"
pass
