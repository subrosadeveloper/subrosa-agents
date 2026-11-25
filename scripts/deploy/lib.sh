# Shared helpers for the owner-run deploy scripts. Sourced, never run. macOS /bin/bash 3.2: no mapfile, no
# declare -A, no negative indexes, no "${arr[@]}" on a possibly empty array under set -u.
# Tools by absolute path. Overrides (tests only): SUBROSA_CONFIG_DIR, SUBROSA_LISTINGS_DIR, SUBROSA_DEPLOYMENTS_DIR,
# SUBROSA_OUT_DIR, SUBROSA_SENDER (unlocked sender, local RPC only).

CAST="$HOME/.foundry/bin/cast"
FORGE="$HOME/.foundry/bin/forge"
JQ="/usr/bin/jq"
ZERO="0x0000000000000000000000000000000000000000"
ANVIL_ACCOUNT0="0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" # public test address of plain anvil (31337 only)

LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$LIB_DIR/../.." && pwd -P)"
CONTRACTS="$ROOT/contracts"
CONFIG_DIR="${SUBROSA_CONFIG_DIR:-$CONTRACTS/script/config}"
LISTINGS_DIR="${SUBROSA_LISTINGS_DIR:-$CONTRACTS/script/listings}"
DEPLOY_DIR="${SUBROSA_DEPLOYMENTS_DIR:-$CONTRACTS/deployments}"
OUT_DIR="${SUBROSA_OUT_DIR:-$ROOT/scripts/deploy/out}"
LOG_DIR="$OUT_DIR/logs"
STAGE_DIR="$CONTRACTS/cache/deploy"

say() { printf '%s\n' "$*"; }
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }

need_tools() {
  [ -x "$CAST" ] || die "cast not found at $CAST (install Foundry: foundryup)"
  [ -x "$FORGE" ] || die "forge not found at $FORGE (install Foundry: foundryup)"
  [ -x "$JQ" ] || die "jq not found at $JQ"
}

is_local_rpc() {
  case "$1" in
    http://127.0.0.1:*|http://localhost:*|http://127.0.0.1|http://localhost) return 0 ;;
    *) return 1 ;;
  esac
}

# check_chain <chainId> <rpc>: the RPC must answer with the chain id the caller named.
check_chain() {
  local got
  got="$("$CAST" chain-id --rpc-url "$2" 2>/dev/null)" || die "RPC $2 does not answer"
  [ "$got" = "$1" ] || die "RPC $2 is chain $got, not $1"
}

lower() { printf '%s' "$1" | tr 'A-F' 'a-f'; }

# jget <file> <jq filter>: raw value, "" when null
jget() { "$JQ" -r "$2 // empty" "$1"; }

# arm_or_dry <chainId>: prints "broadcast" or "dry"; stops on a mismatched arm or a wrong confirmation.
# 31337 is always armed. Other chains need SUBROSA_ARM=<chainId>; on 4663 the chain id is typed again at a prompt.
arm_or_dry() {
  local chain="$1" ans
  if [ "$chain" = "31337" ]; then echo broadcast; return 0; fi
  if [ -z "${SUBROSA_ARM:-}" ]; then echo dry; return 0; fi
  [ "$SUBROSA_ARM" = "$chain" ] || die "SUBROSA_ARM=$SUBROSA_ARM but the target is chain $chain: nothing sent"
  if [ "$chain" = "4663" ]; then
    printf 'Broadcast to Robinhood Chain MAINNET. Type the chain id again to continue: ' >&2
    ans=""
    read -r ans || true
    [ "$ans" = "4663" ] || die "confirmation '$ans' is not 4663: nothing sent"
  fi
  echo broadcast
}

# signer_args <chainId> <rpc>: forge/cast signer flags. Keystore account by default (forge asks the password itself,
# hidden). An unlocked sender is only for a local anvil (tests, rehearsal).
signer_args() {
  if [ -n "${SUBROSA_SENDER:-}" ]; then
    is_local_rpc "$2" || die "SUBROSA_SENDER is only allowed against a local anvil"
    echo "--unlocked --sender $SUBROSA_SENDER"
  elif [ "$1" = "31337" ]; then
    echo "--unlocked --sender $ANVIL_ACCOUNT0"
  else
    echo "--account ${SUBROSA_ACCOUNT:-subrosa-deployer}"
  fi
}

