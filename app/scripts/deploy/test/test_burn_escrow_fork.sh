#!/bin/bash
# D74: the router's burn payee is the burn escrow Safe, not a dead address. On an anvil fork of Elysium 99901 (needs
# network: ELYSIUM_RPC_URL or the public Elysium RPC) deploy.sh, with the committed 99901 config (only the owner Safe
# and the ops/treasury/perks payees filled in), creates the escrow Safe before the router through ProxyFactory 1.4.1
# (SafeL2 1.4.1, the config's three signers, threshold 2, saltNonce burnEscrowSaltNonce), and the router's burn()
# is that Safe. A second run sends nothing. A dead burn payee, a missing saltNonce and an escrow address the
# signers and saltNonce do not give are refused. Nothing is sent to a real chain.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
start_anvil fork
[ "$("$CAST" chain-id --rpc-url "$RPC")" = "99901" ] || fail "the fork is not chain 99901"
use_test_config
C="$CONFIG_DIR/99901.json"
ESC="$(jget "$C" .burnEscrow)"
[ -n "$ESC" ] || fail "config/99901.json has no burnEscrow (burn payee is $(jget "$C" .payees.burn))"
[ "$(lower "$(jget "$C" .payees.burn)")" = "$(lower "$ESC")" ] || fail "payees.burn is not burnEscrow"
[ "$(jget "$C" .burnEscrowSaltNonce)" = "1" ] || fail "burnEscrowSaltNonce is not 1"
[ "$("$CAST" codesize "$ESC" --rpc-url "$RPC")" = "0" ] || fail "the escrow already has code on the fork"
SAFE="$(new_actor)"; DEP="$(new_actor)"
fill_owner_fields 99901 "$SAFE"
cp "$C" "$WORK/good.json"
arm() { echo 99901 | SUBROSA_ARM=99901 SUBROSA_SENDER="$DEP" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC"; }

# a refused config stops before anything is sent
refused() { # refused <label> <jq program> <expected text>
  "$JQ" "$2" "$WORK/good.json" > "$C"
  local n0; n0="$(nonce "$DEP")"
  if arm > "$WORK/r" 2>&1; then fail "$1: deploy.sh accepted it"; fi
  grep -q "$3" "$WORK/r" || fail "$1: wrong reason: $(tail -3 "$WORK/r")"
  [ "$(nonce "$DEP")" = "$n0" ] && [ "$("$CAST" codesize "$ESC" --rpc-url "$RPC")" = "0" ] || fail "$1: something was sent"
  ok "$1 refused: $(grep -m1 -E 'STOP|burn escrow' "$WORK/r")"
}
refused "dead burn payee" '.payees.burn="0x000000000000000000000000000000000000dEaD"' "must be the burn escrow Safe"
refused "no burnEscrowSaltNonce" 'del(.burnEscrowSaltNonce)' "burnEscrowSaltNonce is missing"
OWNER_SAFE=0x3D0c7777B8a7714Ce172955255DaFf2b3f7F445D # the owner Safe's address (saltNonce 0), not the escrow's
refused "escrow address from another saltNonce" ".payees.burn=\"$OWNER_SAFE\" | .burnEscrow=\"$OWNER_SAFE\"" \
  "burnEscrow is not the Safe these owners, threshold and saltNonce give"
refused "another signer set" '.safeOwners[2]="0x00000000000000000000000000000000000a0009"' \
  "burnEscrow is not the Safe these owners, threshold and saltNonce give"

cp "$WORK/good.json" "$C"
arm > "$WORK/d1" 2>&1 || fail "deploy 1: $(tail -3 "$WORK/d1")"
grep -q "stage BurnEscrowSafe: escrow-create $ESC" "$WORK/d1" || fail "deploy 1 did not create the escrow: $(grep BurnEscrow "$WORK/d1")"
grep -q "check: burn escrow safe: $ESC is a Safe, 2 of 3 signers" "$WORK/d1" || fail "deploy 1 did not check the escrow Safe"
grep -q '^final check: all [0-9]* items match' "$WORK/d1" || fail "deploy 1: no final check line"
ROUTER="$(deployed_addr 99901 SubscriptionRouter)"
[ "$(lower "$("$CAST" call "$ROUTER" 'burn()(address)' --rpc-url "$RPC")")" = "$(lower "$ESC")" ] || fail "router burn payee is not the escrow"
[ "$(cnum "$ESC" 'getThreshold()(uint256)' --rpc-url "$RPC")" = "2" ] || fail "escrow threshold is not 2"
got="$("$CAST" call "$ESC" 'getOwners()(address[])' --rpc-url "$RPC" | tr -d '[] ' | tr ',' '\n' | tr 'A-F' 'a-f' | sort)"
want="$("$JQ" -r '.safeOwners[]' "$C" | tr 'A-F' 'a-f' | sort)"
[ "$got" = "$want" ] || fail "escrow signers differ from safeOwners"
ok "deploy.sh created the burn escrow Safe $ESC (2 of 3, the config's signers) before the router; router burn() is it"

n1="$(nonce "$DEP")"
arm > "$WORK/d2" 2>&1 || fail "deploy 2: $(tail -3 "$WORK/d2")"
grep -q "stage BurnEscrowSafe: escrow-live $ESC" "$WORK/d2" || fail "deploy 2 did not see the live escrow"
[ "$(nonce "$DEP")" = "$n1" ] || fail "deploy 2 sent a transaction"
ok "deploy.sh again: escrow live, 0 transactions"
pass
