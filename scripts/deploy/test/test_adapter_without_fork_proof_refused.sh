#!/bin/bash
# R7: on 99901 an adapter is refused unless its forkProof names an existing forge test that passes against the chain,
# and in W1 it is refused after that too (D45: no oracle to bound a swap, so no adapter is listed). On 99801 any
# adapter is refused. No batch in any case. Local anvils answering 99901 and 99801.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 99901
use_test_config
SAFE="$(new_actor)"
fill_owner_fields 99901 "$SAFE"
echo 99901 | SUBROSA_ARM=99901 SUBROSA_SENDER="$(new_actor)" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/d" 2>&1 || fail "deploy: $(tail -3 "$WORK/d")"
L="$LISTINGS_DIR/99901.json"
# no USDC token exists on this plain chain; only the adapter rule is exercised here
refused() { # <label> <forkProof> <pattern>
  jedit "$L" ".assets = [] | .adapters = [{name:\"UniswapV3Adapter\", forkProof:\"$2\"}]"
  if /bin/bash "$D_DIR/queue-listings.sh" 99901 "$RPC" > "$WORK/q" 2>&1; then fail "$1: accepted"; fi
  grep -q "$3" "$WORK/q" || fail "$1: wrong reason: $(grep STOP "$WORK/q" | head -1)"
  [ ! -f "$OUT_DIR/99901/queue-batch.json" ] || fail "$1: a batch was written"
  ok "$1: $(grep STOP "$WORK/q" | head -1 | cut -c1-110)"
}
refused "empty forkProof" "" "STOP: adapter UniswapV3Adapter refused: forkProof is empty"
refused "forkProof free text" "tested on a fork, fine" "is not <file under contracts/test>:<test name>"
refused "forkProof naming a missing file" "contracts/test/fork/Nope.t.sol:test_fork_vault_lifecycle" "does not exist"
refused "forkProof naming a missing test" "contracts/test/fork/ElysiumFork.t.sol:test_fork_never_written" "has no test named"
export SUBROSA_FORK_PROOF=run
refused "a forkProof that does not pass against this chain" "contracts/test/fork/ElysiumFork.t.sol:test_fork_usdc_is_the_bridged_token" "did not pass against this chain"
refused "a passing forkProof, still W1" "contracts/test/AgentRegistry.t.sol:test_adding_power_waits" "W1 on Elysium lists no adapter"
grep -q "fork proof UniswapV3Adapter: .* passed against this chain" "$WORK/q" || fail "no pass line before the W1 refusal"
unset SUBROSA_FORK_PROOF

kill "$ANVIL_PID"; wait "$ANVIL_PID" 2>/dev/null || true; ANVIL_PID=""
start_anvil 99801
fill_owner_fields 99801 "$(new_actor)"
jedit "$CONFIG_DIR/99801.json" '.swapRouter02 = "0x000000000000000000000000000000000000C0D2"' # inert stand-in so the adapter deploys
SUBROSA_ARM=99801 SUBROSA_SENDER="$(new_actor)" /bin/bash "$D_DIR/deploy.sh" 99801 "$RPC" > "$WORK/d" 2>&1 || fail "testnet deploy: $(tail -3 "$WORK/d")"
jedit "$LISTINGS_DIR/99801.json" '.adapters = [{name:"UniswapV3Adapter", forkProof:""}]'
if /bin/bash "$D_DIR/queue-listings.sh" 99801 "$RPC" > "$WORK/q" 2>&1; then fail "99801: adapter accepted"; fi
grep -q "adapter .* W1 on Elysium lists no adapter" "$WORK/q" || fail "99801: $(grep STOP "$WORK/q" | head -1)"
ok "99801: $(grep STOP "$WORK/q" | head -1 | cut -c1-110)"
pass
