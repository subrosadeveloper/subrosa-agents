#!/bin/bash
# deploy.sh is resumable, tied to its config's chain, refuses a dirty tree on 99901 and publishes sources.
#  1. A broadcast that stops part-way (the sender runs out of gas money) records what landed in
#     deployments/<chain>.partial.json; the next run skips exactly those contracts and sends only the rest.
#  2. blocks.<Name> is the block of the creation receipt, not the one block number the script saw.
#  3. A source the verifier does not accept fails the run after the record is written; a re-run skips every stage
#     and repeats only the verification.
#  4. A config whose chainId is not the chain stops before anything is sent.
#  5. On 99901 an uncommitted file stops the run before forge; the test allowance is ignored off a local anvil.
# Local anvil only.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
MARK="$CONTRACTS/script/.resume-test-$$"
trap 'rm -f "$MARK"; cleanup' EXIT
start_anvil 31337
use_test_config
D="$DEPLOY_DIR/31337.json"; P="$DEPLOY_DIR/31337.partial.json"
SND="$(new_actor)"
setbal() { "$CAST" rpc anvil_setBalance "$SND" "$("$CAST" to-hex "$("$CAST" to-wei "$1")")" --rpc-url "$RPC" >/dev/null; }

# stand-in for "forge verify-contract": logs each call; refuses one contract while $WORK/refuse names it
cat > "$WORK/verifier" <<'V'
#!/bin/bash
echo "$1 $2" >> "$VERIFY_CALLS"
if [ -f "$VERIFY_REFUSE" ] && [ "$2" = "$(cat "$VERIFY_REFUSE")" ]; then echo "no match"; exit 1; fi
echo "verified"
V
chmod +x "$WORK/verifier"
export VERIFY_CALLS="$WORK/verify-calls" VERIFY_REFUSE="$WORK/refuse" SUBROSA_VERIFIER="$WORK/verifier"
echo "src/ReceiptBoard.sol:ReceiptBoard" > "$VERIFY_REFUSE"

# 1. the sender can pay for the first few contracts only
setbal 0.004
if SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run1" 2>&1; then fail "run 1 should stop part-way"; fi
grep -q "stopped part-way" "$WORK/run1" || fail "run 1: no part-way message: $(tail -2 "$WORK/run1")"
[ -f "$P" ] || fail "no partial record after a part-way broadcast"
[ ! -f "$D" ] || fail "a part-way broadcast wrote the full deployments file"
n="$("$JQ" -r '.addresses | length' "$P")"
[ "$n" -ge 1 ] && [ "$n" -lt 11 ] || fail "partial record holds $n contracts"
for a in $("$JQ" -r '.addresses[]' "$P"); do [ "$("$CAST" codesize "$a" --rpc-url "$RPC")" != "0" ] || fail "$a recorded without code"; done
[ ! -f "$VERIFY_CALLS" ] || fail "sources were published after a part-way broadcast"
ok "a part-way broadcast records the $n contracts that landed"

setbal 100
if SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run2" 2>&1; then fail "run 2 should fail on the refused source"; fi
grep -q "^resume: " "$WORK/run2" || fail "run 2 did not resume: $(head -3 "$WORK/run2")"
[ "$(grep -c ': skip' "$WORK/run2")" = "$n" ] || fail "run 2 skipped $(grep -c ': skip' "$WORK/run2") stages, not $n"
[ "$(grep -c ': deploy' "$WORK/run2")" = "$((11 - n))" ] || fail "run 2 deployed $(grep -c ': deploy' "$WORK/run2") stages, not $((11 - n))"
[ -f "$D" ] || fail "run 2 wrote no deployments file"
for k in $("$JQ" -r '.addresses | keys[]' "$P" 2>/dev/null || true); do fail "partial record left behind ($k)"; done
[ "$("$JQ" -r '.partial // false' "$D")" = "false" ] || fail "the finished record is marked partial"
grep -q "^final check: all [0-9]* items match" "$WORK/run2" || fail "run 2: no final-state line"
ok "the next run skips those $n and deploys the other $((11 - n)); the partial record is gone"

# 2. receipt blocks
for name in AgentRegistry SubscriptionRouter UniswapV3Adapter; do
  a="$(deployed_addr 31337 "$name")"; b="$(jget "$D" ".blocks.$name")"
  [ "$("$CAST" code "$a" --block "$b" --rpc-url "$RPC")" != "0x" ] || fail "$name has no code at its recorded block $b"
  [ "$("$CAST" code "$a" --block "$((b - 1))" --rpc-url "$RPC")" = "0x" ] || fail "$name already had code before its recorded block $b"
