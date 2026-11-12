#!/bin/bash
# R3: SUBROSA_ARM for another chain stops before anything is sent; on 4663 a wrong typed chain id stops too.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 46630
use_test_config
fill_owner_fields 46630 "$(new_actor)"
SND="$(new_actor)"; b0="$(blocknum)"
if SUBROSA_ARM=4663 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 46630 "$RPC" > "$WORK/o" 2>&1; then fail "mismatched arm did not stop"; fi
grep -q 'STOP: SUBROSA_ARM=4663 but the target is chain 46630' "$WORK/o" || fail "no stop line"
[ "$(blocknum)" = "$b0" ] || fail "something was sent"
ok "deploy.sh: arm for 4663 on 46630 stops, 0 blocks"
if SUBROSA_ARM=4663 /bin/bash "$D_DIR/apply-listings.sh" 46630 "$RPC" > "$WORK/o" 2>&1; then :; fi
[ "$(blocknum)" = "$b0" ] || fail "apply sent something"
kill "$ANVIL_PID"; wait "$ANVIL_PID" 2>/dev/null || true
start_anvil 4663   # local chain that answers 4663 (not a fork): exercises the typed confirmation
fill_owner_fields 4663 "$(new_actor)"
SND="$(new_actor)"; b0="$(blocknum)"
if echo 46630 | SUBROSA_ARM=4663 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 4663 "$RPC" > "$WORK/o" 2>&1; then fail "wrong confirmation did not stop"; fi
grep -q "confirmation '46630' is not 4663" "$WORK/o" || fail "no confirmation stop line"
[ "$(blocknum)" = "$b0" ] || fail "something was sent"
ok "4663: typed 46630 at the prompt stops, 0 blocks"
echo 4663 | SUBROSA_ARM=4663 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 4663 "$RPC" > "$WORK/o" 2>&1 || fail "typed 4663 should broadcast"
[ "$(blocknum)" != "$b0" ] || fail "typed 4663 sent nothing"
ok "4663: typed 4663 broadcasts"
pass
