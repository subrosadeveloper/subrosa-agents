#!/bin/bash
# Builds the Safe Transaction Builder JSON for ONE owner action (queue, cancel or an instant removal). Sends nothing.
#   /bin/bash app/scripts/timelock/safe-batch.sh <chainId> <rpcUrl> <action> [args...]
# It reads the chain first, prints "nothing to do" (and writes no file) when the chain is already in the wanted state,
# simulates the call from the Safe with `cast call --from <Safe>` and refuses to write a batch that would revert.
# Output: app/scripts/timelock/out/<chainId>/<UTC stamp>-<action>.json (+ .txt, one "to data # what" line). The Safe
# signers import the JSON in the Safe app (Transaction Builder), check the "what" line, sign and execute.
# Actions (NAME = a name in app/deployments/<chainId>.json, or an address):
#   AgentRegistry  remove-adapter NAME | delist-asset NAME                            instant (a pause)
#                  remove-venue NAME                                                  instant (B:87)
#                  queue-adapter NAME | queue-venue NAME                              apply after registry delay() (B:86)
#                  cancel-adapter NAME | cancel-asset NAME | cancel-venue NAME        drops a PENDING item only
#                  queue-delay SECONDS | cancel-delay                                  (queue-asset: queue-listings.sh)
#   SubscriptionRouter  queue-plan ID PRICE_USD6 PERIOD_SECS | cancel-plan ID | deactivate-plan ID
#                       queue-payees OPS TREASURY PERKS BURN | cancel-payees
#   ReceiptBoard   queue-rotation BOOK_SALT REPORTER ATTESTATION_64HEX                 apply after the book's delay
#   Owned2Step     transfer-ownership AgentRegistry|SubscriptionRouter NEW_OWNER       (accept-ownership: same, by NEW)
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -ge 3 ] || die "usage: safe-batch.sh <chainId> <rpcUrl> <action> [args...]"
CHAIN="$1"; RPC="$2"; ACTION="$3"; shift 3
need_tools
check_chain "$CHAIN" "$RPC"
NOW="$(chain_now)"

REG=""; ROUTER=""; BOARD=""
TO=""; SIG=""; ARGS=""; WHAT=""; FROM=""; READY=""
nargs() { [ "$1" = "$2" ] || die "$ACTION takes $2 argument(s), got $1"; }
done_already() { say "nothing to do: $*"; exit 0; }
reg_setup() { REG="$(need_live AgentRegistry)"; FROM="$(rd "$REG" 'owner()(address)')"; }
router_setup() { ROUTER="$(need_live SubscriptionRouter)"; FROM="$(rd "$ROUTER" 'owner()(address)')"; }

