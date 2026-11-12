# Shared helpers for scripts/timelock/*.sh (sourced, never run). macOS /bin/bash 3.2: no mapfile, no declare -A.
# Builds on scripts/deploy/lib.sh (tool paths, check_chain, arm_or_dry, deployed_addr, resolve, utc).
# Overrides (tests only): SUBROSA_TIMELOCK_OUT (batch folder), SUBROSA_PAUSE_LEDGER (ledger file),
# SUBROSA_SENDER (unlocked sender for apply.sh, local anvil only), SUBROSA_OWNER_TZ (owner's zone for ready times).
TL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
. "$TL_DIR/../deploy/lib.sh"
TL_OUT="${SUBROSA_TIMELOCK_OUT:-$TL_DIR/out}"

# owner_time <unix>: the same instant in the owner's zone (SUBROSA_OWNER_TZ, else this Mac's zone)
owner_time() {
  if [ -n "${SUBROSA_OWNER_TZ:-}" ]; then TZ="$SUBROSA_OWNER_TZ" date -r "$1" '+%a %Y-%m-%d %H:%M %Z'
  else date -r "$1" '+%a %Y-%m-%d %H:%M %Z'; fi
}
both_times() { printf '%s (%s)' "$(utc "$1")" "$(owner_time "$1")"; }

chain_now() { "$CAST" block latest -f timestamp --rpc-url "$RPC"; }

# rd <to> <sig> [args...]: first word of a read-only call ("" if it reverts)
rd() { local to="$1" sig="$2"; shift 2; "$CAST" call "$to" "$sig" "$@" --rpc-url "$RPC" 2>/dev/null | awk 'NR==1{print $1}'; }

# need_live <Name>: the deployed address of <Name>, refusing one with no code on this chain
need_live() {
  local a
  a="$(deployed_addr "$CHAIN" "$1")"
  [ -n "$a" ] || die "$1 is not in deployments/$CHAIN.json"
  [ "$("$CAST" codesize "$a" --rpc-url "$RPC")" != "0" ] || die "$1 ($a) has no code on chain $CHAIN"
  echo "$a"
}

# addr_arg <value>: "@Name" or a bare deployments name -> its address; an address is checked and returned
addr_arg() {
  case "$1" in
    0x*) [ "${#1}" = "42" ] || die "$1 is not a 20-byte address"; echo "$1" ;;
    @*) resolve "$CHAIN" "$1" ;;
    *) resolve "$CHAIN" "@$1" ;;
  esac
}

# eta of a pending registry item: kind = asset | adapter | venue
reg_eta() {
  if [ "$1" = "asset" ]; then
    "$CAST" call "$REG" "pendingAsset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address),uint64)" "$2" \
      --rpc-url "$RPC" | tail -1 | awk '{print $1}'
  elif [ "$1" = "adapter" ]; then rd "$REG" 'pendingAdapter(address)(uint64)' "$2"
  else rd "$REG" 'pendingVenue(address)(uint64)' "$2"; fi
}
reg_live() {
  if [ "$1" = "asset" ]; then
    "$CAST" call "$REG" 'asset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address))' "$2" --rpc-url "$RPC" \
      | sed 's/^(//' | cut -d, -f1
  elif [ "$1" = "adapter" ]; then rd "$REG" 'isAdapter(address)(bool)' "$2"
  else rd "$REG" 'isVenue(address)(bool)' "$2"; fi
}
plan_eta() { "$CAST" call "$ROUTER" 'pendingPlan(uint8)((uint96,uint32,bool),uint64)' "$1" --rpc-url "$RPC" | tail -1 | awk '{print $1}'; }
plan_active() { "$CAST" call "$ROUTER" 'plans(uint8)(uint96,uint32,bool)' "$1" --rpc-url "$RPC" | sed -n 3p; }
payees_eta() { "$CAST" call "$ROUTER" 'pendingPayees()(address,address,address,address,uint64)' --rpc-url "$RPC" | sed -n 5p | awk '{print $1}'; }
book_id() { rd "$BOARD" 'bookId(address,bytes32)(bytes32)' "$1" "$("$CAST" keccak "$2")"; }
rotation_eta() { "$CAST" call "$BOARD" 'pendingRotation(bytes32)(address,bytes32,uint64)' "$1" --rpc-url "$RPC" | sed -n 3p | awk '{print $1}'; }
