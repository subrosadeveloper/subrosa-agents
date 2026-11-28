#!/bin/bash
# deploy.sh asserts the Safe and the final state: the owner must be a Safe 1.4.1 proxy whose threshold and signer set
# match the config; a non-Safe contract, a wrong threshold or a wrong signer set stops the run before forge runs.
# A good run ends with check-deploy.sh's "all items match" line. Local anvil only; the Safe is test/utils/MockSafe.sol.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
export SUBROSA_CONFIG_DIR="$WORK/config"
mkdir -p "$SUBROSA_CONFIG_DIR"
BASE="$CONTRACTS/script/config/31337.json"
SND="$(new_actor)"
SINGLETON="0x41675C099F32341bf84BFc5382aF534df5C7461a"
O1="0x00000000000000000000000000000000000a0001"; O2="0x00000000000000000000000000000000000a0002"; O3="0x00000000000000000000000000000000000a0003"
BC="$(cd "$CONTRACTS" && "$FORGE" inspect test/utils/MockSafe.sol:MockSafe bytecode)" || fail "build MockSafe"

# mock_safe <singleton> <owners csv> <threshold>: prints the new contract's address
mock_safe() {
  local args
  args="$("$CAST" abi-encode "f(address,address[],uint256)" "$1" "[$2]" "$3")"
  "$CAST" send --unlocked --from "$SND" --rpc-url "$RPC" --json --create "$BC${args#0x}" | "$JQ" -r .contractAddress
}
# cfg <safe> <threshold> <owners json>
cfg() { "$JQ" --arg s "$1" --argjson t "$2" --argjson o "$3" '.safe = $s | .safeThreshold = $t | .safeOwners = $o' "$BASE" > "$SUBROSA_CONFIG_DIR/31337.json"; }
OWN='["'$O1'","'$O2'","'$O3'"]'

# expect_stop <label> <pattern>
expect_stop() {
  if /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/o" 2>&1; then fail "$1: deploy went on"; fi
  grep -q "$2" "$WORK/o" || fail "$1: wrong reason: $(grep STOP "$WORK/o" | head -1)"
  [ ! -f "$DEPLOY_DIR/31337.json" ] || fail "$1: a deployments file was written"
  ok "$1 stops: $(grep STOP "$WORK/o" | head -1)"
}

S="$(mock_safe 0x000000000000000000000000000000000000dEaD "$O1,$O2,$O3" 2)"; cfg "$S" 2 "$OWN"
expect_stop "a contract that is not a Safe" "is not a Safe 1.4.1 proxy"
S="$(mock_safe "$SINGLETON" "$O1,$O2,$O3" 1)"; cfg "$S" 2 "$OWN"
expect_stop "a wrong threshold" "threshold is 1, config says 2"
S="$(mock_safe "$SINGLETON" "$O1,$O2,$O3" 3)"; cfg "$S" 4 "$OWN"
expect_stop "a threshold above the owner count is refused by config" "threshold is 3, config says 4"
S="$(mock_safe "$SINGLETON" "$O1,$O2,0x00000000000000000000000000000000000b0009" 2)"; cfg "$S" 2 "$OWN"
expect_stop "a wrong signer set" "signer set differs"
# P-J-01: a module bypasses the threshold, a guard can block the Safe, an unknown fallback handler can sign for it
S="$(mock_safe "$SINGLETON" "$O1,$O2,$O3" 2)"; cfg "$S" 2 "$OWN"
send_as "$SND" "$S" 'addModule(address)' 0x0000000000000000000000000000000000000Bad
expect_stop "a Safe with a module" "has a module enabled"
S="$(mock_safe "$SINGLETON" "$O1,$O2,$O3" 2)"; cfg "$S" 2 "$OWN"
"$CAST" rpc anvil_setStorageAt "$S" "$SAFE_GUARD_SLOT" 0x0000000000000000000000000000000000000000000000000000000000000bad --rpc-url "$RPC" >/dev/null # not-a-key: public Safe code hash, storage slot or test word
expect_stop "a Safe with a guard" "has a guard set"
S="$(mock_safe "$SINGLETON" "$O1,$O2,$O3" 2)"; cfg "$S" 2 "$OWN"
"$CAST" rpc anvil_setStorageAt "$S" "$SAFE_HANDLER_SLOT" 0x0000000000000000000000000000000000000000000000000000000000000bad --rpc-url "$RPC" >/dev/null # not-a-key: public Safe code hash, storage slot or test word
expect_stop "a Safe with an unknown fallback handler" "fallback handler is 0x"

S="$(mock_safe "$SINGLETON" "$O3,$O1,$O2" 2)"; cfg "$S" 2 "$OWN"
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/good" 2>&1 || fail "good Safe: $(grep STOP "$WORK/good" | head -2)"
grep -q "^safe: .* is a Safe, 2 of 3 signers" "$WORK/good" || fail "no safe line"
grep -q "^final check: all [0-9]* items match on chain 31337" "$WORK/good" || fail "no final-state line: $(tail -2 "$WORK/good")"
ok "a matching Safe deploys and the final state is read back: $(grep '^final check' "$WORK/good")"
pass
