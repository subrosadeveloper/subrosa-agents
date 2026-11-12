#!/bin/bash
# Rehearses every run-sheet action on a local chain 31337: build the Safe batch (safe-batch.sh), the Safe executes it
# (impersonated), apply.sh refuses before the eta and sends nothing, warp, apply.sh applies, then read-only checks and
# the pause ledger (a throwaway copy). Ends with "rehearsal PASS: N of N" or stops at the first failed check.
#   /bin/bash scripts/timelock/rehearse.sh             own anvil (chain 31337, free port), repo deploy + listing scripts
#   /bin/bash scripts/timelock/rehearse.sh --harness   the fork harness already running (scripts/fork/run.sh): a
#                                                      snapshot is taken first and reverted at the end
# Refuses any RPC that is not 127.0.0.1/localhost with chain id 31337. Stops only the anvil pid it started.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
ANVIL="$HOME/.foundry/bin/anvil"
FORK_OUT="${SUBROSA_FORK_OUT:-$ROOT/scripts/fork/out}"
MODE=own
case "${1:-}" in
  "") ;;
  --harness) MODE=harness ;;
  *) die "usage: rehearse.sh [--harness]" ;;
esac
need_tools
LOGD="$TL_OUT/rehearsal"
mkdir -p "$LOGD"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-rehearse.XXXXXX")"
export SUBROSA_TIMELOCK_OUT="$WORK/batches" SUBROSA_PAUSE_LEDGER="$WORK/PAUSE-LEDGER.md"
TL_OUT="$SUBROSA_TIMELOCK_OUT"
ANVIL_PID=""; SNAP=""; RPC=""
cleanup() {
  if [ -n "$SNAP" ] && [ -n "$RPC" ]; then "$CAST" rpc evm_revert "$SNAP" --rpc-url "$RPC" >/dev/null 2>&1 || true; fi
  if [ -n "$ANVIL_PID" ]; then kill "$ANVIL_PID" 2>/dev/null || true; wait "$ANVIL_PID" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

N=0
ok() { N=$((N + 1)); printf 'ok   %2d %s\n' "$N" "$*"; }
fail() { printf 'FAIL %s\n' "$*"; say "rehearsal FAILED after $N checks (logs: $LOGD)"; exit 1; }
need_31337() {
  is_local_rpc "$1" || die "refusing $1: the rehearsal only talks to a local anvil"
  [ "$("$CAST" chain-id --rpc-url "$1" 2>/dev/null)" = "31337" ] || die "refusing $1: chain id is not 31337"
}
impersonate() {
  "$CAST" rpc anvil_setBalance "$1" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null
  "$CAST" rpc anvil_impersonateAccount "$1" --rpc-url "$RPC" >/dev/null
}
new_actor() { local a; a="$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")"; impersonate "$a"; echo "$a"; }
warp() { "$CAST" rpc evm_increaseTime "$1" --rpc-url "$RPC" >/dev/null; "$CAST" rpc evm_mine --rpc-url "$RPC" >/dev/null; }
when_now() { date -u -r "$(chain_now)" '+%Y-%m-%dT%H:%MZ'; }
iso() { date -u -r "$1" '+%Y-%m-%dT%H:%MZ'; }

# batch <log> <action> [args]: run safe-batch.sh; BATCH_TXT = the calls file ("" when nothing to do)
batch() {
  local log="$LOGD/$1.log"; shift
  /bin/bash "$TL_DIR/safe-batch.sh" 31337 "$RPC" "$@" > "$log" 2>&1 || fail "safe-batch $*: $(tail -1 "$log")"
  BATCH_TXT="$(grep '^batch:' "$log" | awk '{print $2}' | sed 's/\.json$/.txt/')"
}
# safe_exec <from>: the Safe (impersonated) executes the calls of BATCH_TXT; TXH = the last tx hash
safe_exec() {
  local to data rest out
  [ -n "$BATCH_TXT" ] && [ -f "$BATCH_TXT" ] || fail "no batch to execute"
  impersonate "$1"
  while read -r to data rest; do
    out="$("$CAST" send --unlocked --from "$1" --rpc-url "$RPC" --json "$to" "$data" 2>&1)" || fail "Safe call reverted: $rest"
    [ "$(printf '%s' "$out" | "$JQ" -r .status)" = "0x1" ] || fail "Safe call failed: $rest"
    TXH="$(printf '%s' "$out" | "$JQ" -r .transactionHash)"
  done < "$BATCH_TXT"
}
# apply_expect <log> <wait|applied|nothing> <what> [arg]: apply.sh must print that outcome; wait/nothing send nothing
apply_expect() {
  local log="$LOGD/$1.log" want="$2" n0; shift 2
  n0="$("$CAST" nonce "$SENDER" --rpc-url "$RPC")"
  SUBROSA_SENDER="$SENDER" /bin/bash "$TL_DIR/apply.sh" 31337 "$RPC" "$@" > "$log" 2>&1 || fail "apply $*: $(tail -1 "$log")"
  case "$want" in
    wait) grep -q '^wait: .* is ready 20' "$log" || fail "apply $* should wait: $(tail -1 "$log")" ;;
    applied) grep -q '^applied: .*read-back ok' "$log" || fail "apply $* should apply: $(tail -1 "$log")" ;;
    nothing) grep -q '^nothing pending' "$log" || fail "apply $* should find nothing: $(tail -1 "$log")" ;;
  esac
  if [ "$want" != "applied" ]; then [ "$("$CAST" nonce "$SENDER" --rpc-url "$RPC")" = "$n0" ] || fail "apply $* sent a tx"; fi
}
ledger() { /bin/bash "$TL_DIR/ledger.sh" append chain=31337 "$@" >> "$LOGD/ledger.log" 2>&1 || fail "ledger refused: $(tail -1 "$LOGD/ledger.log")"; }
eq() { [ "$(lower "$1")" = "$(lower "$2")" ] || fail "$3: got $1, want $2"; }

