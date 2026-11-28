#!/bin/bash
# ARMED-GUARD: Deploy.s.sol and Apply.s.sol carry their own arm (script/ArmGuard.sol). Run by hand with --broadcast
# against a chain that answers 99901, they stop before anything is sent unless SUBROSA_ARM=99901 (the variable
# deploy.sh's arm_or_dry reads). A dry run is never stopped. Local anvil only (chain id 99901, port 48100-48149).
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
free_port() { # this test's port range, never a shared default
  local p=48100
  while [ $p -le 48149 ]; do
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then echo "$p"; return 0; fi
    p=$((p + 1))
  done
  fail "no free port in 48100-48149"
}
start_anvil 99901
case "$RPC" in http://127.0.0.1:481[0-4][0-9]) ;; *) fail "not the local test anvil: $RPC";; esac
[ "$("$CAST" chain-id --rpc-url "$RPC")" = "99901" ] || fail "anvil does not answer 99901"
use_test_config
fill_owner_fields 99901 "$(new_actor)"
SND="$(new_actor)"
STAGE="$CONTRACTS/cache/deploy"; mkdir -p "$STAGE"
R="armguard-$$"
cp "$CONFIG_DIR/99901.json" "$STAGE/$R-config.json"; echo '{}' > "$STAGE/$R-prev.json"
echo '{"targets":[],"datas":[]}' > "$STAGE/$R-calls.json"
trap 'rm -f "$STAGE/$R"-*; cleanup' EXIT

deploy() { # deploy <log> [forge flags...]: Deploy.s.sol straight through forge, no bash wrapper
  local log="$1"; shift
  ( cd "$CONTRACTS" && SUBROSA_CONFIG="$STAGE/$R-config.json" SUBROSA_PREV="$STAGE/$R-prev.json" \
    SUBROSA_OUT="$STAGE/$R-out.json" SUBROSA_COMMIT=test "$FORGE" script script/Deploy.s.sol:Deploy \
    --rpc-url "$RPC" --sender "$SND" --unlocked "$@" ) > "$log" 2>&1
}
apply() {
  local log="$1"; shift
  ( cd "$CONTRACTS" && SUBROSA_CALLS="$STAGE/$R-calls.json" "$FORGE" script script/Apply.s.sol:Apply \
    --rpc-url "$RPC" --sender "$SND" --unlocked "$@" ) > "$log" 2>&1
}

unset SUBROSA_ARM   # the unarmed cases below inherit no arm from the caller
b0="$(blocknum)"
if deploy "$WORK/o1" --broadcast; then
  fail "unarmed broadcast to 99901 did not stop"; fi
grep -q 'unarmed: broadcast to 99901 needs SUBROSA_ARM=99901' "$WORK/o1" || { cat "$WORK/o1"; fail "no unarmed line"; }
[ "$(blocknum)" = "$b0" ] || fail "unarmed broadcast sent something"
ok "Deploy --broadcast without SUBROSA_ARM stops, 0 blocks"

if SUBROSA_ARM=99801 deploy "$WORK/o2" --broadcast; then fail "SUBROSA_ARM=99801 broadcast to 99901 did not stop"; fi
grep -q 'unarmed: broadcast to 99901' "$WORK/o2" || fail "no unarmed line for a wrong arm"
[ "$(blocknum)" = "$b0" ] || fail "wrong arm sent something"
ok "Deploy --broadcast with SUBROSA_ARM=99801 stops, 0 blocks"

deploy "$WORK/o3" \
  || { grep -E 'Error|revert' "$WORK/o3" | head -5; fail "unarmed dry run was stopped"; }
[ "$(blocknum)" = "$b0" ] || fail "dry run sent something"
ok "Deploy dry run without SUBROSA_ARM simulates, 0 blocks"

if apply "$WORK/o4" --broadcast; then
  fail "unarmed Apply broadcast did not stop"; fi
grep -q 'unarmed: broadcast to 99901' "$WORK/o4" || fail "no unarmed line from Apply"
ok "Apply --broadcast without SUBROSA_ARM stops"

SUBROSA_ARM=99901 apply "$WORK/o5" --broadcast || { grep -E 'Error|revert' "$WORK/o5" | head -5; fail "armed Apply stopped"; }
ok "Apply --broadcast with SUBROSA_ARM=99901 runs"

SUBROSA_ARM=99901 deploy "$WORK/o6" --broadcast --slow || { grep -E 'Error|revert' "$WORK/o6" | head -5; fail "armed broadcast stopped"; }
[ "$(blocknum)" != "$b0" ] || fail "armed broadcast sent nothing"
ok "Deploy --broadcast with SUBROSA_ARM=99901 deploys ($(( $(blocknum) - b0 )) blocks)"
pass