case "$ACTION" in
  remove-adapter|delist-asset|queue-adapter|cancel-adapter|cancel-asset|remove-venue|queue-venue|cancel-venue)
    nargs $# 1; reg_setup
    A="$(addr_arg "$1")"
    case "$ACTION" in *adapter) K=adapter ;; *venue) K=venue ;; *) K=asset ;; esac
    LIVE="$(reg_live "$K" "$A")"; ETA="$(reg_eta "$K" "$A")"
    TO="$REG"; ARGS="$A"
    case "$ACTION" in
      remove-*|delist-*)
        [ "$LIVE" = "true" ] || [ "$ETA" != "0" ] || done_already "$K $1 is not listed and nothing is pending"
        case "$K" in asset) SIG='delistAsset(address)' ;; venue) SIG='removeVenue(address)' ;; *) SIG='removeAdapter(address)' ;; esac
        WHAT="PAUSE (instant): $K $1 off the registry" ;;
      queue-*)
        [ "$K" != "asset" ] || die "assets are queued from the listings file: app/scripts/deploy/queue-listings.sh"
        [ "$LIVE" != "true" ] || done_already "$K $1 is already live"
        [ "$ETA" = "0" ] || done_already "$K $1 is already queued, ready $(both_times "$ETA")"
        if [ "$K" = "venue" ]; then SIG='queueVenue(address)'
        else
          case "$CHAIN" in 99901|99801) die "no adapter is queued on Elysium in W1 (D45: no oracle to bound a swap)" ;; esac
          SIG='queueAdapter(address)'
        fi
        READY=$((NOW + $(rd "$REG" 'delay()(uint64)')))
        WHAT="QUEUE: $K $1 (applies after the registry delay)" ;;
      cancel-*)
        [ "$ETA" != "0" ] || done_already "$K $1 has nothing pending"
        [ "$LIVE" != "true" ] || die "$K $1 is LIVE: the only cancel call also removes it (that is a pause: use remove-$K / delist-asset)"
        case "$K" in asset) SIG='delistAsset(address)' ;; venue) SIG='removeVenue(address)' ;; *) SIG='removeAdapter(address)' ;; esac
        WHAT="CANCEL: pending $K $1 (it is not live)" ;;
    esac ;;
  queue-delay)
    nargs $# 1; reg_setup
    case "$1" in ''|*[!0-9]*) die "delay must be whole seconds" ;; esac
    [ "$1" -ge 86400 ] && [ "$1" -le 2592000 ] || die "delay must be 86400..2592000 s (MIN_DELAY..MAX_DELAY)"
    [ "$(rd "$REG" 'delay()(uint64)')" != "$1" ] || done_already "delay is already $1 s"
    [ "$(rd "$REG" 'pendingDelay()(uint64)')" != "$1" ] || done_already "delay $1 s already queued, ready $(both_times "$(rd "$REG" 'pendingDelayEta()(uint64)')")"
    TO="$REG"; SIG='queueDelay(uint64)'; ARGS="$1"; READY=$((NOW + $(rd "$REG" 'delay()(uint64)')))
    WHAT="QUEUE: registry delay -> $1 s (waits the CURRENT delay)" ;;
  cancel-delay)
    nargs $# 0; reg_setup
    [ "$(rd "$REG" 'pendingDelayEta()(uint64)')" != "0" ] || done_already "no delay change pending"
    TO="$REG"; SIG='cancelQueuedDelay()'; WHAT="CANCEL: pending registry delay change" ;;
  queue-plan)
    nargs $# 3; router_setup
    TO="$ROUTER"; SIG='queuePlan(uint8,(uint96,uint32,bool))'; ARGS="$1 ($2,$3,true)"
    [ "$(plan_eta "$1")" = "0" ] || done_already "plan $1 already has a queued change, ready $(both_times "$(plan_eta "$1")")"
    READY=$((NOW + 172800)); WHAT="QUEUE: plan $1 = $2 USDC-units per $3 s (applies after DELAY, 2 days)" ;;
  cancel-plan)
    nargs $# 1; router_setup
    [ "$(plan_eta "$1")" != "0" ] || done_already "plan $1 has nothing queued"
    TO="$ROUTER"; SIG='cancelQueuedPlan(uint8)'; ARGS="$1"; WHAT="CANCEL: queued change to plan $1" ;;
  deactivate-plan)
    nargs $# 1; router_setup
    [ "$(plan_active "$1")" = "true" ] || [ "$(plan_eta "$1")" != "0" ] || done_already "plan $1 is off sale and nothing is queued"
    TO="$ROUTER"; SIG='deactivatePlan(uint8)'; ARGS="$1"; WHAT="PAUSE (instant): plan $1 off sale (paid time untouched)" ;;
  queue-payees)
    nargs $# 4; router_setup
    for p in "$@"; do [ "${#p}" = "42" ] && [ "$(lower "$p")" != "$ZERO" ] || die "payee $p is not a non-zero address"; done
    [ "$(payees_eta)" = "0" ] || done_already "payees already queued, ready $(both_times "$(payees_eta)")"
    TO="$ROUTER"; SIG='queuePayees(address,address,address,address)'; ARGS="$1 $2 $3 $4"; READY=$((NOW + 172800))
    WHAT="QUEUE: payees ops=$1 treasury=$2 perks=$3 burn=$4 (applies after DELAY, 2 days)" ;;
  cancel-payees)
    nargs $# 0; router_setup
    [ "$(payees_eta)" != "0" ] || done_already "no payee change queued"
    TO="$ROUTER"; SIG='cancelQueuedPayees()'; WHAT="CANCEL: queued payee change" ;;
  queue-rotation)
    nargs $# 3
    BOARD="$(need_live ReceiptBoard)"
    case "$3" in 0x*) die "attestation: 64 hex WITHOUT 0x (the script adds it)" ;; esac
    printf '%s' "$3" | grep -qE '^[0-9a-fA-F]{64}$' || die "attestation must be 64 hex"
    CFG="$CONFIG_DIR/$CHAIN.json"
    FROM="$(jget "$CFG" .safe)"; [ -n "$FROM" ] || die "config/$CHAIN.json has no safe"
    BID="$(book_id "$FROM" "$1")"
    BOOK="$("$CAST" call "$BOARD" 'books(bytes32)(address,address,bytes32,uint64,uint64)' "$BID" --rpc-url "$RPC")"
    [ "$(lower "$(printf '%s\n' "$BOOK" | sed -n 1p)")" = "$(lower "$FROM")" ] || die "no book '$1' opened by the Safe $FROM"
    [ "$(rotation_eta "$BID")" = "0" ] || done_already "a rotation is already queued for book '$1', ready $(both_times "$(rotation_eta "$BID")")"
    TO="$BOARD"; SIG='queueRotation(bytes32,address,bytes32)'; ARGS="$BID $2 0x$3"
    READY=$((NOW + $(printf '%s\n' "$BOOK" | sed -n 5p | awk '{print $1}')))
    WHAT="QUEUE: book '$1' reporter -> $2 (applies after the book's rotationDelay)" ;;
  transfer-ownership|accept-ownership)
    case "$ACTION" in transfer-*) nargs $# 2 ;; *) nargs $# 1 ;; esac
    case "$1" in AgentRegistry|SubscriptionRouter) ;; *) die "ownership: AgentRegistry or SubscriptionRouter" ;; esac
    TO="$(need_live "$1")"
    if [ "$ACTION" = "transfer-ownership" ]; then
      [ "${#2}" = "42" ] || die "$2 is not an address"
      [ "$(lower "$(rd "$TO" 'pendingOwner()(address)')")" != "$(lower "$2")" ] || done_already "$2 is already the pending owner"
      [ "$(lower "$(rd "$TO" 'owner()(address)')")" != "$(lower "$2")" ] || done_already "$2 already owns $1"
      FROM="$(rd "$TO" 'owner()(address)')"; SIG='transferOwnership(address)'; ARGS="$2"
      WHAT="OWNERSHIP step 1: $1 pendingOwner -> $2 (nothing changes until $2 accepts)"
    else
      FROM="$(rd "$TO" 'pendingOwner()(address)')"
      [ "$(lower "$FROM")" != "$ZERO" ] || done_already "$1 has no pending owner"
      SIG='acceptOwnership()'; WHAT="OWNERSHIP step 2: $FROM accepts $1 (sign from THIS Safe)"
    fi ;;
  *) die "unknown action $ACTION (see the header of this script)" ;;
