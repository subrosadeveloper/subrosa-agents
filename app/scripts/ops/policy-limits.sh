#!/bin/bash
# Policy limits, read-only. Sends nothing, needs no key, writes nothing but its own report file.
#   /bin/bash app/scripts/ops/policy-limits.sh <chainId> <rpcUrl> [--vault <address>]...
#   /bin/bash app/scripts/ops/policy-limits.sh --fork <chainId> <upstreamRpcUrl> [--vault <address>]...
# Prints every user-facing limit the deployed contracts expose, read from the chain at the addresses in
# app/deployments/<chainId>.json: the vault's own bounds (rolling day-cap bucket, slippage ceiling), the registry's
# timelock (delay, bounds, grace, anything pending) and what it lists (assets with their pricing, adapters, venues),
# the subscription router (plans with price and period, pending plan changes, the payment split, price and period
# bounds, its timelock) and the statement book rotation bounds. With --vault, also that vault's own policy: agent,
# key expiry, day cap, per-trade cap, slippage, what is used and what is left under the day cap.
# --fork starts a local anvil forking <upstreamRpcUrl> on 127.0.0.1:${SUBROSA_FORK_PORT:-49861}, reads from it, then
# stops that one anvil by its pid. The fork must answer with <chainId>.
# The report also goes to app/scripts/deploy/out/<chainId>/policy-limits.txt. Exit 0 = every read answered.
# macOS /bin/bash 3.2.
set -eu
. "$(cd "$(dirname "$0")/../deploy" && pwd -P)/lib.sh"
ANVIL="$HOME/.foundry/bin/anvil"

FORK=0
if [ "${1:-}" = "--fork" ]; then FORK=1; shift; fi
[ $# -ge 2 ] || die "usage: policy-limits.sh [--fork] <chainId> <rpcUrl> [--vault <address>]..."
CHAIN="$1"; RPC="$2"; shift 2
VAULTS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --vault) [ $# -ge 2 ] || die "--vault needs an address"; VAULTS="$VAULTS $2"; shift 2 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -x "$CAST" ] || die "cast not found at $CAST (install Foundry: foundryup)"
[ -x "$JQ" ] || die "jq not found at $JQ"

FORK_PID=""
stop_fork() {
  if [ -n "$FORK_PID" ]; then kill "$FORK_PID" 2>/dev/null || true; wait "$FORK_PID" 2>/dev/null || true; fi
}
trap stop_fork EXIT
if [ "$FORK" = "1" ]; then
  [ -x "$ANVIL" ] || die "anvil not found at $ANVIL"
  PORT="${SUBROSA_FORK_PORT:-49861}"
  ! lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 || die "port $PORT is in use (set SUBROSA_FORK_PORT)"
  FLOG="$(mktemp "${TMPDIR:-/tmp}/subrosa-policy-fork.XXXXXX")"
  "$ANVIL" --port "$PORT" --fork-url "$RPC" --hardfork cancun --accounts 1 --retries 20 > "$FLOG" 2>&1 &
  FORK_PID=$!
  RPC="http://127.0.0.1:$PORT"
  i=0
  while ! "$CAST" chain-id --rpc-url "$RPC" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -lt 120 ] || die "fork did not start (see $FLOG)"; sleep 0.5
  done
fi
check_chain "$CHAIN" "$RPC"

DEP="$DEPLOY_DIR/$CHAIN.json"
[ -f "$DEP" ] || die "no deployments file $DEP"
addr_of() { jget "$DEP" ".addresses.$1"; }
REG="$(addr_of AgentRegistry)"; FAC="$(addr_of AgentVaultFactory)"; IMPL="$(addr_of AgentVaultImplementation)"
ROUTER="$(addr_of SubscriptionRouter)"; BOARD="$(addr_of ReceiptBoard)"
[ -n "$REG" ] && [ -n "$IMPL" ] && [ -n "$ROUTER" ] || die "deployments file lacks AgentRegistry, AgentVaultImplementation or SubscriptionRouter"