# ───────────── target chain ─────────────
if [ "$MODE" = "harness" ]; then
  [ -f "$FORK_OUT/anvil.pid" ] && kill -0 "$(cat "$FORK_OUT/anvil.pid")" 2>/dev/null || die "no fork harness running (start it: /bin/bash scripts/fork/run.sh)"
  RPC="$(cat "$FORK_OUT/anvil.rpc")"; need_31337 "$RPC"
  SAFE="$(grep '^SAFE=' "$FORK_OUT/env.sh" | cut -d= -f2)"
  export SUBROSA_CONFIG_DIR="$FORK_OUT/config" SUBROSA_LISTINGS_DIR="$FORK_OUT/listings" SUBROSA_DEPLOYMENTS_DIR="$FORK_OUT/deployments"
  CONFIG_DIR="$SUBROSA_CONFIG_DIR"; LISTINGS_DIR="$SUBROSA_LISTINGS_DIR"; DEPLOY_DIR="$SUBROSA_DEPLOYMENTS_DIR"
  SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"
  ok "fork harness $RPC (chain 31337, 4663 state), snapshot $SNAP taken; it is reverted at the end"
else
  export SUBROSA_DEPLOYMENTS_DIR="$WORK/deployments" SUBROSA_OUT_DIR="$WORK/deploy-out"
  DEPLOY_DIR="$SUBROSA_DEPLOYMENTS_DIR"; OUT_DIR="$SUBROSA_OUT_DIR"
  mkdir -p "$DEPLOY_DIR" "$OUT_DIR"
  port=""; t=0
  while [ $t -lt 50 ]; do
    p=$(( (RANDOM % 20000) + 30000 ))
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then port="$p"; break; fi
    t=$((t + 1))
  done
  [ -n "$port" ] || die "no free port"
  "$ANVIL" --port "$port" --chain-id 31337 > "$LOGD/anvil.log" 2>&1 &
  ANVIL_PID=$!
  RPC="http://127.0.0.1:$port"; i=0
  while ! "$CAST" chain-id --rpc-url "$RPC" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -lt 120 ] || die "anvil did not start (see $LOGD/anvil.log)"; sleep 0.5
  done
  need_31337 "$RPC"
  SAFE="$(jget "$CONFIG_DIR/31337.json" .safe)"
  /bin/bash "$ROOT/scripts/deploy/deploy.sh" 31337 "$RPC" > "$LOGD/deploy.log" 2>&1 || fail "deploy.sh: $(tail -1 "$LOGD/deploy.log")"
  /bin/bash "$ROOT/scripts/deploy/queue-listings.sh" 31337 "$RPC" > "$LOGD/queue-listings.log" 2>&1 || fail "queue-listings.sh"
  BATCH_TXT="$OUT_DIR/31337/queue-calls.txt"; safe_exec "$SAFE"
  warp 172800
  /bin/bash "$ROOT/scripts/deploy/apply-listings.sh" 31337 "$RPC" > "$LOGD/apply-listings.log" 2>&1 || fail "apply-listings.sh"
  ok "own node $RPC (anvil-pid $ANVIL_PID, chain 31337): deployed and listed with the repo scripts"
