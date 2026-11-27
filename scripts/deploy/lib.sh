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
# 31337 is always armed. Other chains need SUBROSA_ARM=<chainId>; on 99901 the chain id is typed again at a prompt.
arm_or_dry() {
  local chain="$1" ans
  if [ "$chain" = "31337" ]; then echo broadcast; return 0; fi
  if [ -z "${SUBROSA_ARM:-}" ]; then echo dry; return 0; fi
  [ "$SUBROSA_ARM" = "$chain" ] || die "SUBROSA_ARM=$SUBROSA_ARM but the target is chain $chain: nothing sent"
  if [ "$chain" = "99901" ]; then
    printf 'Broadcast to Elysium MAINNET (99901). Type the chain id again to continue: ' >&2
    ans=""
    read -r ans || true
    [ "$ans" = "99901" ] || die "confirmation '$ans' is not 99901: nothing sent"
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

# Safe 1.4.1 singletons on Elysium 99901 (docs/research/elysium-facts.md 5.1; same code as Arbitrum One): Safe and
# SafeL2. Elysium testnet 99801 has no Safe 1.4.1 at these addresses (checked 2026-11-27): deploy one there first.
SAFE_SINGLETONS="0x41675c099f32341bf84bfc5382af534df5c7461a 0x29fcb43b46531bca003ddc8fcb67ffe91900c762"

# assert_safe <chainId> <safe> <configFile> <rpc>: the owner is a Safe 1.4.1 proxy (slot 0 = a recorded singleton),
# its owner count covers its threshold, and it matches config .safeThreshold / .safeOwners when those are set.
# On 99901 both config fields are required and the threshold must be at least 2 (no single key holds owner power).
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
  if [ "$chain" = "99901" ]; then
    [ -n "$wthr" ] && [ -n "$want" ] || die "config/$chain.json: safeThreshold and safeOwners are required on 99901 (owner item)"
    [ "$thr" -ge 2 ] || die "safe $safe: threshold $thr; at least 2 is required on 99901"
  fi
  if [ -n "$wthr" ] && [ "$thr" != "$wthr" ]; then die "safe $safe: threshold is $thr, config says $wthr"; fi
  if [ -n "$want" ] && [ "$owners" != "$want" ]; then die "safe $safe: signer set differs from config/$chain.json safeOwners"; fi
  say "safe: $safe is a Safe, $thr of $n signers"
}

# require_clean_tree <chainId> <rpc>: chain 99901 is deployed only from committed files (contract sources, forge
# settings, deploy scripts, config and listings), so the recorded commit is exactly what went on chain.
# SUBROSA_ALLOW_DIRTY=1 lifts it against a local anvil only (tests, fork rehearsal).
require_clean_tree() {
  local dirty
  [ "$1" = "99901" ] || return 0
  if [ "${SUBROSA_ALLOW_DIRTY:-}" = "1" ] && is_local_rpc "$2"; then return 0; fi
  dirty="$(git -C "$ROOT" status --porcelain -- contracts/src contracts/script contracts/foundry.toml scripts/deploy 2>/dev/null)" \
    || die "git status failed in $ROOT: chain 99901 is deployed only from a git checkout"
  if [ -n "$dirty" ]; then
    printf '%s\n' "$dirty" | head -5 >&2
    die "the tree has uncommitted changes (above): commit or remove them, chain 99901 is deployed only from a clean tree"
  fi
  say "tree: clean at $(git -C "$ROOT" rev-parse --short HEAD)"
}

# landed_names <outFile> <rpc>: the stage names of a simulated deployments file whose address holds code with the
# simulated codehash right now, one per line.
landed_names() {
  local name addr want code got
  for name in $("$JQ" -r '.addresses | keys[]' "$1"); do
    addr="$(jget "$1" ".addresses.$name")"; want="$(jget "$1" ".codehash.$name")"
    code="$("$CAST" code "$addr" --rpc-url "$2" 2>/dev/null)" || continue
    [ -n "$code" ] && [ "$code" != "0x" ] || continue
    got="$("$CAST" keccak "$code")"
    [ "${got#0x}" = "$want" ] && echo "$name"
  done
  return 0
}

