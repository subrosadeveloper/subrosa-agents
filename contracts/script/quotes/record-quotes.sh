#!/bin/bash
# Owner-run (macOS bash 3.2). Records one USDG->TSLA and one TSLA->USDG quote per aggregator (0x, LI.FI) on
# Robinhood Chain mainnet (4663) as fork-test fixtures. Read-only: it only GETs quote APIs and reads the block
# number; it never signs or sends a transaction. API keys are read at a hidden prompt and never written anywhere.
# An empty key skips 0x (it needs one); LI.FI also answers without a key (rate-limited).
#
# Output: contracts/test/fixtures/quotes/<aggregator>-<pair>-<block>.json
#   {aggregator, pair, chainId, block, sellToken, buyToken, sellAmount, taker, recipient, to, data, value,
#    buyAmount, minBuyAmount}
# taker / recipient are the fixed addresses the fork tests etch the adapter at and swap for (keep in sync with
# test/adapters/AdaptersFork.t.sol). Safe to re-run: each run writes new files named by block; old files stay.
set -u

CAST="$HOME/.foundry/bin/cast"
CURL=/usr/bin/curl
JQ=/usr/bin/jq
RPC="${RHC_RPC_URL:-https://rpc.mainnet.chain.robinhood.com}"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../test/fixtures/quotes"
mkdir -p "$OUT"

USDG=0x5fc5360d0400a0fd4f2af552add042d716f1d168
TSLA=0x322f0929c4625ed5bad873c95208d54e1c003b2d
VAULT=0x5b0a00000000000000000000000000000000a001       # FORK_VAULT: receives the output
ZEROX_TAKER=0x5b0a00000000000000000000000000000000a0e0 # FORK_ZEROX_ADAPTER: calls AllowanceHolder
LIFI_FROM=0x5b0a00000000000000000000000000000000a0f0   # FORK_LIFI_ADAPTER: calls the Diamond
USDG_IN=25000000          # 25 USDG
TSLA_IN=50000000000000000 # 0.05 TSLA

for t in "$CAST" "$CURL" "$JQ"; do
  if [ ! -x "$t" ]; then echo "missing tool: $t" >&2; exit 1; fi
done
CHAIN=$("$CAST" chain-id --rpc-url "$RPC") || { echo "RPC unreachable: $RPC" >&2; exit 1; }
if [ "$CHAIN" != "4663" ]; then echo "RPC is chain $CHAIN, expected 4663" >&2; exit 1; fi

printf "0x API key (Enter to skip 0x): "; read -rs ZEROX_API_KEY; echo
printf "LI.FI API key (Enter for keyless): "; read -rs LIFI_API_KEY; echo

write_fixture() { # aggregator pair block sellToken buyToken sellAmount taker recipient to data value buy minBuy
  f="$OUT/$1-$2-$3.json"
  # one compact line with a guard marker: quote calldata is long hex, not a key (.githooks/public-guard.sh)
  "$JQ" -nc --arg ag "$1" --arg pair "$2" --argjson block "$3" --arg st "$4" --arg bt "$5" --arg sa "$6" \
    --arg taker "$7" --arg rcpt "$8" --arg to "$9" --arg data "${10}" --arg value "${11}" --arg buy "${12}" \
    --arg minb "${13}" \
    '{aggregator:$ag, pair:$pair, chainId:4663, block:$block, sellToken:$st, buyToken:$bt,
      sellAmount:($sa|tonumber), taker:$taker, recipient:$rcpt, to:$to, data:$data, value:($value|tonumber),
      buyAmount:($buy|tonumber), minBuyAmount:($minb|tonumber), guard:"// not-a-key: quote calldata"}' > "$f" && echo "wrote $f"
}

dec() { # hex or decimal string -> decimal
  case "$1" in 0x*) "$CAST" to-dec "$1" ;; "") echo 0 ;; *) echo "$1" ;; esac
}

lifi() { # pair from to amount
  BLOCK=$("$CAST" block-number --rpc-url "$RPC")
  URL="https://li.quest/v1/quote?fromChain=4663&toChain=4663&fromToken=$2&toToken=$3&fromAmount=$4&fromAddress=$LIFI_FROM&toAddress=$VAULT"
  if [ -n "$LIFI_API_KEY" ]; then R=$("$CURL" -s -m 30 -H "x-lifi-api-key: $LIFI_API_KEY" "$URL")
  else R=$("$CURL" -s -m 30 "$URL"); fi
  TO=$(echo "$R" | "$JQ" -r '.transactionRequest.to // empty')
  if [ -z "$TO" ]; then echo "LI.FI $1: no quote: $(echo "$R" | "$JQ" -c '{message,code}' 2>/dev/null)" >&2; return 1; fi
  write_fixture lifi "$1" "$BLOCK" "$2" "$3" "$4" "$LIFI_FROM" "$VAULT" "$TO" \
    "$(echo "$R" | "$JQ" -r .transactionRequest.data)" "$(dec "$(echo "$R" | "$JQ" -r '.transactionRequest.value // "0"')")" \
    "$(echo "$R" | "$JQ" -r .estimate.toAmount)" "$(echo "$R" | "$JQ" -r .estimate.toAmountMin)"
}

zerox() { # pair from to amount
  BLOCK=$("$CAST" block-number --rpc-url "$RPC")
  URL="https://api.0x.org/swap/allowance-holder/quote?chainId=4663&sellToken=$2&buyToken=$3&sellAmount=$4&taker=$ZEROX_TAKER"
  R=$("$CURL" -s -m 30 -H "0x-api-key: $ZEROX_API_KEY" -H "0x-version: v2" "$URL")
  TO=$(echo "$R" | "$JQ" -r '.transaction.to // empty')
  if [ -z "$TO" ]; then echo "0x $1: no quote: $(echo "$R" | "$JQ" -c '{name,message}' 2>/dev/null)" >&2; return 1; fi
  write_fixture 0x "$1" "$BLOCK" "$2" "$3" "$4" "$ZEROX_TAKER" "$VAULT" "$TO" \
    "$(echo "$R" | "$JQ" -r .transaction.data)" "$(dec "$(echo "$R" | "$JQ" -r '.transaction.value // "0"')")" \
    "$(echo "$R" | "$JQ" -r .buyAmount)" "$(echo "$R" | "$JQ" -r .minBuyAmount)"
}

FAILED=0
if [ -n "$ZEROX_API_KEY" ]; then
  zerox usdg-tsla "$USDG" "$TSLA" "$USDG_IN" || FAILED=1
  zerox tsla-usdg "$TSLA" "$USDG" "$TSLA_IN" || FAILED=1
else
  echo "0x skipped (no key)"
fi
lifi usdg-tsla "$USDG" "$TSLA" "$USDG_IN" || FAILED=1
sleep 2
lifi tsla-usdg "$TSLA" "$USDG" "$TSLA_IN" || FAILED=1
unset ZEROX_API_KEY LIFI_API_KEY
echo "Next: run the fork tests at once (quotes go stale within minutes):"
echo "  cd contracts && RHC_RPC_URL=$RPC ~/.foundry/bin/forge test --match-test recorded_quote -vv"
exit $FAILED
