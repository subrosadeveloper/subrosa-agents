#!/bin/bash
# R7: on 4663 an adapter whose forkProof is empty is refused (no batch). Runs on a local anvil answering chain 4663.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 4663
use_test_config
SAFE="$(new_actor)"
fill_owner_fields 4663 "$SAFE"
echo 4663 | SUBROSA_ARM=4663 SUBROSA_SENDER="$(new_actor)" /bin/bash "$D_DIR/deploy.sh" 4663 "$RPC" > "$WORK/d" 2>&1 || fail "deploy: $(tail -3 "$WORK/d")"
# assets need the real tokens (fork test covers them); here only the adapter rule is exercised
jedit "$LISTINGS_DIR/4663.json" '.assets = [] | .venues = [] | .book.reporter = "" | .adapters[1].forkProof = ""'
if /bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q" 2>&1; then fail "empty forkProof was accepted"; fi
grep -q 'STOP: adapter UniswapV3Adapter refused: forkProof is empty' "$WORK/q" || fail "$(cat "$WORK/q")"
[ ! -f "$OUT_DIR/4663/queue-batch.json" ] || fail "a batch was written"
ok "UniswapV3Adapter with empty forkProof on 4663: refused, no batch"
jedit "$LISTINGS_DIR/4663.json" '.adapters[1].forkProof = "contracts/test/adapters/AdaptersFork.t.sol:test_fork_v3_roundtrip"'
/bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q" 2>&1 || fail "with proofs: $(cat "$WORK/q")"
grep -q 'summary: 0 skipped, 0 differ, 3 to queue' "$WORK/q" || fail "$(cat "$WORK/q")"
ok "with a forkProof: both adapters and the stock session queue"
pass
