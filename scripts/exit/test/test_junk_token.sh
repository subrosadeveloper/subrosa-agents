#!/bin/bash
# RC24 (r1-web_exit-07): a stranger's junk "token" that emits Transfer(x, vault, 1) never stops the exit. Junk A sits at
# a low address (sorted before every real token) and answers 1 to every call, so balanceOf never drops to 0 after the
# withdrawal; junk B emitted its log and then has no code. The real tokens still reach --to, the junk is skipped or
# reported with a warning, and the run finishes. Since r2-r2_web_exit-03 junk is only listed by default, so the
# withdrawal attempt runs with --include-unlisted.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"
V0="$(open_vault "$M0" j0)"
fund_local "$USDC" "$V0" 25000000; fund_local "$TOK2" "$V0" 3000000000000000000
DEST="$(new_actor)"; USER="$(new_actor)"; STRANGER="$(new_actor)"

T="$("$CAST" keccak 'Transfer(address,address,uint256)' | cut -c3-)"
VP="$(printf '%064s' "$(lower "$V0" | cut -c3-)" | tr ' ' 0)"
EMIT="0x7f${VP}60007f${T}60006000a300"          # LOG3(Transfer, 0, vault) then STOP
ANSWER_ONE=0x600160005260206000f3                # returns uint256(1) to any call
JUNK_A=0x0000000000000000000000000000000000001ee7
JUNK_B=0x0000000000000000000000000000000000002ee7
for j in "$JUNK_A" "$JUNK_B"; do
  "$CAST" rpc anvil_setCode "$j" "$EMIT" --rpc-url "$RPC" >/dev/null
  send_as "$STRANGER" "$j" 'poke()' || fail "junk emit"
done
"$CAST" rpc anvil_setCode "$JUNK_A" "$ANSWER_ONE" --rpc-url "$RPC" >/dev/null
"$CAST" rpc anvil_setCode "$JUNK_B" 0x --rpc-url "$RPC" >/dev/null

run_exit "$WORK/dry" "" --to "$DEST" --token "$TOK2" --index 0 || fail "dry run: $(cat "$WORK/dry")"
grep -qi "skip.*$(lower "$JUNK_B")" "$WORK/dry" || fail "the code-less junk token is not reported as skipped: $(cat "$WORK/dry")"
ok "dry run: a code-less Transfer emitter is skipped with a warning"

# the junk that never empties is a failed step, so the run exits 1, but only after every other step has run
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/self" "$(last6 "$DEST")" --to "$DEST" --token "$TOK2" --index 0 --execute --self-submit --include-unlisted || true
grep -q "summary saved" "$WORK/self" || fail "self-submit exit died on a junk token: $(tail -5 "$WORK/self")"
[ "$(bal "$USDC" "$DEST")" = 25000000 ] && [ "$(bal "$TOK2" "$DEST")" = 3000000000000000000 ] || fail "real tokens did not reach --to: $(cat "$WORK/self")"
[ "$(lower "$(agent_of "$V0")")" = "$ZERO" ] || fail "agent not revoked"
grep -q "STUCK.*$(lower "$JUNK_A")" "$WORK/self" || fail "the junk token that will not empty is not reported: $(cat "$WORK/self")"
ok "self-submit: USDC and TOK2 reached --to past a junk token at a low address; the junk is reported, never fatal"
pass