M="$OUT_DIR/$CHAIN"; mkdir -p "$M"
REPORT="$M/policy-limits.txt"; : > "$REPORT"
MISSF="$M/policy-limits.miss"; : > "$MISSF" # rd runs inside $( ), so misses are counted in a file
out() { printf '%s\n' "$*" | tee -a "$REPORT"; }
# rd <address> <sig> [args...]: the raw answer ("[1.7e5]" style hints dropped), or MISS and an empty answer
rd() {
  local r
  if r="$("$CAST" call "$@" --rpc-url "$RPC" 2>/dev/null)"; then printf '%s' "$r" | sed 's/ \[[^]]*\]//g'
  else printf '%s\n' "$*" >> "$MISSF"; printf ''; fi
}
# fields of a tuple answer "(a, b, (c, d), e)" as words, nested brackets flattened
fields() { printf '%s' "$1" | tr -d '()' | tr ',\n' '  '; }
nth() { echo "$1" | awk -v n="$2" '{print $n}'; }
usd6() { awk -v v="$1" 'BEGIN { if (v == "") print "?"; else printf "%.2f USD", v / 1e6 }'; }
dur() {
  awk -v s="$1" 'BEGIN { if (s == "") { print "?"; exit }
    if (s % 86400 == 0) printf "%d s (%d days)", s, s / 86400;
    else if (s % 3600 == 0) printf "%d s (%d hours)", s, s / 3600; else printf "%d s", s }'
}
bps() { awk -v b="$1" 'BEGIN { if (b == "") print "?"; else printf "%s bps (%.2f%%)", b, b / 100 }'; }
when() { if [ -z "$1" ] || [ "$1" = "0" ]; then echo "none"; else echo "$1 ($(date -u -r "$1" '+%Y-%m-%d %H:%M UTC' 2>/dev/null || date -u -d "@$1" '+%Y-%m-%d %H:%M UTC'))"; fi; }

out "policy limits: chain $CHAIN, block $("$CAST" block-number --rpc-url "$RPC"), read-only"
out ""
out "== vault (every vault: AgentVault implementation $IMPL)"
out "day cap window: rolling, counted in buckets of $(dur "$(rd "$IMPL" 'BUCKET()(uint64)')"), current bucket plus the 8 before it"
out "slippage ceiling an owner can set: $(bps "$(rd "$IMPL" 'MAX_SLIPPAGE_BPS()(uint16)')")"
out "withdraw: owner or factory (owner signature) only; no pause, delay, registry or agent check (AgentVault.withdraw)"
[ -z "$FAC" ] || out "factory $FAC uses registry $(rd "$FAC" 'registry()(address)')"
out ""
out "== registry $REG"
out "owner: $(rd "$REG" 'owner()(address)')"
out "timelock delay (adding assets, adapters, venues): $(dur "$(rd "$REG" 'delay()(uint64)')")"
out "delay bounds: $(dur "$(rd "$REG" 'MIN_DELAY()(uint64)')") to $(dur "$(rd "$REG" 'MAX_DELAY()(uint64)')")"
out "queued change expires after its eta plus: $(dur "$(rd "$REG" 'GRACE()(uint64)')")"
pde="$(rd "$REG" 'pendingDelayEta()(uint64)')"
if [ -n "$pde" ] && [ "$pde" != "0" ]; then
  out "pending delay change: $(dur "$(rd "$REG" 'pendingDelay()(uint64)')") at eta $(when "$pde")"
else out "pending delay change: none"; fi
# assets: the config's USDC plus every token in the listings file
TOKENS=""
CFG="$CONFIG_DIR/$CHAIN.json"; LST="$LISTINGS_DIR/$CHAIN.json"
[ ! -f "$CFG" ] || TOKENS="$TOKENS $(jget "$CFG" .usdc)"
[ ! -f "$LST" ] || TOKENS="$TOKENS $("$JQ" -r '.assets[]?.token // empty' "$LST" | tr '\n' ' ')"
[ -z "$(addr_of MockUSDC)" ] || TOKENS="$TOKENS $(addr_of MockUSDC)"
[ -z "$(addr_of MockWHYPE)" ] || TOKENS="$TOKENS $(addr_of MockWHYPE)"
SEEN=" "
for t in $TOKENS; do
  lt="$(lower "$t")"
  case "$SEEN" in *" $lt "*) continue ;; esac
  SEEN="$SEEN$lt "
  [ "$lt" != "$(lower "$ZERO")" ] || continue
  case "$lt" in 0x*) ;; *) continue ;; esac # local configs name mocks as "@MockUSDC"; their addresses come below
  a="$(fields "$(rd "$REG" 'asset(address)((bool,bool,uint8,address))' "$t")")"
  p="$(fields "$(rd "$REG" 'pendingAsset(address)((bool,bool,uint8,address),uint64)' "$t")")"
  sym="$(rd "$t" 'symbol()(string)' | tr -d '"')"
  if [ "$(nth "$a" 1)" = "true" ]; then
    if [ "$(nth "$a" 2)" = "true" ]; then price="fixed 1 USD"; else price="priced by $(nth "$a" 4)"; fi
    out "asset ${sym:-?} $t: listed, $(nth "$a" 3) decimals, $price"
  else out "asset ${sym:-?} $t: not listed"; fi
  pe="$(nth "$p" 5)"
  [ -z "$pe" ] || [ "$pe" = "0" ] || out "  pending listing: eta $(when "$pe")"
