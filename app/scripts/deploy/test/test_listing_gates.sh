#!/bin/bash
# queue-listings.sh checks its gates instead of trusting free text. On a local anvil answering chain 99901 with a
# stand-in USDC: USDC at a fixed 1 USD and 6 decimals is the one listing W1 accepts (D45); a priced asset is refused
# for a bad verifiedBy ("<who> <date> <https link>"), a token whose symbol() is not the listing's, and, with all of
# that right, by the W1 rule itself; USDC at other decimals or priced is refused; a file naming venues is refused
# (D48), and a 6-decimal token named USDC at an address other than config.usdc is refused (P-A-01). On a plain local chain (31337, no W1 rule) the price-source gates refuse a priced asset with no source, a
# source with no code and a fixed asset that names a source. Every refusal writes no batch.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 99901
use_test_config
SAFE="$(new_actor)"; DEP="$(new_actor)"
fill_owner_fields 99901 "$SAFE"
# mk <contract> [constructor args...] (--constructor-args takes every word after it, so it goes last)
mk() { local c="$1"; shift; ( cd "$CONTRACTS" && "$FORGE" create "$c" --unlocked --from "$DEP" --rpc-url "$RPC" --broadcast ${1:+--constructor-args "$@"} 2>/dev/null | sed -n 's/^Deployed to: //p' ); }
USDC="$(mk src/mocks/MockUSDC.sol:MockUSDC)"
WHYPE="$(mk src/mocks/MockERC20.sol:MockERC20 "Wrapped HYPE" WHYPE 18)"
SRC="$(mk src/mocks/MockPriceSource.sol:MockPriceSource "WHYPE / USD" 86400)"
FAKE="$(mk src/mocks/MockERC20.sol:MockERC20 "Fake USDC" USDC 6)" # P-A-01: a look-alike at another address
[ -n "$USDC" ] && [ -n "$WHYPE" ] && [ -n "$SRC" ] && [ -n "$FAKE" ] || fail "stand-ins not deployed"
send_as "$DEP" "$SRC" 'pushNow(int256)' 2500000000 || fail "price"
jedit "$CONFIG_DIR/99901.json" ".usdc = \"$USDC\""
echo 99901 | SUBROSA_ARM=99901 SUBROSA_SENDER="$DEP" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/d" 2>&1 || fail "deploy: $(tail -3 "$WORK/d")"
GOOD="ops-desk 2026-11-20 https://example.org/feeds/whype-usd"
cp "$LISTINGS_DIR/99901.json" "$WORK/base.json"
# listing <chain> <jq edits>: the committed W1 file (USDC on the stand-in), then the edits under test
listing() {
  "$JQ" --arg u "$USDC" '.assets[0].token = $u' "$WORK/base.json" > "$LISTINGS_DIR/$1.json"
  [ -z "${2:-}" ] || jedit "$LISTINGS_DIR/$1.json" "$2"
}
PRICED="{symbol:\"WHYPE\", token:\"$WHYPE\", fixedUsd:false, decimals:18, source:\"$SRC\", verifiedBy:\"$GOOD\"}"
refused() { # <chain> <label> <jq edits> <pattern>
  listing "$1" "$3"
  if /bin/bash "$D_DIR/queue-listings.sh" "$1" "$RPC" > "$WORK/q" 2>&1; then fail "$2: accepted ($(grep summary "$WORK/q"))"; fi
  grep -q "$4" "$WORK/q" || fail "$2: wrong reason: $(grep STOP "$WORK/q" | head -1)"
  [ ! -f "$OUT_DIR/$1/queue-batch.json" ] || fail "$2: a batch was written"
  ok "$2: $(grep STOP "$WORK/q" | head -1 | cut -c1-110)"
}

listing 99901 ''
/bin/bash "$D_DIR/queue-listings.sh" 99901 "$RPC" > "$WORK/q" 2>&1 || fail "W1 file: $(grep STOP "$WORK/q" | head -1)"
grep -q 'summary: 0 skipped, 0 differ, 1 to queue' "$WORK/q" || fail "W1 file: $(grep summary "$WORK/q")"
grep -q 'queueAsset USDC' "$OUT_DIR/99901/queue-calls.txt" || fail "USDC not in the batch"
rm -f "$OUT_DIR/99901/queue-batch.json"
ok "W1 file: USDC fixed at 6 decimals, 1 call"

refused 99901 "USDC at 18 decimals" '.assets[0].decimals = 18' "W1 on Elysium lists only USDC, fixedUsd, 6 decimals"
refused 99901 "USDC priced by a source" ".assets[0].fixedUsd = false | .assets[0].source = \"$SRC\" | .assets[0].verifiedBy = \"$GOOD\"" "W1 on Elysium lists only USDC"
refused 99901 "verifiedBy empty" ".assets += [$PRICED] | .assets[1].verifiedBy = \"\"" "verifiedBy is empty"
refused 99901 "verifiedBy free text" ".assets += [$PRICED] | .assets[1].verifiedBy = \"checked, looks fine\"" "verifiedBy must read"
refused 99901 "verifiedBy without a link" ".assets += [$PRICED] | .assets[1].verifiedBy = \"ops-desk 2026-11-20\"" "verifiedBy must read"
refused 99901 "verifiedBy dated in the future" ".assets += [$PRICED] | .assets[1].verifiedBy = \"ops-desk 2099-01-01 https://example.org/x\"" "verifiedBy must read"
refused 99901 "a token that calls itself USDC" ".assets += [$PRICED] | .assets[1].token = \"$USDC\"" "calls itself 'USDC'"
refused 99901 "a priced asset with every gate met" ".assets += [$PRICED]" "asset WHYPE: W1 on Elysium lists only USDC"
refused 99901 "a 6-decimal token named USDC that is not config.usdc" ".assets[0].token = \"$FAKE\"" "is not the configured USDC"
refused 99901 "a file that names venues" '.venues = []' "the registry has no venue list"

# price-source gates, on a plain local chain (no W1 rule)
kill "$ANVIL_PID"; wait "$ANVIL_PID" 2>/dev/null || true; ANVIL_PID=""
start_anvil 31337
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/d" 2>&1 || fail "local deploy: $(tail -3 "$WORK/d")"
cp "$LISTINGS_DIR/31337.json" "$WORK/base.json"
listing() { cp "$WORK/base.json" "$LISTINGS_DIR/$1.json"; [ -z "${2:-}" ] || jedit "$LISTINGS_DIR/$1.json" "$2"; }
refused 31337 "a priced asset with no source" ".assets[1].source = \"$ZERO\"" "a priced asset needs a price source"
refused 31337 "a source with no code" '.assets[1].source = "0x000000000000000000000000000000000000c0de"' "has no code"
refused 31337 "a fixed asset naming a source" '.assets[0].source = "@MockWHYPESource"' "a fixed-price asset names no price source"
pass
