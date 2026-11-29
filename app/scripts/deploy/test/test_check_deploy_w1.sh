#!/bin/bash
# W1 rule of check-deploy.sh (D45, D48), run on a local chain added with SUBROSA_W1_CHAINS: the check passes with
# nothing listed and with USDC listed at a fixed 1 USD and 6 decimals, and fails by name on a priced asset (listed or
# only queued), a priced USDC waiting in the queue, a listed
# or pending adapter, and a listings file that names an adapter, a venue or another asset. On 99901 and 99801 the
# rule is always on.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
use_test_config
export SUBROSA_W1_CHAINS="31337"
L="$LISTINGS_DIR/31337.json"
jedit "$L" '.assets = [.assets[] | select(.symbol == "USDC")] | .adapters = []'
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/deploy" || fail "deploy"
CHECK="$D_DIR/check-deploy.sh"
SAFE="$(jget "$CONFIG_DIR/31337.json" .safe)"
REG="$(deployed_addr 31337 AgentRegistry)"
USDC="$(deployed_addr 31337 MockUSDC)"
WHYPE="$(deployed_addr 31337 MockWHYPE)"
SRC="$(deployed_addr 31337 MockWHYPESource)"
V4="$(deployed_addr 31337 UniswapV4Adapter)"
DELAY="$("$CAST" call "$REG" 'delay()(uint64)' --rpc-url "$RPC" | awk '{print $1}')"
impersonate "$SAFE"

expect_pass() {
  /bin/bash "$CHECK" 31337 "$RPC" > "$WORK/c" 2>&1 || fail "$1: check failed: $(grep -E 'MISMATCH|STOP' "$WORK/c" | head -3)"
  grep -q '^check: all [0-9]* items match on chain 31337' "$WORK/c" || fail "$1: no pass line"
  ok "$1: $(tail -1 "$WORK/c")"
}
# expect_fail <label> <key prefix>
expect_fail() {
  if /bin/bash "$CHECK" 31337 "$RPC" > "$WORK/c" 2>&1; then fail "$1: checker passed"; fi
  grep -q "^MISMATCH $2" "$WORK/c" || fail "$1: no MISMATCH $2 ($(grep -E 'MISMATCH|STOP' "$WORK/c" | head -2))"
  ok "$1: $(grep "^MISMATCH $2" "$WORK/c" | head -1 | cut -c1-110)"
}

expect_pass "fresh deploy, nothing listed"
grep -q '^w1.venue.isVenue false$' "$OUT_DIR/31337/manifest-observed.txt" || fail "the venue getter did not answer false"
ok "the registry has no venue getter"

send_as "$SAFE" "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$USDC" "(true,true,6,$ZERO)" || fail "queue USDC"
warp "$DELAY"; send_as "$SAFE" "$REG" 'applyAsset(address)' "$USDC" || fail "apply USDC"
expect_pass "USDC listed fixed at 6 decimals"

send_as "$SAFE" "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$WHYPE" "(true,false,18,$SRC)" || fail "queue WHYPE"
warp "$DELAY"; send_as "$SAFE" "$REG" 'applyAsset(address)' "$WHYPE" || fail "apply WHYPE"
expect_fail "priced asset listed" "w1.asset.$(lower "$WHYPE")"
send_as "$SAFE" "$REG" 'delistAsset(address)' "$WHYPE" || fail "delist"
expect_pass "priced asset delisted again"

# P-J-02: a queued (not yet applied) priced asset, or a priced re-listing of USDC, is caught before anyone applies it
send_as "$SAFE" "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$WHYPE" "(true,false,18,$SRC)" || fail "queue WHYPE again"
expect_fail "priced asset pending" "w1.pending.$(lower "$WHYPE")"
send_as "$SAFE" "$REG" 'cancelQueuedAsset(address)' "$WHYPE" || fail "cancel WHYPE"
send_as "$SAFE" "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$USDC" "(true,false,6,$SRC)" || fail "queue USDC priced"
expect_fail "priced USDC pending" "w1.pending.$(lower "$USDC")"
send_as "$SAFE" "$REG" 'cancelQueuedAsset(address)' "$USDC" || fail "cancel USDC"
send_as "$SAFE" "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$USDC" "(true,true,6,$ZERO)" || fail "queue USDC fixed"
expect_pass "USDC fixed pending (allowed)"
send_as "$SAFE" "$REG" 'cancelQueuedAsset(address)' "$USDC" || fail "cancel USDC fixed"
expect_pass "queue cancelled"

send_as "$SAFE" "$REG" 'queueAdapter(address)' "$V4" || fail "queue adapter"
expect_fail "adapter pending" "w1.adapter.$(lower "$V4").pending"
warp "$DELAY"; send_as "$SAFE" "$REG" 'applyAdapter(address)' "$V4" || fail "apply adapter"
expect_fail "adapter listed" "w1.adapter.$(lower "$V4").listed"
send_as "$SAFE" "$REG" 'removeAdapter(address)' "$V4" || fail "remove adapter"
expect_pass "adapter removed again"

cp "$L" "$WORK/l.bak"
jedit "$L" '.venues = []'
expect_fail "listings name venues" "w1.listings.venues"
cp "$WORK/l.bak" "$L"; jedit "$L" '.adapters = [{"name":"UniswapV4Adapter","forkProof":""}]'
expect_fail "listings name an adapter" "w1.listings.adapters"
cp "$WORK/l.bak" "$L"; jedit "$L" '.assets[0].decimals = 18'
expect_fail "listings give USDC 18 decimals" "w1.listings.assets"
cp "$WORK/l.bak" "$L"; jedit "$L" '.assets += [{"symbol":"WHYPE","token":"@MockWHYPE","fixedUsd":false,"decimals":18}]'
expect_fail "listings add a priced asset" "w1.listings.assets"
cp "$WORK/l.bak" "$L"
expect_pass "restored"
pass