fi
CHAIN=31337
REG="$(need_live AgentRegistry)"; ROUTER="$(need_live SubscriptionRouter)"; BOARD="$(need_live ReceiptBoard)"
V4="$(deployed_addr 31337 UniswapV4Adapter)"; LGW="$(deployed_addr 31337 LighterGateway)"
SENDER="$(new_actor)"
BOOK_SAFE="$SAFE"                                  # the receipt book's admin is fixed at openBook
SAFE="$(rd "$REG" 'owner()(address)')"            # the harness hands ownership on; sign as whoever owns it now
RSAFE="$(rd "$ROUTER" 'owner()(address)')"
DELAY="$(rd "$REG" 'delay()(uint64)')"
ensure_live() { # ensure_live <adapter|venue> <Name>: the rehearsal starts from a live item (queue, warp, apply if not)
  local a; a="$(deployed_addr 31337 "$2")"
  [ "$(reg_live "$1" "$a")" = "true" ] && return 0
  if [ "$(reg_eta "$1" "$a")" = "0" ]; then batch "pre-$2" "queue-$1" "$2"; safe_exec "$SAFE"; fi
  warp "$DELAY"; apply_expect "pre-apply-$2" applied "$1" "$2"
}
ensure_live adapter UniswapV4Adapter
ensure_live venue LighterGateway
D2=$((DELAY + 86400)); [ "$D2" -le 2592000 ] || D2=86400
ok "start state: registry owner $SAFE, router owner $RSAFE, V4 adapter and LighterGateway live, registry delay $DELAY s"

