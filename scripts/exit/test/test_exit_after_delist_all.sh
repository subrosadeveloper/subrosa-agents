#!/bin/bash
# R6: the exit works with every asset, adapter and venue delisted, the relayer down and any region list closed. None
# of these is an input of the exit scripts: on a Robinhood Chain fork (RHC_RPC_URL), with our contracts deployed and
# nothing listed in the registry, a relayer that answers 503 makes the script stop with the self-submit advice, and
# --self-submit then takes the full balance out.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_fork
REG="$(deployed_addr 4663 AgentRegistry)"
for n in UniswapV4Adapter UniswapV3Adapter ZeroExAdapter; do
  a="$(deployed_addr 4663 $n)"; [ -z "$a" ] || [ "$("$CAST" call "$REG" 'isAdapter(address)(bool)' "$a" --rpc-url "$RPC")" = false ] || fail "$n listed"
done
"$CAST" call "$REG" 'asset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address))' "$USDG" --rpc-url "$RPC" | grep -q '^(false' || fail "USDG listed"
ok "registry on the fork lists no asset and no adapter"
M0="$(master_addr 0)"; V0="$(open_vault "$M0" d0)"; fund_fork_usdg "$V0" 12000000
DEST="$(new_actor)"; USER="$(new_actor)"
start_mock '{"relayDown":true}'
if run_exit "$WORK/r0" "$(last6 "$DEST")" --to "$DEST" --execute --relayer "$MOCK"; then fail "relayer down but the run claimed success"; fi
grep -q 'the relayer did not accept it. Re-run with --self-submit' "$WORK/r0" || fail "$(cat "$WORK/r0")"
[ "$(bal "$USDG" "$V0")" = 12000000 ] || fail "funds moved while the relayer was down"
ok "relayer down: the script stops and points to --self-submit; nothing moved"
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" --execute --self-submit || fail "self-submit: $(cat "$WORK/r1")"
[ "$(bal "$USDG" "$DEST")" = 12000000 ] && [ "$(bal "$USDG" "$V0")" = 0 ] || fail "exit incomplete: $(cat "$WORK/r1")"
! grep -niE 'region|geofence|isAsset|isAdapter|isVenue' "$X_DIR"/*.sh "$X_DIR/signer.ts" || fail "the exit scripts read a listing or region input"
ok "self-submit with nothing listed: all 12 USDG reached --to; the scripts read no listing or region state"
pass
