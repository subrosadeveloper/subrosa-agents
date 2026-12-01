#!/bin/bash
# Rehearsal 2026-12-01 finding 2: an armed deploy.sh re-run with nothing left to deploy exits 0 before the chain id
# prompt and before any forge call with --account (forge opens the keystore, and asks its password, before it runs).
# A forge stand-in (SUBROSA_FORGE, local anvil only) records every call and refuses --account; stdin is empty, so a
# chain id prompt would read "" and stop. Then: one stage changed -> the same armed run prompts and uses the signer.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 99901   # local chain that answers 99901 (not a fork): the typed confirmation path
use_test_config
fill_owner_fields 99901 "$(new_actor)"
SND="$(new_actor)"
echo 99901 | SUBROSA_ARM=99901 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/d1" 2>&1 || fail "deploy 1: $(tail -3 "$WORK/d1")"
d1="$(grep -c ': deploy' "$WORK/d1")"
ok "deploy 1 (armed, unlocked sender): $d1 deployed"

STUB="$WORK/forge-stub"; CALLS="$WORK/forge-calls"; : > "$CALLS"
cat > "$STUB" <<STUBEOF
#!/bin/bash
printf '%s\n' "\$*" >> "$CALLS"
case " \$* " in *" --account "*) echo "stub forge: --account would open the keystore" >&2; exit 97 ;; esac
exec "$FORGE" "\$@"
STUBEOF
chmod 700 "$STUB"
b0="$(blocknum)"; n0="$(nonce "$SND")"
# armed, no unlocked sender (so the signer would be the keystore account), nothing typed on stdin
if ! SUBROSA_FORGE="$STUB" SUBROSA_ARM=99901 SUBROSA_ACCOUNT=subrosa-test-none /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" < /dev/null > "$WORK/d2" 2>&1; then
  fail "armed re-run with nothing to deploy did not exit 0: $(tail -3 "$WORK/d2")"
fi
! grep -q 'Type the chain id' "$WORK/d2" || fail "armed re-run asked for the chain id"
grep -q -- '--account' "$CALLS" && fail "forge was called with --account: $(grep -- '--account' "$CALLS" | head -1)"
grep -q '^script ' "$CALLS" || fail "the stand-in forge was never called (the test proves nothing)"
! grep -q -- '--broadcast' "$CALLS" || fail "forge was called with --broadcast"
[ "$(grep -c ': skip' "$WORK/d2")" = "$d1" ] && ! grep -q ': deploy' "$WORK/d2" || fail "re-run was not all skip: $(grep stage "$WORK/d2")"
grep -q '^final check: all [0-9]* items match' "$WORK/d2" || fail "no final check line on the no-op run"
grep -q "^done: 0 deployed, $d1 skipped, nothing sent" "$WORK/d2" || fail "no done line: $(tail -1 "$WORK/d2")"
[ "$(blocknum)" = "$b0" ] && [ "$(nonce "$SND")" = "$n0" ] || fail "the no-op run sent something"
ok "armed re-run: $d1 skip, no prompt, no --account, no --broadcast, final check ran, 0 blocks"

# one stage changed: the same armed run now needs the signer, so it prompts (empty stdin stops it) and sends nothing
"$CAST" rpc anvil_setCode "$(deployed_addr 99901 ReceiptBoard)" 0x6001600055 --rpc-url "$RPC" >/dev/null
"$CAST" rpc evm_mine --rpc-url "$RPC" >/dev/null # a new block: forge keeps chain state per block number off 31337
: > "$CALLS"; b0="$(blocknum)"
if SUBROSA_FORGE="$STUB" SUBROSA_ARM=99901 SUBROSA_ACCOUNT=subrosa-test-none /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" < /dev/null > "$WORK/d3" 2>&1; then
  fail "a run with a stage to deploy went on without the typed chain id"
fi
grep -q "confirmation '' is not 99901" "$WORK/d3" || fail "no confirmation stop: $(tail -3 "$WORK/d3")"
[ "$(blocknum)" = "$b0" ] || fail "something was sent"
ok "with a stage to deploy the armed run still asks for the chain id (empty answer stops it, 0 blocks)"

# the stand-in forge is refused off a local anvil
( SUBROSA_FORGE="$STUB" check_chain 99901 https://rpc.example.invalid ) > "$WORK/o" 2>&1 && fail "SUBROSA_FORGE accepted off a local anvil"
grep -q 'SUBROSA_FORGE is only allowed against a local anvil' "$WORK/o" || fail "wrong stop: $(cat "$WORK/o")"
ok "SUBROSA_FORGE refused off a local anvil"
pass
