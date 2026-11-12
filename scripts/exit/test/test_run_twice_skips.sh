#!/bin/bash
# R5: safe to re-run, on a Robinhood Chain mainnet fork (anvil --accounts 1 --compute-units-per-second 30 --retries 20):
# our contracts deployed on the fork, two masters with vaults holding real USDG; run 1 takes everything out through the
# user's wallet; run 2 reads the chain, sends zero transactions and prints "nothing left".
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_fork
M0="$(master_addr 0)"; M1="$(master_addr 1)"
V0="$(open_vault "$M0" f0)"; V1="$(open_vault "$M1" f1)"
fund_fork_usdg "$V0" 25000000; fund_fork_usdg "$V1" 4000000
DEST="$(new_actor)"; USER="$(new_actor)"
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" --count 2 --execute --self-submit || fail "run 1: $(cat "$WORK/r1")"
[ "$(bal "$USDG" "$DEST")" = 29000000 ] && [ "$(bal "$USDG" "$V0")" = 0 ] && [ "$(bal "$USDG" "$V1")" = 0 ] || fail "run 1 did not empty both vaults: $(cat "$WORK/r1")"
[ "$(lower "$(agent_of "$V0")")" = "$ZERO" ] && [ "$(lower "$(agent_of "$V1")")" = "$ZERO" ] || fail "agents not revoked"
n1="$(nonce "$USER")"; b1="$(blocknum)"
ok "fork run 1: 2 masters, 2 revokes + 2 withdrawals ($n1 tx from the user's wallet), 29 USDG at --to"
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r2" "$(last6 "$DEST")" --to "$DEST" --count 2 --execute --self-submit || fail "run 2: $(cat "$WORK/r2")"
[ "$(nonce "$USER")" = "$n1" ] && [ "$(blocknum)" = "$b1" ] || fail "run 2 sent transactions"
grep -q '^nothing left' "$WORK/r2" && [ "$(grep -c 'ok:   agent already revoked' "$WORK/r2")" = 2 ] || fail "run 2: $(cat "$WORK/r2")"
ok "fork run 2: 0 transactions (user nonce $n1, block $b1 unchanged), prints: $(grep '^nothing left' "$WORK/r2")"
pass
