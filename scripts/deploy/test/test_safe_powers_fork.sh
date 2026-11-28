#!/bin/bash
# P-J-01: assert_safe refuses an owner Safe whose threshold can be bypassed or whose transactions can be blocked.
# On an anvil fork of Elysium 99901 (needs network: ELYSIUM_RPC_URL or the public Elysium RPC), real Safe 1.4.1 proxies
# (2 of 3) are created through ProxyFactory 1.4.1 with SafeL2 1.4.1. A plain one (with and without the 1.4.1 fallback
# handler) is accepted; one with a module, one with a guard, one with an unknown fallback handler and a storage mimic
# (MockSafe: same slot 0 and views, other code) are refused. Nothing is sent to a real chain.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil fork
[ "$("$CAST" chain-id --rpc-url "$RPC")" = "99901" ] || fail "the fork is not chain 99901"
FACTORY=0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67
SAFEL2=0x29fcB43b46531BcA003ddC8FCB67FFE91900C762
O1=0x00000000000000000000000000000000000a0001; O2=0x00000000000000000000000000000000000a0002; O3=0x00000000000000000000000000000000000a0003
CFG="$WORK/cfg.json"
printf '{"safeThreshold":"2","safeOwners":["%s","%s","%s"]}' "$O1" "$O2" "$O3" > "$CFG"
SND="$(new_actor)"
# new_safe <fallback handler>: a real 2-of-3 Safe 1.4.1 proxy, address printed
new_safe() {
  local init a
  init="$("$CAST" calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" "[$O1,$O2,$O3]" 2 "$ZERO" 0x "$1" "$ZERO" 0 "$ZERO")"
  SALT="$((RANDOM * 32768 + RANDOM))" # new_safe runs in a subshell: a counter would not advance
  a="$("$CAST" call "$FACTORY" "createProxyWithNonce(address,bytes,uint256)(address)" "$SAFEL2" "$init" "$SALT" --from "$SND" --rpc-url "$RPC")" || fail "proxy address"
  send_as "$SND" "$FACTORY" "createProxyWithNonce(address,bytes,uint256)" "$SAFEL2" "$init" "$SALT" || fail "proxy create"
  echo "$a"
}
accept() { ( assert_safe 99901 "$2" "$CFG" "$RPC" ) > "$WORK/o" 2>&1 || fail "$1 refused: $(cat "$WORK/o")"; ok "$1 accepted: $(cat "$WORK/o")"; }
refuse() {
  if ( assert_safe 99901 "$2" "$CFG" "$RPC" ) > "$WORK/o" 2>&1; then fail "$1 accepted as owner: $(cat "$WORK/o")"; fi
  grep -q "$3" "$WORK/o" || fail "$1: wrong reason: $(cat "$WORK/o")"
  ok "$1 refused: $(cat "$WORK/o")"
}
pad() { printf '0x%064s' "${1#0x}" | tr ' ' 0; }

S="$(new_safe "$ZERO")" || exit 1; accept "plain Safe, no fallback handler" "$S"
S="$(new_safe "$SAFE_FALLBACK_HANDLER")" || exit 1; accept "plain Safe, 1.4.1 fallback handler" "$S"

# the state a module-enabling setup (or a later enableModule) leaves: modules[SENTINEL] = M, modules[M] = SENTINEL
S="$(new_safe "$SAFE_FALLBACK_HANDLER")" || exit 1; M=0x000000000000000000000000000000000000bad1
slot_of() { "$CAST" index address "$1" 1; } # Safe 1.4.1: modules is the mapping at storage slot 1
"$CAST" rpc anvil_setStorageAt "$S" "$(slot_of 0x0000000000000000000000000000000000000001)" "$(pad $M)" --rpc-url "$RPC" >/dev/null
"$CAST" rpc anvil_setStorageAt "$S" "$(slot_of $M)" "$(pad 0x1)" --rpc-url "$RPC" >/dev/null
[ "$("$CAST" call "$S" 'isModuleEnabled(address)(bool)' $M --rpc-url "$RPC")" = "true" ] || fail "the module did not take"
refuse "Safe with a module" "$S" "has a module enabled"

S="$(new_safe "$SAFE_FALLBACK_HANDLER")" || exit 1
"$CAST" rpc anvil_setStorageAt "$S" "$SAFE_GUARD_SLOT" "$(pad 0xbad2)" --rpc-url "$RPC" >/dev/null
refuse "Safe with a guard" "$S" "has a guard set"

S="$(new_safe 0x000000000000000000000000000000000000bad3)" || exit 1
refuse "Safe with an unknown fallback handler" "$S" "fallback handler is 0x"

BC="$(cd "$CONTRACTS" && "$FORGE" inspect test/utils/MockSafe.sol:MockSafe bytecode)" || fail "build MockSafe"
args="$("$CAST" abi-encode "f(address,address[],uint256)" "$SAFEL2" "[$O1,$O2,$O3]" 2)"
MIM="$("$CAST" send --unlocked --from "$SND" --rpc-url "$RPC" --json --create "$BC${args#0x}" | "$JQ" -r .contractAddress)"
refuse "storage mimic of a Safe" "$MIM" "codehash is not the SafeProxy 1.4.1 one"
pass