done
[ "$(jget "$D" .blocks.AgentVaultImplementation)" = "$(jget "$D" .blocks.AgentVaultFactory)" ] || fail "implementation block differs from the factory's"
ok "blocks are the creation receipts' blocks"

# 3. a refused source fails the run; the re-run only verifies
grep -q "1 of 8 sources were not accepted" "$WORK/run2" || fail "run 2: refused source not reported: $(tail -2 "$WORK/run2")"
rm -f "$VERIFY_REFUSE" "$VERIFY_CALLS"
n0="$(nonce "$SND")"
SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run3" 2>&1 || fail "run 3: $(tail -2 "$WORK/run3")"
[ "$(nonce "$SND")" = "$n0" ] || fail "run 3 sent transactions"
grep -q "^sources: 8 of 8 published" "$WORK/run3" || fail "run 3: sources line missing"
[ "$(grep -c . "$VERIFY_CALLS")" = "8" ] || fail "verifier called $(grep -c . "$VERIFY_CALLS") times"
grep -q "^$(deployed_addr 31337 AgentVaultImplementation) src/AgentVault.sol:AgentVault$" "$VERIFY_CALLS" || fail "implementation not published as AgentVault"
! grep -q "Mock" "$VERIFY_CALLS" || fail "a local stand-in was published"
ok "a refused source fails the run; the re-run sends nothing and publishes all 8"
unset SUBROSA_VERIFIER
( SUBROSA_VERIFIER=/bin/true verify_sources 31337 https://rpc.example.invalid "$WORK/v" ) > "$WORK/o" 2>&1 && fail "the stand-in verifier was accepted off a local anvil"
ok "the stand-in verifier is refused off a local anvil"
( verify_sources 99801 https://rpc.example.invalid "$WORK/v" ) > "$WORK/o" 2>&1 || fail "verify on another chain failed"
grep -q "^sources: not published on chain 99801" "$WORK/o" || fail "a testnet run would publish sources unasked: $(cat "$WORK/o")"
ok "off 99901 nothing is published unless asked"

# 4. config for another chain
rm -f "$D"
jedit "$CONFIG_DIR/31337.json" '.chainId = 99901'
n0="$(nonce "$SND")"
if SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run4" 2>&1; then fail "a config for chain 99901 deployed on 31337"; fi
grep -q "chainId is not this chain" "$WORK/run4" || fail "run 4: wrong reason: $(tail -2 "$WORK/run4")"
[ "$(nonce "$SND")" = "$n0" ] && [ ! -f "$D" ] && [ ! -f "$P" ] || fail "run 4 sent or recorded something"
jedit "$CONFIG_DIR/31337.json" 'del(.chainId)'
if SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/run4b" 2>&1; then fail "a config without chainId deployed"; fi
grep -q "chainId missing" "$WORK/run4b" || fail "run 4b: wrong reason: $(tail -2 "$WORK/run4b")"
ok "a config that names another chain, or none, stops before anything is sent"

# 5. clean tree on 99901 (plain anvil with that chain id; the Safe has no code there, so the Safe check is skipped)
kill "$ANVIL_PID" 2>/dev/null || true; wait "$ANVIL_PID" 2>/dev/null || true
start_anvil 99901
SND="$(new_actor)"; S="$(new_actor)"
fill_owner_fields 99901 "$S"
: > "$MARK"
n0="$(nonce "$SND")"
if echo 99901 | SUBROSA_ALLOW_DIRTY= SUBROSA_ARM=99901 SUBROSA_SENDER="$SND" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/run5" 2>&1; then
  fail "99901 deployed from a tree with an uncommitted file"
fi
grep -q "only from a clean tree" "$WORK/run5" || fail "run 5: wrong reason: $(tail -2 "$WORK/run5")"
[ "$(nonce "$SND")" = "$n0" ] && [ ! -f "$DEPLOY_DIR/99901.json" ] || fail "run 5 sent or recorded something"
ok "99901: an uncommitted file stops the run: $(grep STOP "$WORK/run5" | head -1 | cut -c1-90)"
( SUBROSA_ALLOW_DIRTY=1 require_clean_tree 99901 https://rpc.example.invalid ) > "$WORK/o" 2>&1 && fail "the test allowance worked off a local anvil"
( SUBROSA_ALLOW_DIRTY=1 require_clean_tree 99901 "$RPC" ) > "$WORK/o" 2>&1 || fail "the test allowance did not work on a local anvil"
( SUBROSA_ALLOW_DIRTY= require_clean_tree 99801 https://rpc.example.invalid ) > "$WORK/o" 2>&1 || fail "the gate fired on another chain"
rm -f "$MARK"
ok "the test allowance is ignored off a local anvil"
pass
