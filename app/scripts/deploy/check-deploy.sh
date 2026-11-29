#!/bin/bash
# Post-deploy checker, read-only (Path 16). Sends nothing and needs no key.
#   /bin/bash app/scripts/deploy/check-deploy.sh <chainId> <rpcUrl>
# Builds an expected manifest from app/deployments/<chainId>.json, contracts/script/config/<chainId>.json and
# the local build (contracts/out), reads the same items from the chain, writes both to
# app/scripts/deploy/out/<chainId>/manifest-expected.txt and manifest-observed.txt, and prints one line per mismatch.
# Items: runtime code of every recorded contract against the current build (immutables masked, then checked one
# by one as links), recorded codehash, owners and pending owners, the owner Safe (no module, no guard, a known
# fallback handler, Safe 1.4.1 code off 31337), delays, links between contracts, immutables and
# the payees, and on Elysium (99901, 99801) the W1 listing rule: the registry lists no asset other than USDC at a
# fixed 1 USD with 6 decimals and none other is pending, no adapter is listed or pending, the registry has no venue list (D45, D48), and the
# listings file says the same. Exit 0 = every item matches; exit 1 = at least one mismatch (or a missing file).
# SUBROSA_W1_CHAINS="<id> ..." adds chains to the W1 rule (the shell test uses it on a local chain); it never removes
# 99901 or 99801.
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
    MockWHYPE) echo MockERC20 ;;
    MockWHYPESource) echo MockPriceSource ;;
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
USDC="$(cfg usdc)"
if [ -z "$USDC" ] || [ "$(lower "$USDC")" = "$ZERO" ]; then USDC="$(addr_of MockUSDC)"; fi

# 2. owners and delays
for c in AgentRegistry SubscriptionRouter; do
  a="$(addr_of "$c")"
  item "owner.$c" "$SAFE" "$(call "$a" "owner()(address)")"
  item "pendingOwner.$c" "$ZERO" "$(call "$a" "pendingOwner()(address)")"
done
item "delay.AgentRegistry" "$(cfg registryDelaySecs)" "$(call "$REG" "delay()(uint64)")"
item "pendingDelayEta.AgentRegistry" "0" "$(call "$REG" "pendingDelayEta()(uint64)")"
item "delay.SubscriptionRouter" "172800" "$(call "$ROUTER" "DELAY()(uint64)")"

# 2b. the owner Safe has no extra power (P-J-01, lib.sh assert_safe): no module (it acts as the Safe with no
# signatures), no guard (it can block a cancel), no fallback handler but none or the Safe 1.4.1 one; off the local
# chain 31337 its code is the SafeProxy 1.4.1 runtime over a Safe 1.4.1 singleton. Always off a local RPC; on a local
# chain (tests, fork rehearsal) whenever the Safe has code, as deploy.sh does.
if ! is_local_rpc "$RPC" || [ "$("$CAST" codesize "$SAFE" --rpc-url "$RPC" 2>/dev/null || echo 0)" != "0" ]; then
  mods="$("$CAST" call "$SAFE" "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10 --rpc-url "$RPC" 2>/dev/null)" || mods="unreadable"
  mods="$(printf '%s\n' "$mods" | head -1 | tr -d ' ')"
  item "safe.modules" "[]" "${mods:-unreadable}"
  g="$(slot_addr "$SAFE" "$SAFE_GUARD_SLOT" "$RPC")"
  item "safe.guard" "$ZERO" "${g:-unreadable}"
  h="$(slot_addr "$SAFE" "$SAFE_HANDLER_SLOT" "$RPC")"
  if [ "$h" = "$ZERO" ] || [ "$h" = "$SAFE_FALLBACK_HANDLER" ]; then h=ok; fi
  item "safe.fallbackHandler" "ok" "${h:-unreadable}"
  if [ "$CHAIN" != "31337" ]; then
    item "safe.proxyCodehash" "$SAFE_PROXY_CODEHASH" "$(code_keccak "$SAFE" "$RPC")"
    mc="$(slot_addr "$SAFE" 0 "$RPC")"; sh="$(code_keccak "$mc" "$RPC")"
    case " $SAFE_SINGLETONS " in *" $mc "*) ;; *) sh="not-a-singleton:$mc" ;; esac
    case " $SAFE_SINGLETON_CODEHASHES " in *" $sh "*) sh=ok ;; esac
    item "safe.singleton" "ok" "${sh:-unreadable}"
  fi
fi

# 3. links and immutables
item "link.AgentVaultFactory.registry" "$REG" "$(call "$FAC" "registry()(address)")"
item "link.AgentVaultFactory.implementation" "$(addr_of AgentVaultImplementation)" "$(call "$FAC" "implementation()(address)")"
item "link.SubscriptionRouter.usdc" "$USDC" "$(call "$ROUTER" "usdc()(address)")"
for p in ops treasury perks burn; do
  item "payee.SubscriptionRouter.$p" "$(cfg "payees.$p")" "$(call "$ROUTER" "$p()(address)")"
