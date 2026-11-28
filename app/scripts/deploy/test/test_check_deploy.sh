#!/bin/bash
# Path 16: check-deploy.sh passes on a fresh deploy.sh deploy, sends nothing, and fails on each tampered item:
# runtime code, an owner, a payee in the config, a recorded codehash, and the owner Safe's guard, fallback handler and
# modules.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
export SUBROSA_CONFIG_DIR="$WORK/config"
mkdir -p "$SUBROSA_CONFIG_DIR"
cp "$CONTRACTS/script/config/31337.json" "$SUBROSA_CONFIG_DIR/31337.json"
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/deploy" || fail "deploy"
CHECK="$D_DIR/check-deploy.sh"

n0="$(nonce "$ANVIL_ACCOUNT0")"; b0="$(blocknum)"
/bin/bash "$CHECK" 31337 "$RPC" > "$WORK/c0" 2>&1 || fail "clean deploy did not pass: $(grep -E 'MISMATCH|STOP' "$WORK/c0" | head -3)"
grep -q '^check: all [0-9]* items match on chain 31337' "$WORK/c0" || fail "no pass line"
[ "$(nonce "$ANVIL_ACCOUNT0")" = "$n0" ] && [ "$(blocknum)" = "$b0" ] || fail "the checker sent a transaction"
[ -s "$OUT_DIR/31337/manifest-expected.txt" ] || fail "no manifest written"
ok "clean: $(tail -1 "$WORK/c0"), no transaction"

# expect_fail <label> <key>: the checker exits 1 and names <key>
expect_fail() {
  if /bin/bash "$CHECK" 31337 "$RPC" > "$WORK/c" 2>&1; then fail "$1: checker passed"; fi
  grep -q "^MISMATCH $2:" "$WORK/c" || fail "$1: no MISMATCH $2 ($(grep -E 'MISMATCH|STOP' "$WORK/c" | head -2))"
  ok "$1: $(grep "^MISMATCH $2:" "$WORK/c" | cut -c1-90)"
}

# 1. config: a payee the deploy did not use
"$JQ" '.payees.ops = "0x0000000000000000000000000000000000000009"' "$CONTRACTS/script/config/31337.json" \
  > "$SUBROSA_CONFIG_DIR/31337.json"
expect_fail "payee" "payee.SubscriptionRouter.ops"
cp "$CONTRACTS/script/config/31337.json" "$SUBROSA_CONFIG_DIR/31337.json"

# 2. owner: registry slot 0 (Owned2Step.owner) rewritten to a stranger
reg="$(deployed_addr 31337 AgentRegistry)"
o0="$("$CAST" storage "$reg" 0 --rpc-url "$RPC")"
"$CAST" rpc anvil_setStorageAt "$reg" 0x0 "0x000000000000000000000000000000000000000000000000000000000000bad1" --rpc-url "$RPC" >/dev/null # not-a-key: a stranger address in an owner slot
expect_fail "owner" "owner.AgentRegistry"
"$CAST" rpc anvil_setStorageAt "$reg" 0x0 "$o0" --rpc-url "$RPC" >/dev/null

# 3. code: other runtime code at the recorded ReceiptBoard address
rb="$(deployed_addr 31337 ReceiptBoard)"
good="$("$CAST" code "$rb" --rpc-url "$RPC")"
"$CAST" rpc anvil_setCode "$rb" 0x6001600055 --rpc-url "$RPC" >/dev/null
expect_fail "code" "code.ReceiptBoard"
"$CAST" rpc anvil_setCode "$rb" "$good" --rpc-url "$RPC" >/dev/null

# 4. recorded codehash edited in the deployments file
f="$DEPLOY_DIR/31337.json"; cp "$f" "$WORK/dep.bak"
"$JQ" '.codehash.AgentVaultFactory = "'"$(printf '%064d' 1)"'"' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
expect_fail "codehash" "codehash.AgentVaultFactory"
cp "$WORK/dep.bak" "$f"

# 5. the owner Safe gains a guard, a module or an unknown fallback handler (P-J-01): MockSafe code at the Safe address
SAFE="$(jget "$CONTRACTS/script/config/31337.json" .safe)"
"$CAST" rpc anvil_setCode "$SAFE" "$(cd "$CONTRACTS" && "$FORGE" inspect test/utils/MockSafe.sol:MockSafe deployedBytecode)" --rpc-url "$RPC" >/dev/null
/bin/bash "$CHECK" 31337 "$RPC" > "$WORK/c5" 2>&1 || fail "a plain Safe did not pass: $(grep MISMATCH "$WORK/c5" | head -2)"
grep -q '^MISMATCH' "$WORK/c5" && fail "plain Safe mismatch"
"$CAST" rpc anvil_setStorageAt "$SAFE" "$SAFE_GUARD_SLOT" "0x000000000000000000000000000000000000000000000000000000000000bad2" --rpc-url "$RPC" >/dev/null # not-a-key: public Safe code hash, storage slot or test word
expect_fail "guard" "safe.guard"
"$CAST" rpc anvil_setStorageAt "$SAFE" "$SAFE_GUARD_SLOT" "0x$(printf '%064d' 0)" --rpc-url "$RPC" >/dev/null
"$CAST" rpc anvil_setStorageAt "$SAFE" "$SAFE_HANDLER_SLOT" "0x000000000000000000000000000000000000000000000000000000000000bad3" --rpc-url "$RPC" >/dev/null # not-a-key: public Safe code hash, storage slot or test word
expect_fail "fallback handler" "safe.fallbackHandler"
"$CAST" rpc anvil_setStorageAt "$SAFE" "$SAFE_HANDLER_SLOT" "0x$(printf '%064d' 0)" --rpc-url "$RPC" >/dev/null
A="$(new_actor)"; send_as "$A" "$SAFE" 'addModule(address)' 0x000000000000000000000000000000000000bad1 || fail "addModule"
expect_fail "module" "safe.modules"
"$CAST" rpc anvil_setCode "$SAFE" 0x --rpc-url "$RPC" >/dev/null

/bin/bash "$CHECK" 31337 "$RPC" > "$WORK/c9" 2>&1 || fail "restored deploy did not pass again"
ok "restored: passes again"
pass
