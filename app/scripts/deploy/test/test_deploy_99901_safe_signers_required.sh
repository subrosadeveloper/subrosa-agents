#!/bin/bash
# On 99901 the config must name the owner Safe's signer set: safeThreshold (2 or more) and safeOwners (at least that
# many addresses). A config without them, or with a bad value, stops an ARMED deploy before anything is staged or sent
# (no block mined, no deployments record), even when the Safe has no code to check yet. The committed 99901.json
# carries both and passes this check. Local anvil with chain id 99901 only.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 99901
use_test_config
fill_owner_fields 99901 "$(new_actor)"
SND="$(new_actor)"
# expect_refused <label> <jq edit> <reason>
expect_refused() {
  cp "$CONTRACTS/script/config/99901.json" "$CONFIG_DIR/99901.json"; fill_owner_fields 99901 "$(new_actor)"
  jedit "$CONFIG_DIR/99901.json" "$2"
  b0="$(blocknum)"; n0="$("$CAST" nonce "$SND" --rpc-url "$RPC")"
  if echo 99901 | SUBROSA_ALLOW_DIRTY=1 SUBROSA_ARM=99901 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/o" 2>&1; then fail "$1: deploy went on"; fi
  grep -q "$3" "$WORK/o" || fail "$1: wrong reason: $(grep STOP "$WORK/o" | head -1)"
  [ "$(blocknum)" = "$b0" ] && [ "$("$CAST" nonce "$SND" --rpc-url "$RPC")" = "$n0" ] || fail "$1: something was sent"
  [ ! -f "$DEPLOY_DIR/99901.json" ] && [ ! -f "$DEPLOY_DIR/99901.partial.json" ] || fail "$1: a deployments record was written"
  ! grep -q '^config: ok' "$WORK/o" || fail "$1: passed the config check"
  ok "$1: refused before anything was created ($(grep STOP "$WORK/o" | head -1))"
}
expect_refused "no safeThreshold and no safeOwners" 'del(.safeThreshold, .safeOwners)' 'field safeThreshold is missing'
expect_refused "no safeOwners" 'del(.safeOwners)' 'field safeOwners is missing'
expect_refused "empty safeOwners" '.safeOwners = []' 'field safeOwners is missing'
expect_refused "threshold 1" '.safeThreshold = 1' 'at least 2 is required on 99901'
expect_refused "threshold above the owner count" '.safeThreshold = 4' 'safeThreshold 4 is more than the 3 safeOwners'
expect_refused "a bad owner address" '.safeOwners[1] = "0x1234"' 'safeOwners holds a bad address'
# the committed file passes the check (dry run: nothing is sent either way)
cp "$CONTRACTS/script/config/99901.json" "$CONFIG_DIR/99901.json"; fill_owner_fields 99901 "$(new_actor)"
/bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/ok" 2>&1 || true
grep -q '^config: ok' "$WORK/ok" || fail "the committed 99901 config does not pass: $(grep STOP "$WORK/ok" | head -1)"
ok "the committed 99901.json (2 of 3 signers) passes the signer-set check"
pass
