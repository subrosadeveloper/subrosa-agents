#!/bin/bash
# R3: SUBROSA_ARM for another chain stops before anything is sent; on 99901 a wrong typed chain id stops too.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 99801
use_test_config
fill_owner_fields 99801 "$(new_actor)"
SND="$(new_actor)"; b0="$(blocknum)"
if SUBROSA_ARM=99901 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 99801 "$RPC" > "$WORK/o" 2>&1; then fail "mismatched arm did not stop"; fi
grep -q 'STOP: SUBROSA_ARM=99901 but the target is chain 99801' "$WORK/o" || fail "no stop line"
[ "$(blocknum)" = "$b0" ] || fail "something was sent"
ok "deploy.sh: arm for 99901 on 99801 stops, 0 blocks"
if SUBROSA_ARM=99901 /bin/bash "$D_DIR/apply-listings.sh" 99801 "$RPC" > "$WORK/o" 2>&1; then :; fi
[ "$(blocknum)" = "$b0" ] || fail "apply sent something"
kill "$ANVIL_PID"; wait "$ANVIL_PID" 2>/dev/null || true
start_anvil 99901   # local chain that answers 99901 (not a fork): exercises the typed confirmation
fill_owner_fields 99901 "$(new_actor)"
SND="$(new_actor)"; b0="$(blocknum)"
if echo 99801 | SUBROSA_ARM=99901 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/o" 2>&1; then fail "wrong confirmation did not stop"; fi
grep -q "confirmation '99801' is not 99901" "$WORK/o" || fail "no confirmation stop line"
[ "$(blocknum)" = "$b0" ] || fail "something was sent"
ok "99901: typed 99801 at the prompt stops, 0 blocks"
echo 99901 | SUBROSA_ARM=99901 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/o" 2>&1 || fail "typed 99901 should broadcast"
[ "$(blocknum)" != "$b0" ] || fail "typed 99901 sent nothing"
ok "99901: typed 99901 broadcasts"
pass