done
# adapters: <Name> <getter> <config key>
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
EOF
LIFI="$(addr_of LifiAdapter)"
if [ -n "$LIFI" ]; then
  for s in $("$JQ" -r '.lifiSelectors[]?' "$CFG"); do
    item "selector.LifiAdapter.$s" "true" "$(call "$LIFI" "selectorAllowed(bytes4)(bool)" "$s")"
  done
fi

# 4. W1 listing rule on Elysium (D45: no oracle, so USDC fixed only and no adapter; D48: no venue)
W1=0
case "$CHAIN" in 99901|99801) W1=1 ;; esac
case " ${SUBROSA_W1_CHAINS:-} " in *" $CHAIN "*) W1=1 ;; esac
if [ "$W1" = "1" ]; then
  FROM="$(jget "$DEP" .blocks.AgentRegistry)"
  [ -n "$FROM" ] || die "deployments file lacks blocks.AgentRegistry (needed to read the registry's listing events)"
  # topics_of <event sig>: every address the registry ever emitted it for (first indexed topic), one per line
  topics_of() {
    local raw
    raw="$("$CAST" logs --from-block "$FROM" --to-block latest --address "$REG" "$1" --json --rpc-url "$RPC")" || return 1
    printf '%s' "$raw" | "$JQ" -r '.[].topics[1]' | sed 's/^0x000000000000000000000000/0x/' | tr 'A-F' 'a-f' | sort -u
  }
  tuple() { "$CAST" call "$REG" "asset(address)((bool,bool,uint8,address))" "$1" --rpc-url "$RPC" 2>/dev/null | tr -d ' '; }
  USDC_L="$(lower "$USDC")"
  logs_ok=yes
  ASSETS="$(topics_of 'AssetSet(address)')" || logs_ok=no
  ADAPTERS="$(topics_of 'AdapterSet(address,bool)')" || logs_ok=no
  QUEUED="$(topics_of 'AdapterQueued(address,uint64)')" || logs_ok=no
  QASSETS="$(topics_of 'AssetQueued(address,uint64)')" || logs_ok=no
  item "w1.logs.AgentRegistry" "yes" "$logs_ok"
  for t in $ASSETS; do
    cur="$(lower "$(tuple "$t")")"
    case "$cur" in "(false,"*) continue ;; esac # delisted: nothing to check
    if [ "$t" = "$USDC_L" ]; then item "w1.asset.$t" "(true,true,6,$ZERO)" "$cur"
    else item "w1.asset.$t" "not-listed(only-USDC-in-W1)" "$cur"; fi
  done
  # a queued asset applies after the delay by anyone: only USDC at (true,true,6,0) may wait in the queue (P-J-02)
  for t in $QASSETS; do
    praw="$("$CAST" call "$REG" "pendingAsset(address)((bool,bool,uint8,address),uint64)" "$t" --rpc-url "$RPC" 2>/dev/null)" || praw="unreadable"
    eta="$(printf '%s\n' "$praw" | tail -1 | awk '{print $1}')"
    [ "$eta" != "0" ] || continue # applied or cancelled: nothing waits
    pcfg="$(lower "$(printf '%s\n' "$praw" | head -1 | tr -d ' ')")"
    if [ "$t" = "$USDC_L" ]; then item "w1.pending.$t" "(true,true,6,$ZERO)" "$pcfg"
    else item "w1.pending.$t" "not-queued(only-USDC-in-W1)" "queued:$pcfg"; fi
  done
  for t in $ADAPTERS $QUEUED; do
    item "w1.adapter.$t.listed" "false" "$(call "$REG" "isAdapter(address)(bool)" "$t")"
    item "w1.adapter.$t.pending" "0" "$(call "$REG" "pendingAdapter(address)(uint64)" "$t")"
  done
  # the venue list (B:86) exists and the getter answers; a gateway is listed only through queueVenue + the delay
  v="$(call "$REG" "isVenue(address)(bool)" "$ZERO")"; [ -n "$v" ] || v=none
  item "w1.venue.isVenue" "false" "$v"
  LST="$LISTINGS_DIR/$CHAIN.json"
  if [ -f "$LST" ]; then
    item "w1.listings.venues" "absent" "$("$JQ" -r 'if has("venues") then "present" else "absent" end' "$LST")"
    item "w1.listings.adapters" "0" "$("$JQ" -r '.adapters // [] | length' "$LST")"
    item "w1.listings.assets" "USDC:true:6" "$("$JQ" -r '[.assets[] | "\(.symbol):\(.fixedUsd):\(.decimals)"] | join(",")' "$LST")"
  fi
fi

# 5. compare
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
