#!/bin/bash
# Applies queued listings whose eta has passed (applyAsset / applyAdapter / applyVenue are permissionless).
#   /bin/bash scripts/deploy/apply-listings.sh <chainId> <rpcUrl>
# Reads each eta on chain; an item still waiting prints its eta in UTC and is left alone. Safe to re-run.
# Off 31337 nothing is broadcast unless SUBROSA_ARM=<chainId> (and, on 4663, the chain id typed again).
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -eq 2 ] || die "usage: apply-listings.sh <chainId> <rpcUrl>"
CHAIN="$1"; RPC="$2"
need_tools
check_chain "$CHAIN" "$RPC"
L="$LISTINGS_DIR/$CHAIN.json"
[ -f "$L" ] || die "no listings file $L"
REG="$(deployed_addr "$CHAIN" AgentRegistry)"
[ -n "$REG" ] && [ "$("$CAST" codesize "$REG" --rpc-url "$RPC")" != "0" ] || die "AgentRegistry not live on chain $CHAIN"
NOW="$("$CAST" block latest -f timestamp --rpc-url "$RPC")"
say "registry $REG, chain time $(utc "$NOW")"

T=""; D=""; n=0; waiting=0
pick() { # <label> <target> <etaFn> <applyFn> <arg>
  local eta
  if [ "$3" = "pendingAsset" ]; then
    eta="$("$CAST" call "$2" "pendingAsset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address),uint64)" "$5" --rpc-url "$RPC" | tail -1 | awk '{print $1}')"
  else
    eta="$(cnum "$2" "$3(address)(uint64)" "$5" --rpc-url "$RPC")"
  fi
  if [ "$eta" = "0" ]; then say "skip $1: nothing pending"; return 0; fi
  if [ "$NOW" -lt "$eta" ]; then say "wait $1: eta $(utc "$eta")"; waiting=$((waiting + 1)); return 0; fi
  T="$T${T:+,}\"$2\""
  D="$D${D:+,}\"$("$CAST" calldata "$4(address)" "$5")\""
  n=$((n + 1))
  say "apply $1"
}

na="$("$JQ" '.assets | length' "$L")"; i=0
while [ "$i" -lt "$na" ]; do
  pick "asset $(jget "$L" ".assets[$i].symbol")" "$REG" pendingAsset applyAsset "$(resolve "$CHAIN" "$(jget "$L" ".assets[$i].token")")"
  i=$((i + 1))
done
seta="$(cnum "$REG" "pendingStockSessionEta()(uint64)" --rpc-url "$RPC")"
if [ "$seta" = "0" ]; then say "skip stock session: nothing pending"
elif [ "$NOW" -lt "$seta" ]; then say "wait stock session: eta $(utc "$seta")"; waiting=$((waiting + 1))
else
  T="$T${T:+,}\"$REG\""
  D="$D${D:+,}\"$("$CAST" calldata "applyStockSession()")\""
  n=$((n + 1))
  say "apply stock session"
fi
for kind in adapters venues; do
  if [ "$kind" = "adapters" ]; then pf=pendingAdapter; af=applyAdapter; else pf=pendingVenue; af=applyVenue; fi
  cnt="$("$JQ" ".$kind | length" "$L")"; j=0
  while [ "$j" -lt "$cnt" ]; do
    name="$(jget "$L" ".$kind[$j].name")"
    addr="$(deployed_addr "$CHAIN" "$name")"
    [ -n "$addr" ] || die "$name is not in deployments/$CHAIN.json"
    pick "$name" "$REG" "$pf" "$af" "$addr"
    j=$((j + 1))
  done
done

if [ "$n" -eq 0 ]; then
  say "done: nothing due ($waiting waiting)"
  exit 0
fi

MODE="$(arm_or_dry "$CHAIN")"
SIGNER="$(signer_args "$CHAIN" "$RPC")"
if [ "$MODE" = "dry" ]; then SIGNER="${SUBROSA_DEPLOYER:+--sender $SUBROSA_DEPLOYER}"; fi
mkdir -p "$STAGE_DIR" "$LOG_DIR"
IN="$STAGE_DIR/$CHAIN-$$-apply.json"
trap 'rm -f "$IN"' EXIT
printf '{"targets":[%s],"datas":[%s]}\n' "$T" "$D" > "$IN"
LOG="$LOG_DIR/apply-$CHAIN-$(date -u +%Y%m%dT%H%M%SZ).log"
BFLAG=""
[ "$MODE" = "broadcast" ] && BFLAG="--broadcast"
set +e
( cd "$CONTRACTS" && SUBROSA_CALLS="$IN" "$FORGE" script script/Apply.s.sol:Apply --rpc-url "$RPC" $SIGNER $BFLAG --slow ) > "$LOG" 2>&1
rc=$?
set -e
rm -f "$IN"
[ $rc -eq 0 ] || { grep -E "Error|revert" "$LOG" | head -5 >&2 || true; die "forge script failed (full log: $LOG)"; }

if [ "$MODE" = "broadcast" ]; then
  say "done: $n applied, $waiting waiting (log $LOG)"
else
  say "DRY RUN: simulated only, nothing broadcast ($n due, $waiting waiting). Set SUBROSA_ARM=$CHAIN to broadcast."
fi
