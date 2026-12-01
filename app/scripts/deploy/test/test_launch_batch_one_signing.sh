#!/bin/bash
# Rehearsal 2026-12-01 finding 4: the listings (queueAsset/queueAdapter, openBook daily and weekly) and the plans
# (queuePlan Solo and Plus) go out in ONE Safe batch (launch-batch.sh), so the signers sign once; after the delay
# apply-listings.sh and timelock/apply.sh plan <ID> apply them. A re-run with nothing left writes no batch.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
grep -nE 'delist|remove[A-Z]|transferOwnership|acceptOwnership|setPayees|queueDelay|queuePayees' "$D_DIR/launch-batch.sh" "$D_DIR/queue-plans.sh" \
  | grep -vE '^[^:]*:[0-9]+:#' && fail "launch-batch.sh or queue-plans.sh mentions a forbidden call"
start_anvil 31337
use_test_config
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > /dev/null || fail deploy
/bin/bash "$D_DIR/launch-batch.sh" 31337 "$RPC" > "$WORK/l1" 2>&1 || fail "launch batch: $(cat "$WORK/l1")"
B="$OUT_DIR/31337/launch-batch.json"; C="$OUT_DIR/31337/launch-calls.txt"
[ -f "$B" ] && [ -f "$C" ] || fail "no launch batch written"
nl="$(wc -l < "$OUT_DIR/31337/queue-calls.txt" | tr -d ' ')"; np="$(wc -l < "$OUT_DIR/31337/plan-calls.txt" | tr -d ' ')"
cnt="$("$JQ" '.transactions | length' "$B")"
[ "$np" = "2" ] && [ "$cnt" = "$((nl + np))" ] && [ "$(wc -l < "$C" | tr -d ' ')" = "$cnt" ] || fail "batch has $cnt calls, listings $nl + plans $np"
cat "$OUT_DIR/31337/queue-calls.txt" "$OUT_DIR/31337/plan-calls.txt" | cmp -s - "$C" || fail "launch calls are not listings then plans"
grep -q ' openBook subrosa-receipts-v1$' "$C" && grep -q ' openBook subrosa-weekly-v1$' "$C" && grep -q ' queuePlan Solo$' "$C" && grep -q ' queuePlan Plus$' "$C" \
  || fail "missing a book or a plan: $(cat "$C")"
"$JQ" -e '.version and .chainId == "31337" and .meta.createdFromSafeAddress and ([.transactions[].value] | all(. == "0"))' "$B" > /dev/null || fail "not a Transaction Builder batch"
REG="$(lower "$(deployed_addr 31337 AgentRegistry)")"; RB="$(lower "$(deployed_addr 31337 ReceiptBoard)")"; RT="$(lower "$(deployed_addr 31337 SubscriptionRouter)")"
OK_SEL=" $("$CAST" sig 'queueAsset(address,(bool,bool,uint8,address))') $("$CAST" sig 'queueAdapter(address)') $("$CAST" sig 'openBook(bytes32,address,bytes32,uint64)') $("$CAST" sig 'queuePlan(uint8,(uint96,uint32,bool))') "
while read -r to data rest; do
  case "$(lower "$to")" in "$REG"|"$RB"|"$RT") ;; *) fail "call targets $to" ;; esac
  case "$OK_SEL" in *" $(printf '%s' "$data" | cut -c1-10) "*) ;; *) fail "call $rest is not a queue call" ;; esac
done < "$C"
ok "one batch: $nl listings calls (assets, adapter, both books) then $np queuePlan calls, value 0, queue calls only"

# the Safe executes the one batch
impersonate "$LOCAL_SAFE"
while read -r to data rest; do
  "$CAST" send --unlocked --from "$LOCAL_SAFE" --rpc-url "$RPC" "$to" "$data" >/dev/null || fail "batch call failed: $rest"
done < "$C"
/bin/bash "$D_DIR/launch-batch.sh" 31337 "$RPC" > "$WORK/l2" 2>&1 || fail "launch batch 2: $(cat "$WORK/l2")"
grep -q '^batch: nothing to queue$' "$WORK/l2" && [ ! -f "$B" ] && [ ! -f "$C" ] || fail "re-run while pending wrote a batch: $(tail -3 "$WORK/l2")"
grep -q '^skip plan Solo: pending' "$WORK/l2" && grep -q '^skip book: open' "$WORK/l2" || fail "re-run did not skip: $(cat "$WORK/l2")"
ok "executed once; re-run while pending: nothing to queue, no batch file"

warp 172800
send_as "$ANVIL_ACCOUNT0" "$(deployed_addr 31337 MockWHYPESource)" 'pushNow(int256)' 2500000000 || fail "fresh price"
/bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC" > "$WORK/a" 2>&1 || fail "apply listings: $(tail -2 "$WORK/a")"
for id in 1 2; do
  /bin/bash "$D_DIR/../timelock/apply.sh" 31337 "$RPC" plan "$id" > "$WORK/p$id" 2>&1 || fail "apply plan $id: $(tail -2 "$WORK/p$id")"
  grep -q "^applied: plan $id in tx .*read-back ok" "$WORK/p$id" || fail "plan $id: $(cat "$WORK/p$id")"
done
[ "$("$CAST" call "$(deployed_addr 31337 SubscriptionRouter)" 'plans(uint8)(uint96,uint32,bool)' 1 --rpc-url "$RPC" | head -1 | awk '{print $1}')" = "19000000" ] || fail "plan 1 price"
/bin/bash "$D_DIR/launch-batch.sh" 31337 "$RPC" > "$WORK/l3" 2>&1 || fail "launch batch 3"
grep -q '^batch: nothing to queue$' "$WORK/l3" && grep -q '^skip plan Plus: on chain, same price and period' "$WORK/l3" || fail "after apply: $(cat "$WORK/l3")"
ok "+2 days: apply-listings and apply plan 1 and 2 applied; re-run: nothing to queue"
pass
