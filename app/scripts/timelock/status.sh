#!/bin/bash
# Read-only: every owner-controlled setting and every pending (queued) change, with ready times. Sends nothing.
#   /bin/bash app/scripts/timelock/status.sh <chainId> <rpcUrl>
# One "key value" line per item, then a PENDING list (eta in UTC and the owner's zone, "READY" once it has passed).
# Run it before building a Safe batch, after the Safe executes, and after every apply.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -eq 2 ] || die "usage: status.sh <chainId> <rpcUrl>"
CHAIN="$1"; RPC="$2"
need_tools
check_chain "$CHAIN" "$RPC"
NOW="$(chain_now)"
REG="$(need_live AgentRegistry)"; ROUTER="$(need_live SubscriptionRouter)"; BOARD="$(deployed_addr "$CHAIN" ReceiptBoard)"
PENDING=""
pend() { # pend <label> <eta>
  [ "$2" != "0" ] || return 0
  local s="waiting"; [ "$NOW" -lt "$2" ] || s="READY"
  PENDING="$PENDING
pending $1 $s $(both_times "$2")"
}

say "chain $CHAIN time $(both_times "$NOW")"
say "registry.owner $(rd "$REG" 'owner()(address)')"
say "registry.pendingOwner $(rd "$REG" 'pendingOwner()(address)')"
say "registry.delay $(rd "$REG" 'delay()(uint64)')"
pd="$(rd "$REG" 'pendingDelayEta()(uint64)')"
pend "registry.delay->$(rd "$REG" 'pendingDelay()(uint64)')" "$pd"
names="$("$JQ" -r '.addresses | keys[]' "$DEPLOY_DIR/$CHAIN.json")"
for n in $names; do
  a="$(deployed_addr "$CHAIN" "$n")"
  case "$n" in
    *Adapter) say "registry.isAdapter.$n $(reg_live adapter "$a")"; pend "adapter.$n" "$(reg_eta adapter "$a")" ;;
    *Gateway) say "registry.isVenue.$n $(reg_live venue "$a")"; pend "venue.$n" "$(reg_eta venue "$a")" ;;
  esac
done
L="$LISTINGS_DIR/$CHAIN.json"
if [ -f "$L" ]; then
  na="$("$JQ" '.assets | length' "$L")"; i=0
  while [ "$i" -lt "$na" ]; do
    sym="$(jget "$L" ".assets[$i].symbol")"; t="$(jget "$L" ".assets[$i].token")"
    case "$t" in @*) t="$(deployed_addr "$CHAIN" "${t#@}")" ;; esac
    if [ -n "$t" ]; then say "registry.listed.$sym $(reg_live asset "$t")"; pend "asset.$sym" "$(reg_eta asset "$t")"; fi
    i=$((i + 1))
  done
fi
say "router.owner $(rd "$ROUTER" 'owner()(address)')"
say "router.pendingOwner $(rd "$ROUTER" 'pendingOwner()(address)')"
say "router.payees ops=$(rd "$ROUTER" 'ops()(address)') treasury=$(rd "$ROUTER" 'treasury()(address)') perks=$(rd "$ROUTER" 'perks()(address)') burn=$(rd "$ROUTER" 'burn()(address)')"
pend "router.payees" "$(payees_eta)"
id=0
while [ "$id" -lt "${SUBROSA_PLAN_IDS:-8}" ]; do
  p="$("$CAST" call "$ROUTER" 'plans(uint8)(uint96,uint32,bool)' "$id" --rpc-url "$RPC" | awk '{print $1}' | tr '\n' ' ')"
  case "$p" in "0 0 false "*) ;; *) say "router.plan.$id price_usd6,period_s,active = $p" ;; esac
  pend "router.plan.$id" "$(plan_eta "$id")"
  id=$((id + 1))
done
if [ -n "$BOARD" ] && [ -f "$L" ]; then
  salt="$(jget "$L" .book.salt)"; SAFE="$(jget "$CONFIG_DIR/$CHAIN.json" .safe)"
  if [ -n "$salt" ] && [ -n "$SAFE" ]; then
    bid="$(book_id "$SAFE" "$salt")"
    say "board.book.$salt.reporter $("$CAST" call "$BOARD" 'books(bytes32)(address,address,bytes32,uint64,uint64)' "$bid" --rpc-url "$RPC" | sed -n 2p)"
    pend "board.rotation.$salt" "$(rotation_eta "$bid")"
  fi
fi
if [ -z "$PENDING" ]; then say "pending none"; else printf '%s\n' "$PENDING" | sed '1d'; fi
