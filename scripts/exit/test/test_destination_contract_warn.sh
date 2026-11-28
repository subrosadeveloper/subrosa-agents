#!/bin/bash
# --to with contract code on Elysium: a WARNING before the confirmation (Hyperliquid's withdraw3 pays the same address
# on Arbitrum, where that contract may not exist), never a block. A plain wallet gets no warning.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"; V0="$(open_vault "$M0" c0)"; fund_local "$USDC" "$V0" 5000000
DEST="$(new_actor)"; USER="$(new_actor)"
run_exit "$WORK/a" "" --to "$DEST" || fail "$(cat "$WORK/a")"
! grep -q 'WARNING: the destination' "$WORK/a" || fail "a plain wallet was warned about"
ok "plain wallet destination: no warning"
b0="$(blocknum)"
if SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/b" "zzzzzz" --to "$TOK2" --execute --self-submit; then fail "wrong confirmation accepted"; fi
grep -q "WARNING: the destination $TOK2 is a contract on Elysium" "$WORK/b" || fail "no contract warning: $(cat "$WORK/b")"
[ "$(grep -n 'WARNING: the destination' "$WORK/b" | cut -d: -f1)" -lt "$(grep -n 'confirmation did not match' "$WORK/b" | cut -d: -f1)" ] \
  || fail "the warning came after the confirmation"
[ "$(blocknum)" = "$b0" ] || fail "sent something on a wrong confirmation"
ok "contract destination: warned before the confirmation"
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/c" "$(lower "$(last6 "$TOK2")")" --to "$TOK2" --execute --self-submit || fail "the warning blocked the exit: $(cat "$WORK/c")"
[ "$(bal "$USDC" "$TOK2")" = 5000000 ] || fail "funds did not reach the contract destination"
ok "a warning only: with the right confirmation the exit still goes to the contract destination"
pass
