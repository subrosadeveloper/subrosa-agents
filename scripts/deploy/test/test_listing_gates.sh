#!/bin/bash
# queue-listings.sh checks its gates instead of trusting free text. On a local anvil answering chain 4663, with a
# stand-in Stock Token and feeds: a verifiedBy that is not "<who> <date> <https link>", a token whose symbol() is not
# the listing's, a feed whose description only contains the symbol, stock values outside the bounds, and a forkProof
# that is not an existing test (or does not pass when run) are each refused with no batch.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 4663
use_test_config
SAFE="$(new_actor)"; DEP="$(new_actor)"
fill_owner_fields 4663 "$SAFE"
echo 4663 | SUBROSA_ARM=4663 SUBROSA_SENDER="$DEP" /bin/bash "$D_DIR/deploy.sh" 4663 "$RPC" > "$WORK/d" 2>&1 || fail "deploy: $(tail -3 "$WORK/d")"
mk() { ( cd "$CONTRACTS" && "$FORGE" create "$1" --unlocked --from "$DEP" --rpc-url "$RPC" --broadcast --constructor-args "$2" 2>/dev/null | sed -n 's/^Deployed to: //p' ); }
TSLA="$(mk src/mocks/MockStock.sol:MockStock TSLA)"; XTSLA="$(mk src/mocks/MockStock.sol:MockStock XTSLA)"
FEED="$(mk src/mocks/MockAggregator.sol:MockAggregator "RHTSLA / USD")"; FEED2="$(mk src/mocks/MockAggregator.sol:MockAggregator "Robinhood TSLA / USD")"
XFEED="$(mk src/mocks/MockAggregator.sol:MockAggregator "RHXTSLA / USD")"
[ -n "$TSLA" ] && [ -n "$XTSLA" ] && [ -n "$FEED" ] && [ -n "$FEED2" ] && [ -n "$XFEED" ] || fail "stand-ins not deployed"
GOOD="ops-desk 2026-11-20 https://data.chain.link/feeds/robinhood/mainnet/tsla-usd"
V3="contracts/test/adapters/AdaptersFork.t.sol:test_fork_v3_roundtrip"
cp "$LISTINGS_DIR/4663.json" "$WORK/base.json"
# listing <jq edits>: one TSLA stock on the stand-ins, one adapter, then the edits under test
listing() {
  "$JQ" --arg t "$TSLA" --arg f "$FEED" --arg v "$GOOD" --arg p "$V3" 'del(.stockSession) | .venues = [] | .book.reporter = ""
    | .adapters = [{name:"UniswapV3Adapter", forkProof:$p}]
    | .assets = [.assets[] | select(.symbol == "TSLA") | .token = $t | .feed = $f | .verifiedBy = $v]' "$WORK/base.json" > "$LISTINGS_DIR/4663.json"
  [ -z "${1:-}" ] || jedit "$LISTINGS_DIR/4663.json" "$1"
}
refused() { # <label> <jq edits> <pattern>
  listing "$2"
  if /bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q" 2>&1; then fail "$1: accepted ($(grep summary "$WORK/q"))"; fi
  grep -q "$3" "$WORK/q" || fail "$1: wrong reason: $(grep STOP "$WORK/q" | head -1)"
  [ ! -f "$OUT_DIR/4663/queue-batch.json" ] || fail "$1: a batch was written"
  ok "$1: $(grep STOP "$WORK/q" | head -1 | cut -c1-110)"
}
accepted() { # <label> <jq edits>
  listing "$2"
  /bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q" 2>&1 || fail "$1: $(grep STOP "$WORK/q" | head -1)"
  grep -q 'summary: 0 skipped, 0 differ, 2 to queue' "$WORK/q" || fail "$1: $(grep summary "$WORK/q")"
  ok "$1: accepted"
}

accepted "a dated, linked verifiedBy on a matching token and feed" ''
accepted "the other feed naming (Robinhood TSLA / USD)" ".assets[0].feed = \"$FEED2\""
refused "verifiedBy empty" '.assets[0].verifiedBy = ""' "verifiedBy is empty"
refused "verifiedBy free text" '.assets[0].verifiedBy = "checked, looks fine"' "verifiedBy must read"
refused "verifiedBy without a link" '.assets[0].verifiedBy = "ops-desk 2026-11-20"' "verifiedBy must read"
refused "verifiedBy dated in the future" '.assets[0].verifiedBy = "ops-desk 2099-01-01 https://data.chain.link/x"' "verifiedBy must read"
refused "a token that calls itself XTSLA" ".assets[0].token = \"$XTSLA\"" "calls itself 'XTSLA'"
refused "a feed that only contains the symbol" ".assets[0].feed = \"$XFEED\"" "describes 'RHXTSLA / USD'"
refused "maxStale below an hour" '.assets[0].maxStale = 1800' "maxStale 1800 is outside"
refused "maxStale above 26 hours" '.assets[0].maxStale = 604800' "maxStale 604800 is outside"
refused "actionGuard below a day" '.assets[0].actionGuard = 3600' "actionGuard 3600 is below"
refused "forkProof free text" '.adapters[0].forkProof = "tested on a fork, fine"' "is not <file under contracts/test>:<test name>"
refused "forkProof naming a missing file" '.adapters[0].forkProof = "contracts/test/adapters/Nope.t.sol:test_fork_v3_roundtrip"' "does not exist"
refused "forkProof naming a missing test" '.adapters[0].forkProof = "contracts/test/adapters/AdaptersFork.t.sol:test_fork_never_written"' "has no test named"
# run for real: this plain chain has no pools, so the swap proof cannot pass here; a test that does pass is accepted
export SUBROSA_FORK_PROOF=run
refused "a forkProof that does not pass against this chain" '' "did not pass against this chain"
accepted "a forkProof that passes when run" '.adapters[0].forkProof = "contracts/test/AgentRegistry.t.sol:test_adding_power_waits"'
grep -q "fork proof UniswapV3Adapter: .* passed against this chain" "$WORK/q" || fail "no pass line"
pass