# deployed_addr <chainId> <Name>: address from deployments/<chainId>.json, "" if absent
deployed_addr() {
  local f="$DEPLOY_DIR/$1.json"
  [ -f "$f" ] || { echo ""; return 0; }
  jget "$f" ".addresses.$2"
}

# resolve <chainId> <value>: "@Name" -> deployed address; anything else unchanged
resolve() {
  case "$2" in
    @*) local a; a="$(deployed_addr "$1" "${2#@}")"; [ -n "$a" ] || die "$2 is not in deployments/$1.json"; echo "$a" ;;
    *) echo "$2" ;;
  esac
}

utc() { date -u -r "$1" '+%Y-%m-%d %H:%M UTC'; }

# src_commit: the last commit that changed contract sources (+ "-dirty" when they have local edits)
src_commit() {
  local c
  c="$(git -C "$ROOT" log -1 --format=%h -- contracts/src 2>/dev/null || true)"
  [ -n "$c" ] || c="unknown"
  if [ -n "$(git -C "$ROOT" status --porcelain -- contracts/src 2>/dev/null || true)" ]; then c="$c-dirty"; fi
  echo "$c"
}

# cnum <cast call args...>: a numeric return value without cast's " [1.7e5]" suffix
cnum() { "$CAST" call "$@" | awk '{print $1}'; }

# Safe 1.4.1 singletons recorded on 4663 and 46630 (docs/research/chain-facts.md): Safe and SafeL2.
SAFE_SINGLETONS="0x41675c099f32341bf84bfc5382af534df5c7461a 0x29fcb43b46531bca003ddc8fcb67ffe91900c762"

# assert_safe <chainId> <safe> <configFile> <rpc>: the owner is a Safe 1.4.1 proxy (slot 0 = a recorded singleton),
# its owner count covers its threshold, and it matches config .safeThreshold / .safeOwners when those are set.
# On 4663 both config fields are required and the threshold must be at least 2 (no single key holds owner power).
assert_safe() {
  local chain="$1" safe="$2" cfg="$3" rpc="$4" slot mc thr owners n want wthr
  [ "$("$CAST" codesize "$safe" --rpc-url "$rpc")" != "0" ] || die "safe $safe has no code on chain $chain"
  slot="$("$CAST" storage "$safe" 0 --rpc-url "$rpc")" || die "safe $safe: slot 0 could not be read"
  mc="0x$(printf '%s' "$slot" | tr 'A-F' 'a-f' | sed 's/^0x//' | tail -c 40)"
  case " $SAFE_SINGLETONS " in *" $mc "*) ;; *) die "safe $safe is not a Safe 1.4.1 proxy (slot 0 is $mc)" ;; esac
  thr="$(cnum "$safe" "getThreshold()(uint256)" --rpc-url "$rpc")" || die "safe $safe: getThreshold() failed"
  owners="$("$CAST" call "$safe" "getOwners()(address[])" --rpc-url "$rpc" | tr -d '[] ' | tr ',' '\n' | tr 'A-F' 'a-f' | grep . | sort)" \
    || die "safe $safe: getOwners() failed"
  n="$(printf '%s\n' "$owners" | grep -c . || true)"
  [ "$thr" -ge 1 ] && [ "$n" -ge "$thr" ] || die "safe $safe: threshold $thr with $n owners"
  wthr="$(jget "$cfg" .safeThreshold)"
  want="$("$JQ" -r '.safeOwners // [] | .[]' "$cfg" | tr 'A-F' 'a-f' | sort)"
  if [ "$chain" = "4663" ]; then
    [ -n "$wthr" ] && [ -n "$want" ] || die "config/$chain.json: safeThreshold and safeOwners are required on 4663 (owner item)"
    [ "$thr" -ge 2 ] || die "safe $safe: threshold $thr; at least 2 is required on 4663"
  fi
  if [ -n "$wthr" ] && [ "$thr" != "$wthr" ]; then die "safe $safe: threshold is $thr, config says $wthr"; fi
  if [ -n "$want" ] && [ "$owners" != "$want" ]; then die "safe $safe: signer set differs from config/$chain.json safeOwners"; fi
  say "safe: $safe is a Safe, $thr of $n signers"
}