# receipt_blocks <deploymentsFile> <stagesFile> <chainId> <rpc>: prints the file with blocks.<Name> of every stage
# deployed in this run replaced by the block of its creation receipt. On an Arbitrum-style chain the script's
# block.number is the L1 number; the receipt carries the chain's own block. Creation hashes come from forge's
# broadcast record; a contract created inside another's constructor (the vault implementation) takes its parent's
# block. A stage with no receipt keeps the script's value.
receipt_blocks() {
  local f="$1" bc="$CONTRACTS/broadcast/Deploy.s.sol/$3/run-latest.json" verb name addr h b map="{}" facb=""
  if [ -f "$bc" ]; then
    while read -r verb name addr; do
      [ "$verb" = "deploy" ] || continue
      "$JQ" -e --arg n "$name" '.addresses[$n]' "$f" >/dev/null 2>&1 || continue
      h="$("$JQ" -r --arg a "$(lower "$addr")" '[.transactions[] | select((.contractAddress // "" | ascii_downcase) == $a) | .hash // empty] | last // empty' "$bc")"
      b=""
      if [ -n "$h" ]; then b="$("$CAST" receipt "$h" blockNumber --rpc-url "$4" 2>/dev/null | awk '{print $1}')" || b=""; fi
      if [ "$name" = "AgentVaultFactory" ]; then facb="$b"; fi
      if [ -z "$b" ] && [ "$name" = "AgentVaultImplementation" ]; then b="$facb"; fi
      case "$b" in ''|*[!0-9]*) continue ;; esac
      map="$(printf '%s' "$map" | "$JQ" -c --arg n "$name" --argjson b "$b" '.[$n] = $b')"
    done < "$2"
  fi
  "$JQ" --argjson m "$map" '.blocks = (.blocks + $m)' "$f"
}

# src_path <StageName>: the forge contract id of a deploy stage ("" for local stand-ins, which are never published)
src_path() {
  case "$1" in
    AgentRegistry|AgentVaultFactory|ReceiptBoard|SubscriptionRouter) echo "src/$1.sol:$1" ;;
    AgentVaultImplementation) echo "src/AgentVault.sol:AgentVault" ;;
    *Adapter) echo "src/adapters/$1.sol:$1" ;;
    *) echo "" ;;
  esac
}

# verify_sources <chainId> <rpc> <logFile>: publishes the source of every recorded contract to Sourcify
# (forge verify-contract) and stops unless each one is accepted. Always on chain 99901. On any other real chain only
# with SUBROSA_VERIFY=1: publishing is public and cannot be undone, so a testnet rehearsal does not do it unasked.
# Skipped against a local anvil, where there is nothing to publish to. SUBROSA_VERIFIER (local anvil only, tests)
# names a stand-in for "forge verify-contract".
verify_sources() {
  local chain="$1" rpc="$2" log="$3" name addr id bad=0 n=0 xbad=0 xurl
  if [ -n "${SUBROSA_VERIFIER:-}" ]; then is_local_rpc "$rpc" || die "SUBROSA_VERIFIER is only allowed against a local anvil"
  elif is_local_rpc "$rpc"; then return 0
  elif [ "$chain" != "99901" ] && [ "${SUBROSA_VERIFY:-}" != "1" ]; then
    say "sources: not published on chain $chain (set SUBROSA_VERIFY=1 to publish them to Sourcify and the explorer)"; return 0
  fi
  xurl="$(explorer_api "$chain")"
  : > "$log"
  for name in $("$JQ" -r '.addresses | keys[]' "$DEPLOY_DIR/$chain.json"); do
    id="$(src_path "$name")"; [ -n "$id" ] || continue
    addr="$(deployed_addr "$chain" "$name")"
    n=$((n + 1))
    printf '== %s %s\n' "$name" "$addr" >> "$log"
    if [ -n "${SUBROSA_VERIFIER:-}" ]; then
      "$SUBROSA_VERIFIER" "$addr" "$id" --chain "$chain" --verifier sourcify --watch --root "$CONTRACTS" >> "$log" 2>&1 \
        || { bad=$((bad + 1)); say "source $name: NOT accepted"; }
    else
      "$FORGE" verify-contract "$addr" "$id" --chain "$chain" --verifier sourcify --watch --root "$CONTRACTS" >> "$log" 2>&1 \
        || { bad=$((bad + 1)); say "source $name: NOT accepted"; }
      # the chain's own explorer (Blockscout-style API) as well; a miss there is reported, Sourcify is the gate
      if [ -n "$xurl" ]; then
        "$FORGE" verify-contract "$addr" "$id" --chain "$chain" --verifier blockscout --verifier-url "$xurl" --watch \
          --root "$CONTRACTS" >> "$log" 2>&1 || { xbad=$((xbad + 1)); say "explorer $name: not accepted (Sourcify is the gate)"; }
      fi
    fi
  done
  [ $bad -eq 0 ] || die "$bad of $n sources were not accepted by Sourcify (log: $log). The contracts are live and recorded; run the same command again to repeat only the verification"
  say "sources: $n of $n published to Sourcify${xurl:+; explorer: $((n - xbad)) of $n}"
}

# explorer_api <chainId>: the Elysium explorer's verification API (docs/research/elysium-facts.md 8.2), "" elsewhere
explorer_api() {
  case "$1" in
    99901) echo "https://elysium.kinetiq.xyz/api" ;;
    99801) echo "https://testnet.elysium.kinetiq.xyz/api" ;;
    *) echo "" ;;
  esac
}
