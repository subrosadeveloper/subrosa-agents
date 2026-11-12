#!/bin/bash
# R12: after the rehearsal the Safe delists every asset and removes every adapter and venue (instant), then the vault
# owner withdraws the full balance: exits never depend on the registry.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
. "$T_DIR/fork_flow.sh"
fork_rehearse
for t in "$USDG" "$TSLA" "$SPY"; do send_as "$SAFE" "$REG" 'delistAsset(address)' "$t" || fail "delist $t"; done
for n in UniswapV4Adapter UniswapV3Adapter; do send_as "$SAFE" "$REG" 'removeAdapter(address)' "$(deployed_addr 4663 $n)" || fail "remove $n"; done
send_as "$SAFE" "$REG" 'removeVenue(address)' "$(deployed_addr 4663 LighterGateway)" || fail "remove venue"
[ "$("$CAST" call "$REG" 'isAdapter(address)(bool)' "$V4" --rpc-url "$RPC")" = "false" ] || fail "V4 still listed"
"$CAST" call "$REG" 'asset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address))' "$TSLA" --rpc-url "$RPC" | grep -q '^(false' || fail "TSLA still listed"
ok "Safe delisted 3 assets, removed 2 adapters and 1 venue"
if send_as "$AGENT" "$VAULT" 'swap(address,address,address,uint256,bytes)' "$V4" "$TSLA" "$USDG" "$GOT" "$DATA" 2>/dev/null; then fail "agent could still swap"; fi
impersonate "$OWNER"
send_as "$OWNER" "$VAULT" 'withdraw(address,address,uint256)' "$TSLA" "$OWNER" "$GOT" || fail "owner withdraw reverted"
[ "$(cnum "$TSLA" 'balanceOf(address)(uint256)' "$VAULT" --rpc-url "$RPC")" = "0" ] || fail "vault still holds TSLA"
[ "$(cnum "$TSLA" 'balanceOf(address)(uint256)' "$OWNER" --rpc-url "$RPC")" = "$GOT" ] || fail "owner did not receive TSLA"
ok "agent swap now refused; owner withdrew all $GOT TSLA wei after delist-all"
pass
