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
  [ "$(grep -cE '^wait .*: eta 20[0-9-]+ [0-9:]+ UTC$' "$WORK/a")" = "3" ] || fail "expected 3 waits: $(cat "$WORK/a")"
  [ "$(nonce "$ANVIL_ACCOUNT0")" = "$n0" ] || fail "sent a tx before eta"
  [ "$("$CAST" call "$REG" 'isAdapter(address)(bool)' "$V4" --rpc-url "$RPC")" = "false" ] || fail "applied early"
done
ok "at +0 and +1 day: 3 items wait with UTC eta, nothing sent"
warp 86400
/bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC" > "$WORK/a" || fail apply
grep -q 'done: 3 applied, 0 waiting' "$WORK/a" || fail "$(cat "$WORK/a")"
[ "$("$CAST" call "$REG" 'isAdapter(address)(bool)' "$V4" --rpc-url "$RPC")" = "true" ] || fail "adapter not applied"
"$CAST" call "$REG" 'asset(address)((bool,bool,uint8,address))' "$(deployed_addr 31337 MockWHYPE)" --rpc-url "$RPC" | tr -d ' ' | tr 'A-F' 'a-f' | grep -q "^(true,false,18,$(lower "$(deployed_addr 31337 MockWHYPESource)"))" || fail "WHYPE config: $("$CAST" call "$REG" 'asset(address)((bool,bool,uint8,address))' "$(deployed_addr 31337 MockWHYPE)" --rpc-url "$RPC")"
"$CAST" call "$REG" 'asset(address)((bool,bool,uint8,address))' "$(deployed_addr 31337 MockUSDC)" --rpc-url "$RPC" | tr -d ' ' | grep -q "^(true,true,6,$ZERO)" || fail "USDC config"
ok "at +2 days: 3 applied (USDC fixed at 6 decimals, WHYPE priced by its source, the adapter)"
n0="$(nonce "$ANVIL_ACCOUNT0")"
/bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC" > "$WORK/a" || fail "apply re-run"
grep -q 'done: nothing due (0 waiting)' "$WORK/a" && [ "$(nonce "$ANVIL_ACCOUNT0")" = "$n0" ] || fail "re-run not a no-op"
ok "re-run: nothing due, 0 transactions"
pass
