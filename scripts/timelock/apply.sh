#!/bin/bash
# Applies ONE queued change once its eta has passed. Every apply function is permissionless: any funded key may send it.
#   /bin/bash scripts/timelock/apply.sh <chainId> <rpcUrl> <what> [arg]
#   what: adapter NAME | venue NAME | asset NAME | delay | plan ID | payees | rotation BOOK_SALT
# Reads the eta on chain first: nothing pending -> "nothing pending"; too early -> prints the ready time in UTC and the
# owner's zone and sends nothing. Simulates before it sends. Safe to re-run.
# Off 31337 nothing is broadcast unless SUBROSA_ARM=<chainId> (and, on 4663, the chain id typed again); the key is the
# Foundry keystore SUBROSA_ACCOUNT (default subrosa-deployer), password asked by cast in a hidden prompt.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -ge 3 ] || die "usage: apply.sh <chainId> <rpcUrl> <what> [arg]"
CHAIN="$1"; RPC="$2"; WHAT="$3"; ARG="${4:-}"
need_tools
check_chain "$CHAIN" "$RPC"
NOW="$(chain_now)"
REG=""; ROUTER=""; BOARD=""

case "$WHAT" in
  adapter|venue|asset)
    [ -n "$ARG" ] || die "apply $WHAT needs a NAME"
    REG="$(need_live AgentRegistry)"; A="$(addr_arg "$ARG")"
    ETA="$(reg_eta "$WHAT" "$A")"; TO="$REG"; ARGS="$A"
    if [ "$WHAT" = "asset" ]; then SIG='applyAsset(address)'; elif [ "$WHAT" = "adapter" ]; then SIG='applyAdapter(address)'; else SIG='applyVenue(address)'; fi
    check() { [ "$(reg_live "$WHAT" "$A")" = "true" ]; } ;;
  delay)
    REG="$(need_live AgentRegistry)"; ETA="$(rd "$REG" 'pendingDelayEta()(uint64)')"
    WANT="$(rd "$REG" 'pendingDelay()(uint64)')"
    TO="$REG"; SIG='applyDelay()'; ARGS=""
    check() { [ "$(rd "$REG" 'delay()(uint64)')" = "$WANT" ]; } ;;
  plan)
    [ -n "$ARG" ] || die "apply plan needs an ID"
    ROUTER="$(need_live SubscriptionRouter)"; ETA="$(plan_eta "$ARG")"
    TO="$ROUTER"; SIG='applyPlan(uint8)'; ARGS="$ARG"
    check() { [ "$(plan_active "$ARG")" = "true" ]; } ;;
  payees)
    ROUTER="$(need_live SubscriptionRouter)"; ETA="$(payees_eta)"
    WANT="$("$CAST" call "$ROUTER" 'pendingPayees()(address,address,address,address,uint64)' --rpc-url "$RPC" | sed -n 1p)"
    TO="$ROUTER"; SIG='applyPayees()'; ARGS=""
    check() { [ "$(lower "$(rd "$ROUTER" 'ops()(address)')")" = "$(lower "$WANT")" ]; } ;;
  rotation)
    [ -n "$ARG" ] || die "apply rotation needs the BOOK_SALT"
    BOARD="$(need_live ReceiptBoard)"
    SAFE="$(jget "$CONFIG_DIR/$CHAIN.json" .safe)"; BID="$(book_id "$SAFE" "$ARG")"; ETA="$(rotation_eta "$BID")"
    WANT="$("$CAST" call "$BOARD" 'pendingRotation(bytes32)(address,bytes32,uint64)' "$BID" --rpc-url "$RPC" | sed -n 1p)"
    TO="$BOARD"; SIG='applyRotation(bytes32)'; ARGS="$BID"
    check() { [ "$(lower "$("$CAST" call "$BOARD" 'books(bytes32)(address,address,bytes32,uint64,uint64)' "$BID" --rpc-url "$RPC" | sed -n 2p)")" = "$(lower "$WANT")" ]; } ;;
  *) die "unknown item $WHAT (adapter | venue | asset | delay | plan | payees | rotation)" ;;
esac

LABEL="$WHAT${ARG:+ $ARG}"
say "chain $CHAIN time $(both_times "$NOW")"
if [ "$ETA" = "0" ]; then say "nothing pending: $LABEL"; exit 0; fi
if [ "$NOW" -lt "$ETA" ]; then say "wait: $LABEL is ready $(both_times "$ETA"), $((ETA - NOW)) s from now; nothing sent"; exit 0; fi

# shellcheck disable=SC2086
DATA="$("$CAST" calldata "$SIG" $ARGS)"
SIM="$("$CAST" call "$TO" "$DATA" --rpc-url "$RPC" 2>&1)" || die "apply would revert: $(printf '%s' "$SIM" | tail -1)"
MODE="$(arm_or_dry "$CHAIN")"
if [ "$MODE" = "dry" ]; then
  say "DRY RUN: $LABEL is due and simulates ok; nothing broadcast. Set SUBROSA_ARM=$CHAIN to send."
  exit 0
fi
if [ -n "${SUBROSA_SENDER:-}" ]; then
  is_local_rpc "$RPC" || die "SUBROSA_SENDER is only allowed against a local anvil"
  set -- --unlocked --from "$SUBROSA_SENDER"
elif [ "$CHAIN" = "31337" ]; then
  set -- --unlocked --from "$ANVIL_ACCOUNT0"
else
  set -- --account "${SUBROSA_ACCOUNT:-subrosa-deployer}"
fi
OUT="$("$CAST" send "$@" --rpc-url "$RPC" --json "$TO" "$DATA" 2>&1)" || die "send failed: $(printf '%s' "$OUT" | tail -1)"
ST="$(printf '%s' "$OUT" | "$JQ" -r .status)"; TXH="$(printf '%s' "$OUT" | "$JQ" -r .transactionHash)"
[ "$ST" = "0x1" ] || die "tx $TXH mined with status $ST"
check || die "applied in tx $TXH but the read-back does not show it"
say "applied: $LABEL in tx $TXH; read-back ok"