esac

# shellcheck disable=SC2086
DATA="$("$CAST" calldata "$SIG" $ARGS)"
SIM="$("$CAST" call --from "$FROM" "$TO" "$DATA" --rpc-url "$RPC" 2>&1)" || die "the Safe's call would revert: $(printf '%s' "$SIM" | tail -1)"
D="$TL_OUT/$CHAIN"
mkdir -p "$D"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BATCH="$D/$STAMP-$ACTION.json"
printf '%s %s # %s\n' "$TO" "$DATA" "$WHAT" > "$D/$STAMP-$ACTION.txt"
"$JQ" -n --arg chain "$CHAIN" --arg safe "$FROM" --arg now "$NOW" --arg to "$TO" --arg data "$DATA" --arg what "$WHAT" '
  { version: "1.0", chainId: $chain, createdAt: (($now | tonumber) * 1000),
    meta: { name: ("Subrosa: " + $what), description: $what, createdFromSafeAddress: $safe },
    transactions: [ { to: $to, value: "0", data: $data, contractMethod: null, contractInputsValues: null } ] }' > "$BATCH"
say "signer: Safe $FROM"
say "call:   $WHAT"
say "simulated from the Safe: ok"
[ -z "$READY" ] || say "ready:  no earlier than $(both_times "$READY") if executed now (the eta is set at execution)"
say "batch:  $BATCH"
