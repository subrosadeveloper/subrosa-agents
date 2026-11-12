#!/bin/bash
# R8: apply-listings applies only when block.timestamp >= eta read from chain; early items print the eta in UTC.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > /dev/null || fail deploy
/bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > /dev/null || fail queue
exec_batch 31337 "$LOCAL_SAFE"
REG="$(deployed_addr 31337 AgentRegistry)"; V4="$(deployed_addr 31337 UniswapV4Adapter)"
for step in 0 86400; do
  [ "$step" = "0" ] || warp "$step"
  n0="$(nonce "$ANVIL_ACCOUNT0")"
  /bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC" > "$WORK/a" || fail apply
  [ "$(grep -cE '^wait .*: eta 20[0-9-]+ [0-9:]+ UTC$' "$WORK/a")" = "4" ] || fail "expected 4 waits: $(cat "$WORK/a")"
  [ "$(nonce "$ANVIL_ACCOUNT0")" = "$n0" ] || fail "sent a tx before eta"
  [ "$("$CAST" call "$REG" 'isAdapter(address)(bool)' "$V4" --rpc-url "$RPC")" = "false" ] || fail "applied early"
done
ok "at +0 and +1 day: 4 items wait with UTC eta, nothing sent"
warp 86400
/bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC" > "$WORK/a" || fail apply
grep -q 'done: 4 applied, 0 waiting' "$WORK/a" || fail "$(cat "$WORK/a")"
[ "$("$CAST" call "$REG" 'isAdapter(address)(bool)' "$V4" --rpc-url "$RPC")" = "true" ] || fail "adapter not applied"
[ "$("$CAST" call "$REG" 'isVenue(address)(bool)' "$(deployed_addr 31337 LighterGateway)" --rpc-url "$RPC")" = "true" ] || fail "venue"
"$CAST" call "$REG" 'asset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address))' "$(deployed_addr 31337 MockTSLA)" --rpc-url "$RPC" | sed 's/ \[[^]]*\]//g' | grep -q '^(true, false, true, true, 18, 93600, 86400' || fail "TSLA config: $("$CAST" call "$REG" 'asset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address))' "$(deployed_addr 31337 MockTSLA)" --rpc-url "$RPC")"
ok "at +2 days: 4 applied (TSLA maxStale 93600, actionGuard 86400)"
n0="$(nonce "$ANVIL_ACCOUNT0")"
/bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC" > "$WORK/a" || fail "apply re-run"
grep -q 'done: nothing due (0 waiting)' "$WORK/a" && [ "$(nonce "$ANVIL_ACCOUNT0")" = "$n0" ] || fail "re-run not a no-op"
ok "re-run: nothing due, 0 transactions"
pass
