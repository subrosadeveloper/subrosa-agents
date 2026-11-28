#!/bin/bash
# P-B-01: a direct revoke does not use the factory nonce, so the exit's --direct mode has the master call factory
# invalidateNonce() once, after every withdrawal, so a bind or policy signature it gave out earlier dies. It never
# holds up the withdrawal: a failed burn prints a note, nothing is counted stuck and the exit still succeeds.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"; V0="$(open_vault "$M0" d0)"; fund_local "$USDC" "$V0" 25000000
DEST="$(new_actor)"; USER="$(new_actor)"
fnonce() { cnum "$FAC" 'nonces(address)(uint256)' "$M0" --rpc-url "$RPC"; }
n0="$(fnonce)"
rc=0; SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/d" "$(last6 "$DEST")" --to "$DEST" --execute --direct --top-up-gas || rc=$?
[ "$rc" = 0 ] || fail "direct exit (exit $rc): $(cat "$WORK/d")"
[ "$(bal "$USDC" "$DEST")" = 25000000 ] && [ "$(bal "$USDC" "$V0")" = 0 ] || fail "vault not emptied: $(cat "$WORK/d")"
[ "$(lower "$(agent_of "$V0")")" = "$ZERO" ] || fail "agent not revoked"
[ "$(fnonce)" = $((n0 + 1)) ] || fail "factory nonce $n0 -> $(fnonce), expected one burn: $(cat "$WORK/d")"
grep -q 'signing nonce burned' "$WORK/d" || fail "no burn line: $(cat "$WORK/d")"
# order: the burn comes after the withdrawal, never before it
lw="$(grep -n "do:   withdraw all" "$WORK/d" | head -1 | cut -d: -f1)"; lb="$(grep -n "do:   invalidateNonce" "$WORK/d" | cut -d: -f1)"
[ -n "$lw" ] && [ -n "$lb" ] && [ "$lb" -gt "$lw" ] || fail "burn not after the withdrawal: $(cat "$WORK/d")"
ok "direct mode: revoke, withdrawal, then invalidateNonce (factory nonce $n0 -> $((n0 + 1))), 25 USDC at --to"

# a burn that fails: the factory's invalidateNonce reverts; the withdrawal still lands and the exit still succeeds
M1="$(master_addr 1)"; V1="$(open_vault "$M1" d1)"; fund_local "$USDC" "$V1" 4000000
"$CAST" rpc anvil_setCode "$FAC" 0x60006000fd --rpc-url "$RPC" >/dev/null   # every call to the factory reverts
rc=0; SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/f" "$(last6 "$DEST")" --to "$DEST" --count 2 --execute --direct --top-up-gas || rc=$?
[ "$(bal "$USDC" "$V1")" = 0 ] && [ "$(bal "$USDC" "$DEST")" = 29000000 ] || fail "withdrawal held up by the failed burn: $(cat "$WORK/f")"
grep -q 'note: the signing nonce of master' "$WORK/f" || fail "no note for the failed burn: $(cat "$WORK/f")"
! grep -q 'signing nonce burned' "$WORK/f" || fail "claims a burn that failed"
[ "$rc" = 0 ] || fail "a failed burn made the exit fail (exit $rc): $(cat "$WORK/f")"
ok "a failed burn: 4 USDC still at --to, one note, exit 0"
pass