# ───────────── 1. registry adapter: pause (instant), queue reopen, early apply refused, warp, apply, verify ─────────────
batch a1 remove-adapter UniswapV4Adapter; safe_exec "$SAFE"
eq "$(rd "$REG" 'isAdapter(address)(bool)' "$V4")" false "after remove-adapter"
ledger when="$(when_now)" contract=AgentRegistry lever=adapter target="$V4" action=pause tx="$TXH" by=safe why="rehearsal: adapter paused"
ok "PAUSE removeAdapter(V4) by the Safe: isAdapter false at once; ledger row 'pause'"
batch a2 queue-adapter UniswapV4Adapter; safe_exec "$SAFE"
ETA="$(rd "$REG" 'pendingAdapter(address)(uint64)' "$V4")"
[ "$ETA" = "$(( $(chain_now) + DELAY ))" ] || [ "$ETA" -gt "$(chain_now)" ] || fail "pendingAdapter eta $ETA"
ledger when="$(when_now)" contract=AgentRegistry lever=adapter target="$V4" action=unpause-queued tx="$TXH" ready="$(iso "$ETA")" by=safe why="rehearsal: reopen queued"
ok "QUEUE queueAdapter(V4): pendingAdapter eta $(utc "$ETA"); ledger row 'unpause-queued'"
apply_expect a3 wait adapter UniswapV4Adapter
warp $((DELAY - 120)); apply_expect a4 wait adapter UniswapV4Adapter
ok "APPLY before the eta (at +0 and at eta-120 s): 'wait', ready time printed, 0 transactions"
warp 120; apply_expect a5 applied adapter UniswapV4Adapter
eq "$(rd "$REG" 'isAdapter(address)(bool)' "$V4")" true "after apply"
eq "$(rd "$REG" 'pendingAdapter(address)(uint64)' "$V4")" 0 "pending cleared"
TXA="$(grep '^applied:' "$LOGD/a5.log" | sed 's/.* in tx \(0x[0-9a-f]*\).*/\1/')"
ledger when="$(when_now)" contract=AgentRegistry lever=adapter target="$V4" action=unpause tx="$TXA" by=anyone why="rehearsal: reopened"
ok "APPLY at the eta by an outside key: isAdapter true, pending 0; ledger row 'unpause'"
apply_expect a6 nothing adapter UniswapV4Adapter
batch a7 queue-adapter UniswapV4Adapter; grep -q '^nothing to do: adapter UniswapV4Adapter is already live' "$LOGD/a7.log" || fail "re-queue not a no-op"
ok "RE-RUN: apply says 'nothing pending', safe-batch says 'already live' and writes no batch"

# ───────────── 2. registry venue: pause, queue, cancel, queue again, apply ─────────────
batch v1 remove-venue LighterGateway; safe_exec "$SAFE"
eq "$(rd "$REG" 'isVenue(address)(bool)' "$LGW")" false "after remove-venue"
ledger when="$(when_now)" contract=AgentRegistry lever=venue target="$LGW" action=pause tx="$TXH" by=safe why="rehearsal: venue paused"
batch v2 queue-venue LighterGateway; safe_exec "$SAFE"
ledger when="$(when_now)" contract=AgentRegistry lever=venue target="$LGW" action=unpause-queued tx="$TXH" ready="$(iso "$(rd "$REG" 'pendingVenue(address)(uint64)' "$LGW")")" by=safe why="rehearsal: venue reopen queued"
batch v3 cancel-venue LighterGateway; safe_exec "$SAFE"
eq "$(rd "$REG" 'pendingVenue(address)(uint64)' "$LGW")" 0 "after cancel-venue"
ledger when="$(when_now)" contract=AgentRegistry lever=venue target="$LGW" action=unpause-cancelled tx="$TXH" by=safe why="rehearsal: reopen cancelled"
warp "$DELAY"; apply_expect v4 nothing venue LighterGateway
ok "CANCEL a queued venue: pendingVenue 0, apply after the delay finds nothing, venue stays off"
batch v5 queue-venue LighterGateway; safe_exec "$SAFE"
ledger when="$(when_now)" contract=AgentRegistry lever=venue target="$LGW" action=unpause-queued tx="$TXH" ready="$(iso "$(rd "$REG" 'pendingVenue(address)(uint64)' "$LGW")")" by=safe why="rehearsal: venue reopen queued again"
warp "$DELAY"; apply_expect v6 applied venue LighterGateway
eq "$(rd "$REG" 'isVenue(address)(bool)' "$LGW")" true "venue after apply"
ledger when="$(when_now)" contract=AgentRegistry lever=venue target="$LGW" action=unpause tx="$(grep '^applied:' "$LOGD/v6.log" | sed 's/.* in tx \(0x[0-9a-f]*\).*/\1/')" by=anyone why="rehearsal: venue reopened"
ok "QUEUE again, warp, APPLY: isVenue true; ledger rows pause, queued, cancelled, queued, unpause"
batch v7 cancel-adapter UniswapV4Adapter; grep -q 'nothing to do' "$LOGD/v7.log" || fail "cancel on a live adapter with nothing pending must be a no-op"
ok "cancel-adapter on a live adapter with nothing pending: refused as 'nothing to do' (it would remove the live adapter)"