done
# adapters and venues: every contract in the deployments file asked both questions
for name in $("$JQ" -r '.addresses | keys[]' "$DEP"); do
  x="$(addr_of "$name")"
  ad="$(rd "$REG" 'isAdapter(address)(bool)' "$x")"; ade="$(rd "$REG" 'pendingAdapter(address)(uint64)' "$x")"
  ve="$(rd "$REG" 'isVenue(address)(bool)' "$x")"; vee="$(rd "$REG" 'pendingVenue(address)(uint64)' "$x")"
  [ "$ad" != "true" ] || out "adapter $name $x: listed"
  [ -z "$ade" ] || [ "$ade" = "0" ] || out "adapter $name $x: pending, eta $(when "$ade")"
  [ "$ve" != "true" ] || out "venue $name $x: listed"
  [ -z "$vee" ] || [ "$vee" = "0" ] || out "venue $name $x: pending, eta $(when "$vee")"
done
out ""
out "== subscription router $ROUTER"
out "owner: $(rd "$ROUTER" 'owner()(address)')"
out "paid in: $(rd "$ROUTER" 'usdc()(address)')"
t="$(rd "$ROUTER" 'TREASURY_BPS()(uint256)')"; pk="$(rd "$ROUTER" 'PERKS_BPS()(uint256)')"; b="$(rd "$ROUTER" 'BURN_BPS()(uint256)')"
out "split of every payment: treasury $(bps "$t"), perks $(bps "$pk"), burn $(bps "$b"), operations the rest"
out "payees: ops $(rd "$ROUTER" 'ops()(address)'), treasury $(rd "$ROUTER" 'treasury()(address)'), perks $(rd "$ROUTER" 'perks()(address)'), burn $(rd "$ROUTER" 'burn()(address)')"
out "price bound per period: $(usd6 "$(rd "$ROUTER" 'MAX_PRICE_USD6()(uint96)')"); period bounds $(dur "$(rd "$ROUTER" 'MIN_PERIOD()(uint32)')") to $(dur "$(rd "$ROUTER" 'MAX_PERIOD()(uint32)')"); at most $(rd "$ROUTER" 'MAX_PERIODS()(uint8)') periods per payment"
out "plan and payee changes wait: $(dur "$(rd "$ROUTER" 'DELAY()(uint64)')"), then expire after: $(dur "$(rd "$ROUTER" 'GRACE()(uint64)')")"
np=0
id=0
while [ $id -le 15 ]; do
  pl="$(fields "$(rd "$ROUTER" 'plans(uint8)(uint96,uint32,bool)' "$id")")"
  pp="$(fields "$(rd "$ROUTER" 'pendingPlan(uint8)((uint96,uint32,bool),uint64)' "$id")")"
  if [ -n "$(nth "$pl" 1)" ] && [ "$(nth "$pl" 1)" != "0" ]; then
    st="off sale"; [ "$(nth "$pl" 3)" != "true" ] || st="on sale"
    out "plan $id: $(usd6 "$(nth "$pl" 1)") per $(dur "$(nth "$pl" 2)"), $st"; np=$((np + 1))
  fi
  pe="$(nth "$pp" 4)"
  if [ -n "$pe" ] && [ "$pe" != "0" ]; then
    out "plan $id pending: $(usd6 "$(nth "$pp" 1)") per $(dur "$(nth "$pp" 2)"), eta $(when "$pe")"; np=$((np + 1))
  fi
  id=$((id + 1))
done
[ $np -gt 0 ] || out "plans: none set or pending (ids 0 to 15)"
ppe="$(nth "$(fields "$(rd "$ROUTER" 'pendingPayees()(address,address,address,address,uint64)')")" 5)"
[ -z "$ppe" ] || [ "$ppe" = "0" ] || out "pending payee change: eta $(when "$ppe")"
if [ -n "$BOARD" ]; then
  out ""
  out "== statement book $BOARD"
  out "reporter rotation delay bounds: $(dur "$(rd "$BOARD" 'MIN_ROTATION_DELAY()(uint64)')") to $(dur "$(rd "$BOARD" 'MAX_ROTATION_DELAY()(uint64)')")"
fi
for v in $VAULTS; do
  out ""
  out "== vault $v"
  pol="$(fields "$(rd "$v" 'policy()(address,uint64,uint64,uint64,uint16)')")"
  out "owner: $(rd "$v" 'owner()(address)')"
  out "agent key: $(nth "$pol" 1), live: $(rd "$v" 'agentLive()(bool)'), dead after $(when "$(nth "$pol" 2)")"
  out "day cap: $(usd6 "$(nth "$pol" 3)"); used in the window: $(usd6 "$(rd "$v" 'dayUsedUsd6()(uint256)')"); left: $(usd6 "$(rd "$v" 'headroomUsd6()(uint256)')")"
  out "per-trade cap: $(usd6 "$(nth "$pol" 4)")"
  out "slippage bound: $(bps "$(nth "$pol" 5)")"
done
out ""
MISS="$(wc -l < "$MISSF" | tr -d ' ')"
if [ "$MISS" != "0" ]; then out "reads that did not answer: $MISS (listed in $MISSF)"; exit 1; fi
out "all reads answered; report: $REPORT"
