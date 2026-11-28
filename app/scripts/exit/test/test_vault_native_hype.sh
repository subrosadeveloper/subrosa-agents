#!/bin/bash
# P-I-02 (port review r1, from poc/P-I/review_pi02_vault_native_hype.sh): native HYPE at a vault (sent to its address
# before it opened, or forced in) is read and withdrawn by a direct withdrawEth from the master (the owner call; the
# relayer has no BySig form of it), never "nothing left".
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"; V0="$(open_vault "$M0" w0)"; fund_local "$USDC" "$V0" 25000000
DEST="$(new_actor)"; USER="$(new_actor)"
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" --execute --self-submit || fail "run 1: $(cat "$WORK/r1")"
rc=0; run_exit "$WORK/c" "" --to "$DEST" || rc=$?
grep -q '^nothing left on chain' "$WORK/c" || fail "control: expected nothing left (exit $rc): $(cat "$WORK/c")"
ok "control: after the exit, an empty vault reads nothing left"
"$CAST" rpc anvil_setBalance "$V0" 0x4563918244F40000 --rpc-url "$RPC" >/dev/null   # 5 HYPE
[ "$("$CAST" balance "$V0" --rpc-url "$RPC")" = 5000000000000000000 ] || fail "setBalance"
rc=0; run_exit "$WORK/h" "" --to "$DEST" || rc=$?
! grep -q '^nothing left' "$WORK/h" || fail "vault holds 5 HYPE, exit says nothing left (exit $rc)"
grep -q "would: withdrawEth all 5000000000000000000 wei of HYPE from $V0 to $DEST" "$WORK/h" || fail "dry plan (exit $rc): $(cat "$WORK/h")"
ok "dry run: plans withdrawEth of the 5 HYPE"
before="$("$CAST" balance "$DEST" --rpc-url "$RPC")"
rc=0; SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/x" "$(last6 "$DEST")" --to "$DEST" --execute --self-submit --top-up-gas || rc=$?
[ "$rc" = 0 ] || fail "execute (exit $rc): $(cat "$WORK/x")"
[ "$("$CAST" balance "$V0" --rpc-url "$RPC")" = 0 ] || fail "vault still holds HYPE: $(cat "$WORK/x")"
[ "$(printf '%s-%s\n' "$("$CAST" balance "$DEST" --rpc-url "$RPC")" "$before" | /usr/bin/bc)" = 5000000000000000000 ] || fail "destination did not get 5 HYPE"
rc=0; run_exit "$WORK/z" "" --to "$DEST" || rc=$?
grep -q '^nothing left on chain' "$WORK/z" || fail "after withdrawEth (exit $rc): $(cat "$WORK/z")"
ok "execute (self-submit mode): withdrawEth sent from the master, 5 HYPE at the destination, then nothing left"
pass
