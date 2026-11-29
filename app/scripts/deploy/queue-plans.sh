#!/bin/bash
# Builds the Safe batch that queues the subscription plans from config/<chainId>.json "plans" (Overview §7: Solo 19
# USDC a month, Plus 49 USDC a month) as SubscriptionRouter.queuePlan calls. A plan already on chain with the same
# price, period and active flag is skipped; a pending plan is skipped. Sends nothing: the Safe signers sign and
# execute the batch, then anyone applies after the router delay (applyPlan). Safe to re-run.
#   /bin/bash app/scripts/deploy/queue-plans.sh <chainId> <rpcUrl>
#   /bin/bash app/scripts/deploy/queue-plans.sh <chainId> --calls-only   # print the calldata from the file, no chain
# The fee split (80/10/5/5) is fixed in the router and is not touched here.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"
[ $# -eq 2 ] || die "usage: queue-plans.sh <chainId> <rpcUrl|--calls-only>"
CHAIN="$1"; RPC="$2"
CFG="$CONFIG_DIR/$CHAIN.json"
[ -f "$CFG" ] || die "no config $CFG"
np="$("$JQ" '.plans | length' "$CFG")"
[ "$np" -gt 0 ] || die "config/$CHAIN.json has no plans"
SIG="queuePlan(uint8,(uint96,uint32,bool))"
plan_calldata() { # <index>
  local id price period
  id="$("$JQ" -r ".plans[$1].id" "$CFG")"; price="$("$JQ" -r ".plans[$1].priceUsd6" "$CFG")"; period="$("$JQ" -r ".plans[$1].periodSecs" "$CFG")"
  "$CAST" calldata "$SIG" "$id" "($price,$period,true)"
}
if [ "$RPC" = "--calls-only" ]; then
  i=0; while [ "$i" -lt "$np" ]; do printf '%s %s\n' "$("$JQ" -r ".plans[$i].name" "$CFG")" "$(plan_calldata "$i")"; i=$((i + 1)); done
  exit 0
fi
need_tools
check_chain "$CHAIN" "$RPC"
[ -f "$DEPLOY_DIR/$CHAIN.json" ] || die "no deployments/$CHAIN.json: run deploy.sh first"
ROUTER="$(deployed_addr "$CHAIN" SubscriptionRouter)"
[ -n "$ROUTER" ] && [ "$("$CAST" codesize "$ROUTER" --rpc-url "$RPC")" != "0" ] || die "SubscriptionRouter not live on chain $CHAIN"
SAFE="$("$CAST" call "$ROUTER" "owner()(address)" --rpc-url "$RPC")"
[ "$(lower "$SAFE")" = "$(lower "$(jget "$CFG" .safe)")" ] || die "router owner $SAFE is not config.safe"
OUTD="$OUT_DIR/$CHAIN"; mkdir -p "$OUTD"
CALLS="$OUTD/plan-calls.txt"; BATCH="$OUTD/plan-batch.json"; rm -f "$CALLS" "$BATCH"
n=0; i=0
while [ "$i" -lt "$np" ]; do
  id="$("$JQ" -r ".plans[$i].id" "$CFG")"; name="$("$JQ" -r ".plans[$i].name" "$CFG")"
  want="$("$JQ" -r ".plans[$i].priceUsd6" "$CFG") $("$JQ" -r ".plans[$i].periodSecs" "$CFG") true"
  cur="$("$CAST" call "$ROUTER" "plans(uint8)(uint96,uint32,bool)" "$id" --rpc-url "$RPC" | awk '{print $1}' | tr '\n' ' ' | sed 's/ $//')" || die "plans($id) read failed"
  eta="$("$CAST" call "$ROUTER" "pendingPlan(uint8)((uint96,uint32,bool),uint64)" "$id" --rpc-url "$RPC" | tail -1 | awk '{print $1}')" || die "pendingPlan($id) read failed"
  [ -n "$eta" ] || die "pendingPlan($id) came back empty"
  if [ "$cur" = "$want" ]; then say "skip plan $name: on chain, same price and period"
  elif [ "$eta" != "0" ]; then say "skip plan $name: pending, eta $eta"
  else printf '%s %s %s\n' "$ROUTER" "$(plan_calldata "$i")" "queuePlan $name" >> "$CALLS"; n=$((n + 1)); say "queue plan $name ($want)"; fi
  i=$((i + 1))
done
[ "$n" -gt 0 ] || { say "batch: nothing to queue"; exit 0; }
"$JQ" -Rn --arg chain "$CHAIN" --arg safe "$SAFE" '
  { version: "1.0", chainId: $chain, meta: { name: "Subrosa plans queue", description: "queuePlan only; applyPlan after the router delay", createdFromSafeAddress: $safe },
    transactions: [ inputs | split(" ") | { to: .[0], value: "0", data: .[1], contractMethod: null, contractInputsValues: null } ] }
' < "$CALLS" > "$BATCH"
say "batch: $n calls -> $BATCH"