# ───────────── 3. registry delay: queue a change, apply; queue back, cancel; queue back, apply ─────────────
batch d1 queue-delay "$D2"; safe_exec "$SAFE"
apply_expect d2 wait delay
warp "$DELAY"; apply_expect d3 applied delay
eq "$(rd "$REG" 'delay()(uint64)')" "$D2" "delay after apply"
batch d4 queue-delay "$DELAY"; safe_exec "$SAFE"
batch d5 cancel-delay; safe_exec "$SAFE"
eq "$(rd "$REG" 'pendingDelayEta()(uint64)')" 0 "after cancel-delay"
batch d6 queue-delay "$DELAY"; safe_exec "$SAFE"
if [ "$D2" -gt "$DELAY" ]; then warp "$DELAY"; apply_expect d7 wait delay; warp $((D2 - DELAY)); else warp "$D2"; fi
apply_expect d8 applied delay
eq "$(rd "$REG" 'delay()(uint64)')" "$DELAY" "delay restored"
ok "DELAY: queue $D2 s, apply; queue back, cancel; queue back waits the CURRENT $D2 s, then apply ($DELAY s again)"

# ───────────── 4. router: plan queue/apply, deactivate (pause), reopen with cancel, payees ─────────────
batch p1 queue-plan 7 5000000 2592000; safe_exec "$RSAFE"
apply_expect p2 wait plan 7
warp 172800; apply_expect p3 applied plan 7
eq "$(plan_active 7)" true "plan 7 active"
batch p4 deactivate-plan 7; safe_exec "$RSAFE"
eq "$(plan_active 7)" false "plan 7 after deactivate"
ledger when="$(when_now)" contract=SubscriptionRouter lever=plan target=7 action=pause tx="$TXH" by=safe why="rehearsal: plan off sale"
batch p5 queue-plan 7 5000000 2592000; safe_exec "$RSAFE"
ledger when="$(when_now)" contract=SubscriptionRouter lever=plan target=7 action=unpause-queued tx="$TXH" ready="$(iso "$(plan_eta 7)")" by=safe why="rehearsal: plan reopen queued"
batch p6 cancel-plan 7; safe_exec "$RSAFE"
eq "$(plan_eta 7)" 0 "plan 7 after cancel"
ledger when="$(when_now)" contract=SubscriptionRouter lever=plan target=7 action=unpause-cancelled tx="$TXH" by=safe why="rehearsal: plan reopen cancelled"
batch p7 queue-plan 7 6000000 2592000; safe_exec "$RSAFE"
ledger when="$(when_now)" contract=SubscriptionRouter lever=plan target=7 action=unpause-queued tx="$TXH" ready="$(iso "$(plan_eta 7)")" by=safe why="rehearsal: plan reopen at 6 USDG"
warp 172800; apply_expect p8 applied plan 7
eq "$("$CAST" call "$ROUTER" 'plans(uint8)(uint96,uint32,bool)' 7 --rpc-url "$RPC" | sed -n 1p | awk '{print $1}')" 6000000 "plan 7 price"
ledger when="$(when_now)" contract=SubscriptionRouter lever=plan target=7 action=unpause tx="$(grep '^applied:' "$LOGD/p8.log" | sed 's/.* in tx \(0x[0-9a-f]*\).*/\1/')" by=anyone why="rehearsal: plan back on sale"
ok "PLAN: queue, wait, apply; deactivate at once; reopen queued, cancelled, queued at a new price, applied after 2 days"
P1="$(new_actor)"; P2="$(new_actor)"; P3="$(new_actor)"; P4="$(new_actor)"
OLD_OPS="$(rd "$ROUTER" 'ops()(address)')"
batch y1 queue-payees "$P1" "$P2" "$P3" "$P4"; safe_exec "$RSAFE"
batch y2 cancel-payees; safe_exec "$RSAFE"
eq "$(payees_eta)" 0 "payees after cancel"
eq "$(rd "$ROUTER" 'ops()(address)')" "$OLD_OPS" "ops unchanged by a cancelled change"
batch y3 queue-payees "$P1" "$P2" "$P3" "$P4"; safe_exec "$RSAFE"
apply_expect y4 wait payees
warp 172800; apply_expect y5 applied payees
eq "$(rd "$ROUTER" 'burn()(address)')" "$P4" "burn payee"
ok "PAYEES: queue, cancel (ops unchanged), queue, early apply waits, apply after 2 days (all four payees moved)"

