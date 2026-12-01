#!/bin/bash
# Rehearses every run-sheet action on a local chain (31337, or an Elysium fork with --chain 99901): build the Safe batch (safe-batch.sh), the Safe executes it
# (impersonated), apply.sh refuses before the eta and sends nothing, warp, apply.sh applies, then read-only checks and
# the pause ledger (a throwaway copy). Ends with "rehearsal PASS: N of N" or stops at the first failed check.
#   /bin/bash app/scripts/timelock/rehearse.sh             own anvil (chain 31337, free port), repo deploy + listing scripts
#   /bin/bash app/scripts/timelock/rehearse.sh --harness   the fork harness already running (app/scripts/fork/run.sh): a
#                                                      snapshot is taken first and reverted at the end
#   /bin/bash app/scripts/timelock/rehearse.sh --chain 99901
#                                                      own anvil forked from Elysium mainnet (ELYSIUM_RPC_URL or the
#                                                      public RPC; read-only), so the chain id is 99901: deployed with
#                                                      the 99901 config (a throwaway copy with test owners) and the W1
#                                                      listings. The adapter section is replaced by a check that W1
#                                                      refuses an adapter (D45); USDC (fixed 1 USD) is the asset lever.
# Refuses any RPC that is not 127.0.0.1/localhost with the expected chain id (31337, or 99901 in --chain 99901).
# Stops only the anvil pid it started.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
ANVIL="$HOME/.foundry/bin/anvil"
FORK_OUT="${SUBROSA_FORK_OUT:-$ROOT/app/scripts/fork/out}"
MODE=own; CHAIN=31337
case "${1:-}" in
  "") ;;
  --harness) MODE=harness ;;
  --chain) [ "${2:-}" = "99901" ] || die "usage: rehearse.sh [--harness | --chain 99901]"; MODE=elysium; CHAIN=99901 ;;
  *) die "usage: rehearse.sh [--harness | --chain 99901]" ;;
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
need_chain() {
  is_local_rpc "$1" || die "refusing $1: the rehearsal only talks to a local anvil"
  [ "$("$CAST" chain-id --rpc-url "$1" 2>/dev/null)" = "$CHAIN" ] || die "refusing $1: chain id is not $CHAIN"
}
# arm: on 99901 the deploy and timelock scripts broadcast only with SUBROSA_ARM and the chain id typed again (stdin);
# the RPC is checked local first (need_chain), and every sender is an unlocked throwaway address on the local anvil
arm() { if [ "$CHAIN" = "31337" ]; then "$@" < /dev/null; else echo "$CHAIN" | SUBROSA_ARM="$CHAIN" "$@"; fi; }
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
  /bin/bash "$TL_DIR/safe-batch.sh" "$CHAIN" "$RPC" "$@" > "$log" 2>&1 || fail "safe-batch $*: $(tail -1 "$log")"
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
  SUBROSA_SENDER="$SENDER" arm /bin/bash "$TL_DIR/apply.sh" "$CHAIN" "$RPC" "$@" > "$log" 2>&1 || fail "apply $*: $(tail -1 "$log")"
  # 99901: the confirmation prompt (stderr, no newline) shares the log line with the outcome; drop it
  sed 's/^Broadcast to Elysium MAINNET (99901)\. Type the chain id again to continue: //' "$log" > "$log.tmp" && mv "$log.tmp" "$log"
  case "$want" in
    wait) grep -q '^wait: .* is ready 20' "$log" || fail "apply $* should wait: $(tail -1 "$log")" ;;
    applied) grep -q '^applied: .*read-back ok' "$log" || fail "apply $* should apply: $(tail -1 "$log")" ;;
    nothing) grep -q '^nothing pending' "$log" || fail "apply $* should find nothing: $(tail -1 "$log")" ;;
  esac
  if [ "$want" != "applied" ]; then [ "$("$CAST" nonce "$SENDER" --rpc-url "$RPC")" = "$n0" ] || fail "apply $* sent a tx"; fi
}
ledger() { /bin/bash "$TL_DIR/ledger.sh" append chain="$CHAIN" "$@" >> "$LOGD/ledger.log" 2>&1 || fail "ledger refused: $(tail -1 "$LOGD/ledger.log")"; }
eq() { [ "$(lower "$1")" = "$(lower "$2")" ] || fail "$3: got $1, want $2"; }

