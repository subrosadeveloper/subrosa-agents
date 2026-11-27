#!/bin/bash
# R12: after the rehearsal the Safe delists every asset (instant), then the vault owner withdraws the full balance:
# exits never depend on the registry. Elysium mainnet fork (ELYSIUM_RPC_URL or the public RPC); anvil only.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
. "$T_DIR/fork_flow.sh"
fork_rehearse
send_as "$SAFE" "$REG" 'delistAsset(address)' "$USDC" || fail "delist USDC"
"$CAST" call "$REG" 'asset(address)((bool,bool,uint8,address))' "$USDC" --rpc-url "$RPC" | grep -q '^(false' || fail "USDC still listed"
ok "Safe delisted USDC (the only W1 asset)"
impersonate "$OWNER"
send_as "$OWNER" "$VAULT" 'withdraw(address,address,uint256)' "$USDC" "$OWNER" 25000000 || fail "owner withdraw reverted"
[ "$(cnum "$USDC" 'balanceOf(address)(uint256)' "$VAULT" --rpc-url "$RPC")" = "0" ] || fail "vault still holds USDC"
[ "$(cnum "$USDC" 'balanceOf(address)(uint256)' "$OWNER" --rpc-url "$RPC")" = "25000000" ] || fail "owner did not receive USDC"
ok "owner withdrew all 25 USDC after delist-all"
pass
