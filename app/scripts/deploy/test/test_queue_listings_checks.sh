#!/bin/bash
# queue-listings: a chain read error stops the run (never read as "pending"); a pending asset whose queued config
# differs from the file is refused with no batch; an open book with a different reporter is flagged DIFFERS.
# Local anvil plus a mock RPC (mock-rpc.ts) that fails one eth_call selector like a rate-limited public RPC.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
use_test_config
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > /dev/null || fail deploy

# 1. an RPC error on pendingAsset() aborts the run
MPORT="$(free_port)"
/opt/homebrew/bin/bun "$T_DIR/mock-rpc.ts" "$MPORT" "$RPC" "$("$CAST" sig 'pendingAsset(address)')" > "$WORK/mock.log" 2>&1 &
MOCK_PID=$!
trap 'kill "$MOCK_PID" 2>/dev/null || true; wait "$MOCK_PID" 2>/dev/null || true; cleanup' EXIT
i=0; until "$CAST" chain-id --rpc-url "http://127.0.0.1:$MPORT" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 40 ] || fail "mock rpc did not start"; sleep 0.25; done
if /bin/bash "$D_DIR/queue-listings.sh" 31337 "http://127.0.0.1:$MPORT" > "$WORK/e" 2>&1; then fail "an RPC error did not stop the run"; fi
grep -q "^STOP: asset .*pendingAsset() read failed" "$WORK/e" || fail "wrong stop: $(cat "$WORK/e")"
! grep -q "pending, eta" "$WORK/e" || fail "an RPC error was read as pending"
[ ! -f "$OUT_DIR/31337/queue-batch.json" ] || fail "a batch was written"
ok "RPC error on pendingAsset(): $(grep STOP "$WORK/e")"

# 2. queue and execute, then change the file: the pending WHYPE config names another (working) price source ->
#    refused, no batch
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > /dev/null || fail "queue"
exec_batch 31337 "$LOCAL_SAFE"
ART="$CONTRACTS/out/MockPriceSource.sol/MockPriceSource.json"
INIT="$("$JQ" -r '.bytecode.object' "$ART")$("$CAST" abi-encode 'f(string,uint32)' 'WHYPE / USD 2' 86400 | sed 's/^0x//')"
impersonate "$ANVIL_ACCOUNT0"
SRC2="$("$CAST" send --unlocked --from "$ANVIL_ACCOUNT0" --rpc-url "$RPC" --create "$INIT" --json | "$JQ" -r .contractAddress)"
send_as "$ANVIL_ACCOUNT0" "$SRC2" 'pushNow(int256)' 2500000000 || fail "second source price"
jedit "$LISTINGS_DIR/31337.json" ".assets[1].source = \"$SRC2\""
if /bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/p" 2>&1; then fail "a differing pending config was not refused"; fi
grep -q "^REFUSED asset WHYPE: pending as" "$WORK/p" && grep -q "^STOP: 1 pending item(s) differ" "$WORK/p" || fail "refusal: $(cat "$WORK/p")"
[ ! -f "$OUT_DIR/31337/queue-batch.json" ] || fail "a batch was written"
ok "pending config differs from the file: refused"
jedit "$LISTINGS_DIR/31337.json" '.assets[1].source = "@MockWHYPESource"'

# 3. the open book has a different reporter than the file -> DIFFERS
jedit "$LISTINGS_DIR/31337.json" '.book.reporter = "0x00000000000000000000000000000000000c0ffe"'
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/b" 2>&1 || fail "book run: $(cat "$WORK/b")"
grep -q "^DIFFERS book: reporter" "$WORK/b" && grep -q "1 differ" "$WORK/b" || fail "book: $(cat "$WORK/b")"
ok "open book with another reporter: $(grep DIFFERS "$WORK/b")"
pass
