#!/bin/bash
# R6: the batch holds only queueAsset/queueAdapter/queueVenue (registry) and openBook (ReceiptBoard); never delist*,
# remove*, transferOwnership, or any call to AgentVault/AgentVaultFactory.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
grep -nE 'delist|remove[A-Z]|transferOwnership|acceptOwnership|AgentVaultFactory|setPayees|setPlan|queueDelay' "$D_DIR/queue-listings.sh" && fail "queue-listings.sh mentions a forbidden call"
start_anvil 31337
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > /dev/null || fail deploy
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > /dev/null || fail queue
B="$OUT_DIR/31337/queue-batch.json"
REG="$(lower "$(deployed_addr 31337 AgentRegistry)")"; RB="$(lower "$(deployed_addr 31337 ReceiptBoard)")"
ALLOWED_REG="$("$CAST" sig 'queueAsset(address,(bool,bool,bool,bool,uint8,uint32,uint32,address))') $("$CAST" sig 'queueAdapter(address)') $("$CAST" sig 'queueVenue(address)') $("$CAST" sig 'queueStockSession(uint32,uint32)')"
ALLOWED_RB="$("$CAST" sig 'openBook(bytes32,address,bytes32,uint64)')"
cnt="$("$JQ" '.transactions | length' "$B")"; [ "$cnt" -gt 0 ] || fail "empty batch"
i=0
while [ "$i" -lt "$cnt" ]; do
  to="$(lower "$("$JQ" -r ".transactions[$i].to" "$B")")"
  sel="$("$JQ" -r ".transactions[$i].data" "$B" | cut -c1-10)"
  [ "$("$JQ" -r ".transactions[$i].value" "$B")" = "0" ] || fail "call $i sends value"
  if [ "$to" = "$REG" ]; then case " $ALLOWED_REG " in *" $sel "*) ;; *) fail "registry call $sel not a queue call" ;; esac
  elif [ "$to" = "$RB" ]; then [ "$sel" = "$ALLOWED_RB" ] || fail "ReceiptBoard call $sel not openBook"
  else fail "call $i targets $to (only the registry and ReceiptBoard are allowed)"; fi
  i=$((i + 1))
done
ok "$cnt calls: only queue* on the registry and openBook on ReceiptBoard, value 0"
"$JQ" -e '.version and .chainId == "31337" and .meta.createdFromSafeAddress' "$B" > /dev/null || fail "not a Transaction Builder batch"
[ "$(wc -l < "$OUT_DIR/31337/queue-calls.txt" | tr -d ' ')" = "$cnt" ] || fail "calls list and batch differ"
ok "Transaction Builder JSON + per-call list agree"
pass
