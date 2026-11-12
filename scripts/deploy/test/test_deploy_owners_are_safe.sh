#!/bin/bash
# R1: deploy order registry -> factory -> ReceiptBoard -> router -> adapters -> gateways; registry and router are owned
# by the Safe with delay 172800; no contract is owned (or pending-owned) by the deployer key.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil 31337
out="$(/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC")" || fail "deploy failed"
order="$(printf '%s\n' "$out" | sed -n 's/^stage \([A-Za-z0-9]*\): deploy.*/\1/p' | grep -v '^Mock' | tr '\n' ' ')"
[ "$order" = "AgentRegistry AgentVaultFactory AgentVaultImplementation ReceiptBoard SubscriptionRouter UniswapV4Adapter UniswapV3Adapter ZeroExAdapter LighterGateway ArcusGateway " ] || fail "order was: $order"
ok "deploy order"
for n in AgentRegistry SubscriptionRouter; do
  a="$(deployed_addr 31337 $n)"
  [ "$(lower "$("$CAST" call "$a" 'owner()(address)' --rpc-url "$RPC")")" = "$(lower "$LOCAL_SAFE")" ] || fail "$n owner is not the Safe"
  [ "$(lower "$("$CAST" call "$a" 'pendingOwner()(address)' --rpc-url "$RPC")")" = "$ZERO" ] || fail "$n has a pending owner"
done
[ "$(cnum "$(deployed_addr 31337 AgentRegistry)" 'delay()(uint64)' --rpc-url "$RPC")" = "172800" ] || fail "delay"
ok "registry and router owned by the Safe, delay 172800"
for n in $("$JQ" -r '.addresses | keys[]' "$DEPLOY_DIR/31337.json"); do
  a="$(deployed_addr 31337 $n)"
  o="$("$CAST" call "$a" 'owner()(address)' --rpc-url "$RPC" 2>/dev/null || true)"
  [ "$(lower "$o")" != "$(lower "$ANVIL_ACCOUNT0")" ] || fail "$n is owned by the deployer"
done
ok "no contract owned by the deployer"
pass
