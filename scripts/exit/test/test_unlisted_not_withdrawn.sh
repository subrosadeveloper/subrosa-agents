#!/bin/bash
# r2-r2_web_exit-03: a Transfer-log-only "token" (anyone can emit the log) is never withdrawn by default. The dry run
# lists it with the flag that would withdraw it; --execute sends nothing for it, so the user signs and pays for no
# junk, and real tokens in a second vault still reach --to. With --include-unlisted it is withdrawn only after every
# listed token of every vault.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"
V0="$(open_vault "$M0" u0)"; V1="$(open_vault "$M0" u1)"
fund_local "$USDC" "$V0" 25000000; fund_local "$USDC" "$V1" 7000000; fund_local "$TOK2" "$V1" 3000000000000000000
DEST="$(new_actor)"; USER="$(new_actor)"; STRANGER="$(new_actor)"

T="$("$CAST" keccak 'Transfer(address,address,uint256)' | cut -c3-)"
VP="$(printf '%064s' "$(lower "$V0" | cut -c3-)" | tr ' ' 0)"
JUNK=0x0000000000000000000000000000000000001ee7
"$CAST" rpc anvil_setCode "$JUNK" "0x7f${VP}60007f${T}60006000a300" --rpc-url "$RPC" >/dev/null
send_as "$STRANGER" "$JUNK" 'poke()' || fail "junk emit"
"$CAST" rpc anvil_setCode "$JUNK" 0x600160005260206000f3 --rpc-url "$RPC" >/dev/null   # answers 1 to every call
J="$(lower "$JUNK")"

run_exit "$WORK/dry" "" --to "$DEST" --token "$TOK2" --index 0 || fail "dry run: $(cat "$WORK/dry")"
grep -qi "unlisted.*$J.*--token" "$WORK/dry" || fail "the dry run does not list the unlisted token with the flag to withdraw it: $(cat "$WORK/dry")"
grep -qi "would: withdraw.*$J" "$WORK/dry" && fail "the dry run plans a withdrawal of an unlisted token: $(cat "$WORK/dry")"
ok "dry run: the unlisted token is listed with '--token', no withdrawal planned"

rc=0; SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/self" "$(last6 "$DEST")" --to "$DEST" --token "$TOK2" --index 0 --execute --self-submit || rc=$?
grep -qi "do: .*withdraw.*$J" "$WORK/self" && fail "--execute withdrew an unlisted token by default: $(cat "$WORK/self")"
[ "$(bal "$USDC" "$DEST")" = 32000000 ] && [ "$(bal "$TOK2" "$DEST")" = 3000000000000000000 ] || fail "real tokens did not reach --to: $(cat "$WORK/self")"
[ "$rc" = 0 ] || fail "the run failed (exit $rc) only because of an unlisted token: $(cat "$WORK/self")"
ok "execute: no junk withdrawal sent, both vaults' real tokens reached --to, exit 0"

rc=0; SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/inc" "$(last6 "$DEST")" --to "$DEST" --index 0 --execute --self-submit --include-unlisted || rc=$?
grep -qi "do: .*withdraw.*$J" "$WORK/inc" || fail "--include-unlisted did not withdraw the unlisted token: $(cat "$WORK/inc")"
grep -q "summary saved" "$WORK/inc" || fail "the run died on the junk token: $(tail -5 "$WORK/inc")"
ok "--include-unlisted: the unlisted token is tried, after the listed ones, never fatal (exit $rc)"
pass
