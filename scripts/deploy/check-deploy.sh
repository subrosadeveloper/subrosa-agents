#!/bin/bash
# Post-deploy checker, read-only (Path 16). Sends nothing and needs no key.
#   /bin/bash scripts/deploy/check-deploy.sh <chainId> <rpcUrl>
# Builds an expected manifest from contracts/deployments/<chainId>.json, contracts/script/config/<chainId>.json and
# the local build (contracts/out), reads the same items from the chain, writes both to
# scripts/deploy/out/<chainId>/manifest-expected.txt and manifest-observed.txt, and prints one line per mismatch.
# Items: runtime code of every recorded contract against the current build (immutables masked, then checked one
# by one as links), recorded codehash, owners and pending owners, delays, links between contracts, immutables and
# the payees. Exit 0 = every item matches; exit 1 = at least one mismatch (or a missing file).
# Build from the commit that was deployed first (the deployments file names it in "commit").
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -eq 2 ] || die "usage: check-deploy.sh <chainId> <rpcUrl>"
CHAIN="$1"; RPC="$2"
need_tools
check_chain "$CHAIN" "$RPC"
DEP="$DEPLOY_DIR/$CHAIN.json"
CFG="$CONFIG_DIR/$CHAIN.json"
[ -f "$DEP" ] || die "no deployments file $DEP"
[ -f "$CFG" ] || die "no config file $CFG"
[ -d "$CONTRACTS/out" ] || die "no build in $CONTRACTS/out (run: cd contracts && ~/.foundry/bin/forge build)"

M="$OUT_DIR/$CHAIN"
mkdir -p "$M"
EXP="$M/manifest-expected.txt"
OBS="$M/manifest-observed.txt"
: > "$EXP"; : > "$OBS"

# item <key> <expected> <observed>
item() {
  printf '%s %s\n' "$1" "$(lower "$2")" >> "$EXP"
  printf '%s %s\n' "$1" "$(lower "$3")" >> "$OBS"
}

addr_of() { jget "$DEP" ".addresses.$1"; }
cfg() { jget "$CFG" ".$1"; }
# call <address> <sig> [args...]: first word of the result, "" when the call fails (a mismatch, never a pass)
call() { "$CAST" call "$@" --rpc-url "$RPC" 2>/dev/null | awk '{print $1}'; }

artifact_of() {
  case "$1" in
    AgentVaultImplementation) echo AgentVault ;;
    MockTSLA) echo MockStock ;;
    MockTSLAFeed) echo MockAggregator ;;
    *) echo "$1" ;;
  esac
}

# masked <artifact json> <hex code>: the code with every immutable range of the artifact zeroed
masked() {
  "$JQ" -r --arg code "$2" '
    [.deployedBytecode.immutableReferences // {} | .[] | .[]] as $refs
    | reduce $refs[] as $r ($code;
        (2 + 2 * $r.start) as $p | .[0:$p] + ("0" * (2 * $r.length)) + .[($p + 2 * $r.length):])' "$1"
}

# 1. code and codehash of every recorded contract
for name in $("$JQ" -r '.addresses | keys[]' "$DEP"); do
  a="$(addr_of "$name")"
  art="$CONTRACTS/out/$(artifact_of "$name").sol/$(artifact_of "$name").json"
  [ -f "$art" ] || die "no artifact $art for $name"
  want="$("$JQ" -r '.deployedBytecode.object' "$art")"
  got="$("$CAST" code "$a" --rpc-url "$RPC")"
  item "code.$name" "$("$CAST" keccak "$(masked "$art" "$want")")" "$("$CAST" keccak "$(masked "$art" "$got")")"
  item "codehash.$name" "0x$(jget "$DEP" ".codehash.$name")" "$("$CAST" codehash "$a" --rpc-url "$RPC")"
done

REG="$(addr_of AgentRegistry)"; FAC="$(addr_of AgentVaultFactory)"; ROUTER="$(addr_of SubscriptionRouter)"
[ -n "$REG" ] && [ -n "$FAC" ] && [ -n "$ROUTER" ] || die "deployments file lacks the registry, factory or router"
SAFE="$(cfg safe)"
USDG="$(cfg usdg)"
if [ -z "$USDG" ] || [ "$(lower "$USDG")" = "$ZERO" ]; then USDG="$(addr_of MockUSDG)"; fi

# 2. owners and delays
for c in AgentRegistry SubscriptionRouter; do
  a="$(addr_of "$c")"
  item "owner.$c" "$SAFE" "$(call "$a" "owner()(address)")"
  item "pendingOwner.$c" "$ZERO" "$(call "$a" "pendingOwner()(address)")"
done
item "delay.AgentRegistry" "$(cfg registryDelaySecs)" "$(call "$REG" "delay()(uint64)")"
item "pendingDelayEta.AgentRegistry" "0" "$(call "$REG" "pendingDelayEta()(uint64)")"
item "delay.SubscriptionRouter" "172800" "$(call "$ROUTER" "DELAY()(uint64)")"

# 3. links and immutables
item "link.AgentVaultFactory.registry" "$REG" "$(call "$FAC" "registry()(address)")"
item "link.AgentVaultFactory.implementation" "$(addr_of AgentVaultImplementation)" "$(call "$FAC" "implementation()(address)")"
item "link.SubscriptionRouter.usdg" "$USDG" "$(call "$ROUTER" "usdg()(address)")"
for p in ops treasury perks burn; do
  item "payee.SubscriptionRouter.$p" "$(cfg "payees.$p")" "$(call "$ROUTER" "$p()(address)")"
done
# adapters and gateways: <Name> <getter> <config key>
while read -r name getter key; do
  a="$(addr_of "$name")"
  t="$(cfg "$key")"
  if [ -z "$a" ]; then
    # not deployed: only right when the config leaves its target unset
    if [ -n "$t" ] && [ "$(lower "$t")" != "$ZERO" ]; then item "deployed.$name" "yes" "no"; fi
    continue
  fi
  item "link.$name.$getter" "$t" "$(call "$a" "$getter()(address)")"
done <<'EOF'
UniswapV4Adapter poolManager poolManager
UniswapV3Adapter router swapRouter02
ZeroExAdapter allowanceHolder allowanceHolder
LifiAdapter diamond lifiDiamond
LighterGateway lighter lighter
ArcusGateway bridge arcusBridgeVault
EOF
for g in LighterGateway ArcusGateway; do
  a="$(addr_of "$g")"
  if [ -n "$a" ]; then
    item "link.$g.usdg" "$USDG" "$(call "$a" "usdg()(address)")"
    item "link.$g.factory" "$(addr_of AgentVaultFactory)" "$(call "$a" "factory()(address)")"
  fi
done
LIFI="$(addr_of LifiAdapter)"
if [ -n "$LIFI" ]; then
  for s in $("$JQ" -r '.lifiSelectors[]?' "$CFG"); do
    item "selector.LifiAdapter.$s" "true" "$(call "$LIFI" "selectorAllowed(bytes4)(bool)" "$s")"
  done
fi

# 4. compare
bad=0; n=0
while read -r k want; do
  n=$((n + 1))
  got="$(awk -v k="$k" '$1 == k {print $2; exit}' "$OBS")"
  if [ "$got" != "$want" ]; then
    bad=$((bad + 1))
    say "MISMATCH $k: expected $want, chain has $got"
  fi
done < "$EXP"
say "manifest: $EXP and $OBS"
if [ $bad -gt 0 ]; then
  say "check: $bad of $n items differ on chain $CHAIN"
  exit 1
fi
say "check: all $n items match on chain $CHAIN"