# ───────────── target chain ─────────────
if [ "$MODE" = "harness" ]; then
  [ -f "$FORK_OUT/anvil.pid" ] && kill -0 "$(cat "$FORK_OUT/anvil.pid")" 2>/dev/null || die "no fork harness running (start it: /bin/bash app/scripts/fork/run.sh)"
  RPC="$(cat "$FORK_OUT/anvil.rpc")"; need_chain "$RPC"
  SAFE="$(grep '^SAFE=' "$FORK_OUT/env.sh" | cut -d= -f2)"
  export SUBROSA_CONFIG_DIR="$FORK_OUT/config" SUBROSA_LISTINGS_DIR="$FORK_OUT/listings" SUBROSA_DEPLOYMENTS_DIR="$FORK_OUT/deployments"
  CONFIG_DIR="$SUBROSA_CONFIG_DIR"; LISTINGS_DIR="$SUBROSA_LISTINGS_DIR"; DEPLOY_DIR="$SUBROSA_DEPLOYMENTS_DIR"
  SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"
  ok "fork harness $RPC (chain 31337, Elysium state), snapshot $SNAP taken; it is reverted at the end"
else
  export SUBROSA_DEPLOYMENTS_DIR="$WORK/deployments" SUBROSA_OUT_DIR="$WORK/deploy-out"
  DEPLOY_DIR="$SUBROSA_DEPLOYMENTS_DIR"; OUT_DIR="$SUBROSA_OUT_DIR"
  mkdir -p "$DEPLOY_DIR" "$OUT_DIR"
  # SUBROSA_TEST_PORTS="LO HI": take the port from that range (parallel agents on one machine keep apart)
  plo=30000; pn=20000
  if [ -n "${SUBROSA_TEST_PORTS:-}" ]; then plo="${SUBROSA_TEST_PORTS% *}"; pn=$(( ${SUBROSA_TEST_PORTS#* } - plo + 1 )); fi
  port=""; t=0
  while [ $t -lt 50 ]; do
    p=$(( (RANDOM % pn) + plo ))
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then port="$p"; break; fi
    t=$((t + 1))
  done
  [ -n "$port" ] || die "no free port"
  if [ "$MODE" = "elysium" ]; then
    # cancun: without it the fork's first eth_call fails with "Excess blob gas not set" (Elysium blocks)
    "$ANVIL" --port "$port" --fork-url "${ELYSIUM_RPC_URL:-https://rpc.elysium.kinetiq.xyz}" --hardfork cancun --accounts 1 \
      --compute-units-per-second 30 --retries 20 > "$LOGD/anvil.log" 2>&1 &
  else
    "$ANVIL" --port "$port" --chain-id 31337 > "$LOGD/anvil.log" 2>&1 &
  fi
  ANVIL_PID=$!
  RPC="http://127.0.0.1:$port"; i=0
  while ! "$CAST" chain-id --rpc-url "$RPC" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -lt 120 ] || die "anvil did not start (see $LOGD/anvil.log)"; sleep 0.5
  done
  need_chain "$RPC"
  if [ "$MODE" = "elysium" ]; then
    # a throwaway copy of the 99901 config and listings: test owners (fresh addresses, the Safe impersonated) and, for
    # the rotation lever, the local receipt book entry (the committed 99901 listings open no book yet)
    export SUBROSA_CONFIG_DIR="$WORK/config" SUBROSA_LISTINGS_DIR="$WORK/listings"
    CONFIG_DIR="$SUBROSA_CONFIG_DIR"; LISTINGS_DIR="$SUBROSA_LISTINGS_DIR"
    mkdir -p "$CONFIG_DIR" "$LISTINGS_DIR"
    # a real Safe 1.4.1 proxy (2 of the config's safeOwners, the 1.4.1 fallback handler) made through the configured
    # ProxyFactory on the fork, so deploy.sh's Safe checks (codehash, singleton, no module or guard, threshold, signer
    # set) run as they will on the real chain. Its calls here are impersonated, so no signer key is used.
    C99="$ROOT/contracts/script/config/99901.json"; DEP="$(new_actor)"; S_MAKER="$(new_actor)"
    S_OWN="$("$JQ" -r '.safeOwners | join(",")' "$C99")"
    S_INIT="$("$CAST" calldata 'setup(address[],uint256,address,bytes,address,address,uint256,address)' "[$S_OWN]" \
      "$("$JQ" -r .safeThreshold "$C99")" "$ZERO" 0x 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99 "$ZERO" 0 "$ZERO")"
    S_ARGS="$("$JQ" -r .safeSingletonL2 "$C99") $S_INIT $((RANDOM * 32768 + RANDOM))"
    S_FAC="$("$JQ" -r .safeProxyFactory "$C99")"
    # shellcheck disable=SC2086 # three plain words: singleton, init data, salt
    SAFE="$("$CAST" call "$S_FAC" 'createProxyWithNonce(address,bytes,uint256)(address)' $S_ARGS --from "$S_MAKER" --rpc-url "$RPC")" || fail "Safe address"
    # shellcheck disable=SC2086
    "$CAST" send --unlocked --from "$S_MAKER" --rpc-url "$RPC" "$S_FAC" 'createProxyWithNonce(address,bytes,uint256)' $S_ARGS >/dev/null || fail "Safe creation"
    [ "$("$CAST" codesize "$SAFE" --rpc-url "$RPC")" != 0 ] || fail "no Safe code at $SAFE"
    impersonate "$SAFE"
    "$JQ" --arg s "$SAFE" --arg o "$(new_actor)" --arg t "$(new_actor)" --arg p "$(new_actor)" \
      '.safe=$s | .payees={ops:$o,treasury:$t,perks:$p,burn:.payees.burn}' \
      "$ROOT/contracts/script/config/99901.json" > "$CONFIG_DIR/99901.json"
    "$JQ" --slurpfile l "$ROOT/contracts/script/listings/31337.json" '.book=$l[0].book | .weeklyBook=$l[0].weeklyBook' \
      "$ROOT/contracts/script/listings/99901.json" > "$LISTINGS_DIR/99901.json"
    SUBROSA_ALLOW_DIRTY=1 SUBROSA_SENDER="$DEP" arm /bin/bash "$ROOT/app/scripts/deploy/deploy.sh" 99901 "$RPC" > "$LOGD/deploy.log" 2>&1 \
      || fail "deploy.sh 99901: $(tail -1 "$LOGD/deploy.log")"
    grep -qF "safe: $SAFE is a Safe, 2 of 3 signers" "$LOGD/deploy.log" || fail "deploy.sh 99901 did not run its Safe checks"
    ok "owner Safe $SAFE is a real Safe 1.4.1 on the fork; deploy.sh checked it (2 of 3 signers, no module, no guard)"
  else
    SAFE="$(jget "$CONFIG_DIR/31337.json" .safe)"
    /bin/bash "$ROOT/app/scripts/deploy/deploy.sh" 31337 "$RPC" > "$LOGD/deploy.log" 2>&1 || fail "deploy.sh: $(tail -1 "$LOGD/deploy.log")"
  fi
  /bin/bash "$ROOT/app/scripts/deploy/queue-listings.sh" "$CHAIN" "$RPC" > "$LOGD/queue-listings.log" 2>&1 || fail "queue-listings.sh: $(tail -1 "$LOGD/queue-listings.log")"
  BATCH_TXT="$OUT_DIR/$CHAIN/queue-calls.txt"; safe_exec "$SAFE"
  warp 172800
  SUBROSA_SENDER="${DEP:-}" arm /bin/bash "$ROOT/app/scripts/deploy/apply-listings.sh" "$CHAIN" "$RPC" > "$LOGD/apply-listings.log" 2>&1 || fail "apply-listings.sh: $(tail -1 "$LOGD/apply-listings.log")"
  ok "own node $RPC (anvil-pid $ANVIL_PID, chain $CHAIN): deployed and listed with the repo scripts"
  # D79: the weekly book is opened by the same post-deploy Safe batch; book-env.sh turns the deploy record and the
  # chain into the statements keys, so the weekly job starts by itself (no owner step after the batch)
  grep -q "openBook subrosa-weekly-v1" "$OUT_DIR/$CHAIN/queue-calls.txt" 2>/dev/null || grep -q "subrosa-weekly-v1" "$LOGD/queue-listings.log" || fail "the Safe batch has no weekly openBook"
  /bin/bash "$ROOT/app/scripts/deploy/book-env.sh" "$CHAIN" "$RPC" > "$LOGD/book-env.log" 2>&1 || fail "book-env.sh: $(tail -1 "$LOGD/book-env.log")"
  BENV="$DEPLOY_DIR/$CHAIN.books.env"
  WID="$("$CAST" call "$(deployed_addr "$CHAIN" ReceiptBoard)" 'bookId(address,bytes32)(bytes32)' "$SAFE" "$("$CAST" keccak subrosa-weekly-v1)" --rpc-url "$RPC")"
  grep -qx "STATEMENTS_WEEKLY_BOOK_ID=$WID" "$BENV" || fail "books.env has no weekly id $WID"
  grep -qx "STATEMENTS_WEEKLY_BOOK_OPENED=[0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}" "$BENV" || fail "books.env has no weekly opened day"
  grep -q "^STATEMENTS_BOOK_ID=" "$BENV" || fail "books.env has no daily id"
  [ "$(grep '^STATEMENTS_BOOK_ID=' "$BENV" | cut -d= -f2)" != "$WID" ] || fail "weekly and daily book ids are the same"
  ok "WEEKLY BOOK (D79): openBook in the post-deploy Safe batch; book-env.sh wrote STATEMENTS_WEEKLY_BOOK_ID $WID and its opened day"
fi
REG="$(need_live AgentRegistry)"; ROUTER="$(need_live SubscriptionRouter)"; BOARD="$(need_live ReceiptBoard)"
if [ "$CHAIN" = "31337" ]; then V4="$(deployed_addr 31337 UniswapV4Adapter)"; WHYPE="$(deployed_addr 31337 MockWHYPE)"
else W1USDC="$(jget "$CONFIG_DIR/$CHAIN.json" .usdc)"; fi
SENDER="$(new_actor)"
BOOK_SAFE="$SAFE"                                  # the receipt book's admin is fixed at openBook
SAFE="$(rd "$REG" 'owner()(address)')"            # the harness hands ownership on; sign as whoever owns it now
RSAFE="$(rd "$ROUTER" 'owner()(address)')"
DELAY="$(rd "$REG" 'delay()(uint64)')"
ensure_live() { # ensure_live adapter <Name>: the rehearsal starts from a live item (queue, warp, apply if not)
  local a; a="$(deployed_addr "$CHAIN" "$2")"
  [ "$(reg_live "$1" "$a")" = "true" ] && return 0
  if [ "$(reg_eta "$1" "$a")" = "0" ]; then batch "pre-$2" "queue-$1" "$2"; safe_exec "$SAFE"; fi
  warp "$DELAY"; apply_expect "pre-apply-$2" applied "$1" "$2"
}
D2=$((DELAY + 86400)); [ "$D2" -le 2592000 ] || D2=86400
if [ "$CHAIN" = "31337" ]; then
ensure_live adapter UniswapV4Adapter
ok "start state: registry owner $SAFE, router owner $RSAFE, V4 adapter and WHYPE live, registry delay $DELAY s"
else
eq "$(reg_live asset "$W1USDC")" true "W1 USDC listed at the start"
ok "start state: registry owner $SAFE, router owner $RSAFE, W1 USDC (fixed 1 USD) listed, no adapter, registry delay $DELAY s"
fi

# ───────────── 1. registry adapter: pause (instant), queue reopen, early apply refused, warp, apply, verify ─────────────
if [ "$CHAIN" = "31337" ]; then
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
else
# W1 on Elysium lists no adapter (D45): the adapter levers are not rehearsed; safe-batch refuses to queue one
if /bin/bash "$TL_DIR/safe-batch.sh" "$CHAIN" "$RPC" queue-adapter UniswapV4Adapter > "$LOGD/a0.log" 2>&1; then fail "safe-batch queued an adapter on $CHAIN"; fi
grep -q 'no adapter is queued on Elysium in W1' "$LOGD/a0.log" || fail "adapter refusal: $(tail -1 "$LOGD/a0.log")"
eq "$(rd "$REG" 'isAdapter(address)(bool)' "$(deployed_addr "$CHAIN" UniswapV4Adapter)")" false "V4 adapter on $CHAIN"
ok "ADAPTER (W1, D45): safe-batch refuses queue-adapter on $CHAIN; the deployed V4 adapter is not listed"
fi

# ───────────── 2. registry asset: pause (instant delist); no venue lever since D48 ─────────────
if [ "$CHAIN" = "31337" ]; then
eq "$(reg_live asset "$WHYPE")" true "WHYPE listed before the pause"
batch v1 delist-asset MockWHYPE; safe_exec "$SAFE"
eq "$(reg_live asset "$WHYPE")" false "after delist-asset"
ledger when="$(when_now)" contract=AgentRegistry lever=asset target="$WHYPE" action=pause tx="$TXH" by=safe why="rehearsal: asset paused"
ok "PAUSE delistAsset(WHYPE) by the Safe: unlisted at once; ledger row 'pause'"
WSRC="$(deployed_addr 31337 MockWHYPESource)"
impersonate "$SAFE"
out="$("$CAST" send --unlocked --from "$SAFE" --rpc-url "$RPC" --json "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$WHYPE" "(true,false,18,$WSRC)" 2>&1)" || fail "re-queue WHYPE"
TXH="$(printf '%s' "$out" | "$JQ" -r .transactionHash)"
ledger when="$(when_now)" contract=AgentRegistry lever=asset target="$WHYPE" action=unpause-queued tx="$TXH" ready="$(iso "$(reg_eta asset "$WHYPE")")" by=safe why="rehearsal: asset relist queued"
apply_expect v2 wait asset MockWHYPE
warp "$DELAY"; "$CAST" send --unlocked --from "$SAFE" --rpc-url "$RPC" "$WSRC" 'pushNow(int256)' 2500000000 >/dev/null || fail "fresh WHYPE price"
apply_expect v3 applied asset MockWHYPE
eq "$(reg_live asset "$WHYPE")" true "WHYPE after apply"
ledger when="$(when_now)" contract=AgentRegistry lever=asset target="$WHYPE" action=unpause tx="$(grep '^applied:' "$LOGD/v3.log" | sed 's/.* in tx \(0x[0-9a-f]*\).*/\1/')" by=anyone why="rehearsal: asset relisted"
ok "RELIST: queueAsset by the Safe, apply.sh waits, then applies after the delay; ledger rows queued, unpause"
else
# W1: the one listed asset is USDC at a fixed 1 USD (no price source, so no fresh price is needed to relist)
batch v1 delist-asset "$W1USDC"; safe_exec "$SAFE"
eq "$(reg_live asset "$W1USDC")" false "after delist-asset"
ledger when="$(when_now)" contract=AgentRegistry lever=asset target="$W1USDC" action=pause tx="$TXH" by=safe why="rehearsal: asset paused"
ok "PAUSE delistAsset(USDC) by the Safe: unlisted at once; ledger row 'pause'"
impersonate "$SAFE"
out="$("$CAST" send --unlocked --from "$SAFE" --rpc-url "$RPC" --json "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$W1USDC" "(true,true,6,$ZERO)" 2>&1)" || fail "re-queue USDC"
TXH="$(printf '%s' "$out" | "$JQ" -r .transactionHash)"
ledger when="$(when_now)" contract=AgentRegistry lever=asset target="$W1USDC" action=unpause-queued tx="$TXH" ready="$(iso "$(reg_eta asset "$W1USDC")")" by=safe why="rehearsal: asset relist queued"
apply_expect v2 wait asset "$W1USDC"
warp "$DELAY"; apply_expect v3 applied asset "$W1USDC"
eq "$(reg_live asset "$W1USDC")" true "USDC after apply"
ledger when="$(when_now)" contract=AgentRegistry lever=asset target="$W1USDC" action=unpause tx="$(grep '^applied:' "$LOGD/v3.log" | sed 's/.* in tx \(0x[0-9a-f]*\).*/\1/')" by=anyone why="rehearsal: asset relisted"
ok "RELIST USDC (fixed 1 USD, 6 decimals): queueAsset by the Safe, apply.sh waits, then applies after the delay"
fi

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
ledger when="$(when_now)" contract=SubscriptionRouter lever=plan target=7 action=unpause-queued tx="$TXH" ready="$(iso "$(plan_eta 7)")" by=safe why="rehearsal: plan reopen at 6 USDC"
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
SALT="$(jget "$LISTINGS_DIR/$CHAIN.json" .book.salt)"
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
/bin/bash "$TL_DIR/status.sh" "$CHAIN" "$RPC" > "$LOGD/status.log" 2>&1 || fail "status.sh: $(tail -1 "$LOGD/status.log")"
grep -q '^pending none$' "$LOGD/status.log" || fail "status shows pending items: $(grep '^pending' "$LOGD/status.log")"
if [ "$CHAIN" = "31337" ]; then
  grep -q '^registry.isAdapter.UniswapV4Adapter true$' "$LOGD/status.log" || fail "status: V4 adapter"
  ok "status.sh (read-only): nothing pending, V4 adapter live"
else ok "status.sh (read-only): nothing pending"; fi
/bin/bash "$TL_DIR/ledger.sh" check > "$LOGD/ledger-check.log" 2>&1 || fail "ledger check: $(cat "$LOGD/ledger-check.log")"
/bin/bash "$TL_DIR/ledger.sh" open > "$LOGD/ledger-open.log" 2>&1
grep -q '^nothing paused$' "$LOGD/ledger-open.log" || fail "ledger shows open pauses: $(cat "$LOGD/ledger-open.log")"
cp "$SUBROSA_PAUSE_LEDGER" "$LOGD/PAUSE-LEDGER.rehearsal.md"
ok "pause ledger: $(grep -c '^| 20' "$SUBROSA_PAUSE_LEDGER") rows, hash chain intact, nothing left paused"
say "rehearsal PASS: $N of $N ($MODE mode, logs in $LOGD)"