# ───────────── 5. receipt book reporter rotation ─────────────
SALT="$(jget "$LISTINGS_DIR/31337.json" .book.salt)"
NEWREP="$(new_actor)"
batch r1 queue-rotation "$SALT" "$NEWREP" "$(openssl rand -hex 32)"; safe_exec "$BOOK_SAFE"
apply_expect r2 wait rotation "$SALT"
BID="$(book_id "$BOOK_SAFE" "$SALT")"
warp "$("$CAST" call "$BOARD" 'books(bytes32)(address,address,bytes32,uint64,uint64)' "$BID" --rpc-url "$RPC" | sed -n 5p | awk '{print $1}')"
apply_expect r3 applied rotation "$SALT"
ok "ROTATION: queueRotation by the Safe, early apply waits, apply after the book's rotationDelay: reporter = new key"

# ───────────── 6. two-step ownership: hand the router to a new Safe, then back ─────────────
NEWSAFE="$(new_actor)"
batch o1 transfer-ownership SubscriptionRouter "$NEWSAFE"; safe_exec "$RSAFE"
eq "$(rd "$ROUTER" 'owner()(address)')" "$RSAFE" "owner unchanged until accept"
batch o2 accept-ownership SubscriptionRouter; safe_exec "$NEWSAFE"
eq "$(rd "$ROUTER" 'owner()(address)')" "$NEWSAFE" "owner after accept"
batch o3 transfer-ownership SubscriptionRouter "$RSAFE"; safe_exec "$NEWSAFE"
batch o4 accept-ownership SubscriptionRouter; safe_exec "$RSAFE"
eq "$(rd "$ROUTER" 'owner()(address)')" "$RSAFE" "owner restored"
eq "$(rd "$ROUTER" 'pendingOwner()(address)')" "$ZERO" "pendingOwner cleared"
ok "OWNERSHIP: transfer leaves the owner unchanged, accept from the new Safe moves it; handed back the same way"

# ───────────── 7. end state ─────────────
/bin/bash "$TL_DIR/status.sh" 31337 "$RPC" > "$LOGD/status.log" 2>&1 || fail "status.sh: $(tail -1 "$LOGD/status.log")"
grep -q '^pending none$' "$LOGD/status.log" || fail "status shows pending items: $(grep '^pending' "$LOGD/status.log")"
grep -q '^registry.isAdapter.UniswapV4Adapter true$' "$LOGD/status.log" || fail "status: V4 adapter"
ok "status.sh (read-only): nothing pending, V4 adapter live"
/bin/bash "$TL_DIR/ledger.sh" check > "$LOGD/ledger-check.log" 2>&1 || fail "ledger check: $(cat "$LOGD/ledger-check.log")"
/bin/bash "$TL_DIR/ledger.sh" open > "$LOGD/ledger-open.log" 2>&1
grep -q '^nothing paused$' "$LOGD/ledger-open.log" || fail "ledger shows open pauses: $(cat "$LOGD/ledger-open.log")"
cp "$SUBROSA_PAUSE_LEDGER" "$LOGD/PAUSE-LEDGER.rehearsal.md"
ok "pause ledger: $(grep -c '^| 20' "$SUBROSA_PAUSE_LEDGER") rows, hash chain intact, nothing left paused"
say "rehearsal PASS: $N of $N ($MODE mode, logs in $LOGD)"
