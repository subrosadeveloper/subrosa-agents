#!/bin/bash
# R5: queue-listings reads the chain first: pending items and items listed with the same config are skipped; a listed
# asset whose config differs is reported and never re-queued. Also: run twice before execution = same batch.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
use_test_config
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > /dev/null || fail deploy
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/q1" || fail "queue 1"
cp "$OUT_DIR/31337/queue-calls.txt" "$WORK/calls1"
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/q1b" || fail "queue 1b"
cmp -s "$WORK/calls1" "$OUT_DIR/31337/queue-calls.txt" || fail "re-run before execution changed the batch"
grep -q 'summary: 0 skipped, 0 differ, 5 to queue' "$WORK/q1" || fail "first batch: $(tail -2 "$WORK/q1")"
ok "fresh: 4 calls; re-run before execution gives the same batch"
exec_batch 31337 "$LOCAL_SAFE"
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/q2" || fail "queue 2"
[ "$(grep -c '^skip .*pending, eta 20' "$WORK/q2")" = "3" ] && grep -q '^skip book: open' "$WORK/q2" && grep -q '^skip weeklyBook: open' "$WORK/q2" || fail "pending not skipped: $(cat "$WORK/q2")"
grep -q 'batch: nothing to queue' "$WORK/q2" && [ ! -f "$OUT_DIR/31337/queue-batch.json" ] || fail "a batch was written while all pending"
ok "pending: 3 skipped with eta, both books open (daily and weekly, D79), no batch"
warp 172800
send_as "$ANVIL_ACCOUNT0" "$(deployed_addr 31337 MockWHYPESource)" 'pushNow(int256)' 2500000000 || fail "fresh price" # 2 days made it stale
/bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC" > /dev/null || fail apply
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/q3" || fail "queue 3"
grep -q 'skip asset WHYPE: listed, same config' "$WORK/q3" && grep -q 'skip UniswapV4Adapter: listed' "$WORK/q3" && grep -q 'batch: nothing to queue' "$WORK/q3" || fail "listed not skipped"
ok "listed, same config: skipped"
# the file now names another (working) price source for WHYPE than the chain has: report, do not queue
ART="$CONTRACTS/out/MockPriceSource.sol/MockPriceSource.json"
INIT="$("$JQ" -r '.bytecode.object' "$ART")$("$CAST" abi-encode 'f(string,uint32)' 'WHYPE / USD 2' 86400 | sed 's/^0x//')"
impersonate "$ANVIL_ACCOUNT0"
SRC2="$("$CAST" send --unlocked --from "$ANVIL_ACCOUNT0" --rpc-url "$RPC" --create "$INIT" --json | "$JQ" -r .contractAddress)"
send_as "$ANVIL_ACCOUNT0" "$SRC2" 'pushNow(int256)' 2500000000 || fail "second source price"
jedit "$LISTINGS_DIR/31337.json" ".assets[1].source = \"$SRC2\""
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/q4" || fail "queue 4"
grep -q '^DIFFERS asset WHYPE: listed as' "$WORK/q4" && grep -q 'summary: 4 skipped, 1 differ, 0 to queue' "$WORK/q4" || fail "differs: $(cat "$WORK/q4")"
! grep -q 'queueAsset WHYPE' "$WORK/q4" || fail "WHYPE re-queued"
ok "listed, different config: reported, not re-queued"
pass
