#!/bin/bash
# Every Subrosa transaction on a local copy of Robinhood Chain mainnet (4663), against the real USDG, Stock Tokens,
# Chainlink feeds, Uniswap pools and Lighter. Ends with "N of N passed" and a markdown report.
#   /bin/bash scripts/fork/run.sh [--report-dir DIR] [--again] [--stop]
#     (no flag)  start a fresh fork on a free port from 18545 (or SUBROSA_FORK_PORT), deploy with scripts/deploy/*.sh, list, run every step;
#                the fork stays up afterwards (pid in scripts/fork/out/anvil.pid; stop it with scripts/fork/down.sh)
#     --again    reuse the running fork: revert to the snapshot taken right after deploy + listing, run every step again
#     --stop     stop the fork (by its recorded pid) when the run ends
# Safety: anvil runs with --chain-id 31337 (signatures made here cannot be replayed on 4663); every send goes to that
# local anvil only (need_fork); every sender is a fresh impersonated address or a throwaway key made for this run and
# kept in shell variables only. Anvil's default accounts are never used (they carry sweepers on 4663).
# Fork-only relaxation (also printed in the report): stock feeds are listed with maxStale 7 days instead of 26 h, because
# the registry's real 2-day timelock is warped on a chain whose feeds cannot move. Everything else is the 4663 config.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
AGAIN=0; STOP=0; REPORT_DIR="$FORK_OUT"
while [ $# -gt 0 ]; do
  case "$1" in
    --again) AGAIN=1; shift ;;
    --stop) STOP=1; shift ;;
    --report-dir) REPORT_DIR="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
need_tools
[ -x "$ANVIL" ] || die "anvil not found at $ANVIL"
mkdir -p "$FORK_OUT" "$FORK_OUT/logs" "$REPORT_DIR"
export SUBROSA_CONFIG_DIR="$FORK_OUT/config" SUBROSA_LISTINGS_DIR="$FORK_OUT/listings" \
  SUBROSA_DEPLOYMENTS_DIR="$FORK_OUT/deployments" SUBROSA_OUT_DIR="$FORK_OUT/deploy-out"
CONFIG_DIR="$SUBROSA_CONFIG_DIR"; LISTINGS_DIR="$SUBROSA_LISTINGS_DIR"; DEPLOY_DIR="$SUBROSA_DEPLOYMENTS_DIR"; OUT_DIR="$SUBROSA_OUT_DIR"
ENV_FILE="$FORK_OUT/env.sh"
RELAYER_PID=""
on_exit() {
  if [ -n "$RELAYER_PID" ]; then kill "$RELAYER_PID" 2>/dev/null || true; wait "$RELAYER_PID" 2>/dev/null || true; fi
  if [ "$STOP" = 1 ]; then /bin/bash "$FORK_LIB/down.sh" || true; fi
}
trap on_exit EXIT
STARTED="$(date -u '+%Y-%m-%d %H:%M UTC')"
: > "$ROWS"

# ───────────────────────────── setup: fork, deploy, list (repo scripts) ─────────────────────────────
setup() {
  area "Setup"
  if anvil_alive; then die "a fork is already running (pid $(cat "$PID_FILE")): use --again, or scripts/fork/down.sh first"; fi
  rm -rf "$CONFIG_DIR" "$LISTINGS_DIR" "$DEPLOY_DIR" "$OUT_DIR" "$FORK_OUT/state.json"
  mkdir -p "$CONFIG_DIR" "$LISTINGS_DIR" "$DEPLOY_DIR" "$OUT_DIR"
  local port i blk
  port="$(free_port "${SUBROSA_FORK_PORT:-18545}")"
  "$ANVIL" --port "$port" --fork-url "$FORK_URL" --chain-id 31337 --hardfork cancun --block-time 1 \
    --accounts 1 --compute-units-per-second 30 --retries 20 --dump-state "$FORK_OUT/state.json" \
    > "$FORK_OUT/logs/anvil.log" 2>&1 &
  echo $! > "$PID_FILE"
  RPC="http://127.0.0.1:$port"; echo "$RPC" > "$RPC_FILE"
  i=0
  while ! "$CAST" chain-id --rpc-url "$RPC" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -lt 120 ] || die "anvil did not start (see $FORK_OUT/logs/anvil.log)"; sleep 0.5
  done
  need_fork "$RPC"
  blk="$(grep -o 'Block number: *[0-9]*' "$FORK_OUT/logs/anvil.log" | head -1 | awk '{print $NF}')"
  FORK_BLOCK="${blk:-unknown}"
  step_check "fork up: chain 31337, 4663 state at block $FORK_BLOCK" \
    '[ "$("$CAST" codesize $USDG --rpc-url $RPC)" != 0 ] && [ "$("$CAST" codesize $POOL_MANAGER --rpc-url $RPC)" != 0 ] && [ "$("$CAST" codesize $MULTICALL3 --rpc-url $RPC)" != 0 ] && echo "USDG, PoolManager, Multicall3 have code; pid $(cat $PID_FILE), $RPC"'

  SAFE="$(new_actor)"; DEP="$(new_actor)"; REPORTER="$(new_actor)"
  OPS="$(new_actor)"; TREAS="$(new_actor)"; PERKS="$(new_actor)"; BURN="$(new_actor)"
  "$JQ" --arg s "$SAFE" --arg o "$OPS" --arg t "$TREAS" --arg p "$PERKS" --arg b "$BURN" \
    '.chainId=31337 | .safe=$s | .payees={ops:$o,treasury:$t,perks:$p,burn:$b}' "$CONTRACTS/script/config/4663.json" > "$CONFIG_DIR/31337.json"
  "$JQ" --arg r "$REPORTER" --arg a "$(openssl rand -hex 32)" \
    'del(.stockSession) | (.assets[] |= (.verifiedBy = "fork-run" | if .isStock then .maxStale = 604800 else . end)) | .book.reporter=$r | .book.attestation=$a' \
    "$CONTRACTS/script/listings/4663.json" > "$LISTINGS_DIR/31337.json"

  if SUBROSA_SENDER="$DEP" /bin/bash "$D_SCRIPTS/deploy.sh" 31337 "$RPC" > "$FORK_OUT/logs/deploy1.log" 2>&1; then
    local n; n="$(grep -c ': deploy' "$FORK_OUT/logs/deploy1.log" || true)"
    LAST_GAS="$(deploy_gas)"
    row ok "deploy.sh (repo script, whole contract set)" "$n contracts deployed; registry + router owned by the Safe, delay 172800 s"
  else row FAIL "deploy.sh" "$(tail -2 "$FORK_OUT/logs/deploy1.log" | tr '\n' ' ')"; return 1; fi
  local n0; n0="$("$CAST" nonce "$DEP" --rpc-url "$RPC")"
  if SUBROSA_SENDER="$DEP" /bin/bash "$D_SCRIPTS/deploy.sh" 31337 "$RPC" > "$FORK_OUT/logs/deploy2.log" 2>&1 \
    && [ "$("$CAST" nonce "$DEP" --rpc-url "$RPC")" = "$n0" ] && ! grep -q ': deploy' "$FORK_OUT/logs/deploy2.log"; then
    row ok "deploy.sh re-run" "every stage skip, 0 transactions"
  else row FAIL "deploy.sh re-run" "sent or deployed again"; fi
  load_addrs

  if /bin/bash "$D_SCRIPTS/queue-listings.sh" 31337 "$RPC" > "$FORK_OUT/logs/queue.log" 2>&1; then
    row ok "queue-listings.sh" "$(grep 'summary:' "$FORK_OUT/logs/queue.log" | head -1)"
  else row FAIL "queue-listings.sh" "$(tail -2 "$FORK_OUT/logs/queue.log" | tr '\n' ' ')"; return 1; fi
  local to data rest
  while read -r to data rest; do
    [ -n "$to" ] || continue
    step_tx "Safe batch: $rest" 'echo queued' -- "$SAFE" "$to" "$data"
  done < "$OUT_DIR/31337/queue-calls.txt"
  /bin/bash "$D_SCRIPTS/apply-listings.sh" 31337 "$RPC" > "$FORK_OUT/logs/apply0.log" 2>&1 || true
  step_check "apply-listings.sh before eta" 'grep -q "nothing due" "$FORK_OUT/logs/apply0.log" && grep "done:" "$FORK_OUT/logs/apply0.log"'
  warp 172800
  if SUBROSA_SENDER="$DEP" /bin/bash "$D_SCRIPTS/apply-listings.sh" 31337 "$RPC" > "$FORK_OUT/logs/apply1.log" 2>&1; then
    row ok "apply-listings.sh after +2 days" "$(grep 'done:' "$FORK_OUT/logs/apply1.log" | tail -1)"
  else row FAIL "apply-listings.sh" "$(tail -2 "$FORK_OUT/logs/apply1.log" | tr '\n' ' ')"; return 1; fi
  step_check "registry state after apply" \
    '[ "$(rd $REG "isAdapter(address)(bool)" $V4)" = true ] && [ "$(rd $REG "isAdapter(address)(bool)" $V3)" = true ] && [ "$(rd $REG "isVenue(address)(bool)" $LGW)" = true ] && [ "$(rd $REG "isAdapter(address)(bool)" $ZX)" = false ] && [ "$(rd $REG "isVenue(address)(bool)" $AGW)" = false ] && echo "V4 + V3 adapters and LighterGateway live; 0x adapter and ArcusGateway not listed; TSLA \$$(rd $REG "priceUsd18(address)(uint256)" $TSLA | cut -c1-5)…"'
  BOOK="$(rd "$BOARD" 'bookId(address,bytes32)(bytes32)' "$SAFE" "$("$CAST" keccak subrosa-receipts-v1)")"
  step_check "receipt book opened by the Safe" 'eq "$("$CAST" call $BOARD "books(bytes32)(address,address,bytes32,uint64,uint64)" $BOOK --rpc-url $RPC | sed -n 2p)" $REPORTER && echo "reporter set, rotation delay 7 days"'

  SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"
  { echo "RPC=$RPC"; echo "FORK_BLOCK=$FORK_BLOCK"; echo "SNAP=$SNAP"
    for v in SAFE DEP REPORTER OPS TREAS PERKS BURN BOOK; do eval "echo $v=\$$v"; done; } > "$ENV_FILE"
}
D_SCRIPTS="$LIB_DIR"

deploy_gas() { # total gas of the deploy broadcast (forge's receipts on the fork)
  local f="$CONTRACTS/broadcast/Deploy.s.sol/31337/run-latest.json" g t=0
  [ -f "$f" ] || { echo -; return 0; }
  for g in $("$JQ" -r '.receipts[].gasUsed' "$f"); do t=$((t + $("$CAST" to-dec "$g"))); done
  echo "$t"
}

load_addrs() {
  REG="$(deployed_addr 31337 AgentRegistry)"; FAC="$(deployed_addr 31337 AgentVaultFactory)"
  BOARD="$(deployed_addr 31337 ReceiptBoard)"; ROUTER="$(deployed_addr 31337 SubscriptionRouter)"
  V4="$(deployed_addr 31337 UniswapV4Adapter)"; V3="$(deployed_addr 31337 UniswapV3Adapter)"
  ZX="$(deployed_addr 31337 ZeroExAdapter)"; LGW="$(deployed_addr 31337 LighterGateway)"; AGW="$(deployed_addr 31337 ArcusGateway)"
}

# ───────────────────────────── signing helpers (throwaway fork keys, never printed) ─────────────────────────────
POL_T='(address,uint64,uint64,uint64,uint16)'
newkey() { openssl rand -hex 32 | sed 's/^/0x/'; }
addr_of() { "$CAST" wallet address --private-key "$1"; }
sign_digest() { "$CAST" wallet sign --no-hash --private-key "$1" "$2"; }
fac_digest() { rd "$FAC" 'digest(bytes32)(bytes32)' "$("$CAST" keccak "$("$CAST" abi-encode "$1" "${@:2}")")"; }
fnonce() { rd "$FAC" 'nonces(address)(uint256)' "$1"; }
sig_open() { # sig_open <pk> <owner> <salt> <policy> <deadline>
  local ph; ph="$(rd "$FAC" "policyHash($POL_T)(bytes32)" "$4")"
  sign_digest "$1" "$(fac_digest 'f(bytes32,address,bytes32,bytes32,uint256,uint256)' "$(rd "$FAC" 'OPEN_TYPEHASH()(bytes32)')" "$2" "$3" "$ph" "$(fnonce "$2")" "$5")"
}
sig_withdraw() { # <pk> <owner> <vault> <token> <to> <amount> <deadline>
  sign_digest "$1" "$(fac_digest 'f(bytes32,address,address,address,uint256,uint256,uint256)' "$(rd "$FAC" 'WITHDRAW_TYPEHASH()(bytes32)')" "$3" "$4" "$5" "$6" "$(fnonce "$2")" "$7")"
}
sig_revoke() { # <pk> <owner> <vault> <deadline>
  sign_digest "$1" "$(fac_digest 'f(bytes32,address,uint256,uint256)' "$(rd "$FAC" 'REVOKE_TYPEHASH()(bytes32)')" "$3" "$(fnonce "$2")" "$4")"
}
sig_venue() { # <pk> <owner> <vault> <venue> <account> <deadline>
  sign_digest "$1" "$(fac_digest 'f(bytes32,address,address,bytes32,uint256,uint256)' "$(rd "$FAC" 'VENUE_TYPEHASH()(bytes32)')" "$3" "$4" "$5" "$(fnonce "$2")" "$6")"
}
lighter_account() { printf '0x%s000000000000000000000000' "$(lower "${1#0x}")"; }
fund() { # fund <token> <to> <amount>: a real transfer from a large real holder (impersonated)
  impersonate "$LIGHTER"; tx "$LIGHTER" "$1" 'transfer(address,uint256)' "$2" "$3"
}
policy_agent() { "$CAST" call "$1" 'policy()(address,uint64,uint64,uint64,uint16)' --rpc-url "$RPC" | sed -n 1p; }

# ───────────────────────────── exercise: every user and admin transaction ─────────────────────────────
exercise() {
  local now dl
  area "Funding (impersonated real holders)"
  impersonate "$LIGHTER"
  OWNER_A_PK="$(newkey)"; OWNER_A="$(addr_of "$OWNER_A_PK")"; impersonate "$OWNER_A"
  OWNER_B_PK="$(newkey)"; OWNER_B="$(addr_of "$OWNER_B_PK")"; impersonate "$OWNER_B"
  OWNER_C_PK="$(newkey)"; OWNER_C="$(addr_of "$OWNER_C_PK")"; impersonate "$OWNER_C"
  AGENT="$(new_actor)"; AGENT2="$(new_actor)"; RELAY_EOA="$(new_actor)"; STRANGER="$(new_actor)"
  step_tx "USDG 100,000 from the Lighter proxy to owner A" 'eq "$(bal $USDG $OWNER_A)" 100000000000 && echo "owner A holds 100,000 USDG"' -- "$LIGHTER" "$USDG" 'transfer(address,uint256)' "$OWNER_A" 100000000000 || true
  impersonate "$LIGHTER"
  step_tx "TSLA 2 from the Lighter proxy to owner A" 'eq "$(bal $TSLA $OWNER_A)" 2000000000000000000 && echo "owner A holds 2 TSLA"' -- "$LIGHTER" "$TSLA" 'transfer(address,uint256)' "$OWNER_A" 2000000000000000000
  step_tx "USDG 1,000 from the Lighter proxy to owner B" 'eq "$(bal $USDG $OWNER_B)" 1000000000 && echo ok' -- "$LIGHTER" "$USDG" 'transfer(address,uint256)' "$OWNER_B" 1000000000
  step_tx "USDG 60,000 from the Lighter proxy to owner C" 'eq "$(bal $USDG $OWNER_C)" 60000000000 && echo ok' -- "$LIGHTER" "$USDG" 'transfer(address,uint256)' "$OWNER_C" 60000000000

  area "Vault create"
  now="$(now_ts)"; dl=$((now + 3600))
  POL="($AGENT,$((now + 2592000)),5000000000,2000000000,300)"
  SALT_A="$("$CAST" keccak fork-a)"; VA="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$OWNER_A" "$SALT_A")"
  step_tx "open (direct, owner pays gas)" 'eq "$(rd $FAC "ownerOf(address)(address)" $VA)" $OWNER_A && eq "$(policy_agent $VA)" $AGENT && echo "vault $VA at the predicted address, agent live"' \
    -- "$OWNER_A" "$FAC" "open(bytes32,$POL_T)" "$SALT_A" "$POL"
  expect_revert "open same salt again" 'exists' "$OWNER_A" "$FAC" "open(bytes32,$POL_T)" "$SALT_A" "$POL"
  SALT_B="$("$CAST" keccak fork-b)"; VB="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$OWNER_B" "$SALT_B")"
  SIG="$(sig_open "$OWNER_B_PK" "$OWNER_B" "$SALT_B" "$POL" "$dl")"
  step_tx "openBySig (relayer EOA pays gas, chain 31337 domain)" 'eq "$(rd $FAC "ownerOf(address)(address)" $VB)" $OWNER_B && eq "$(fnonce $OWNER_B)" 1 && echo "vault $VB owned by B; B nonce 1"' \
    -- "$RELAY_EOA" "$FAC" "openBySig(address,bytes32,$POL_T,uint256,bytes)" "$OWNER_B" "$SALT_B" "$POL" "$dl" "$SIG"
  expect_revert "openBySig replayed" 'BadSigner()' "$RELAY_EOA" "$FAC" "openBySig(address,bytes32,$POL_T,uint256,bytes)" "$OWNER_B" "$SALT_B" "$POL" "$dl" "$SIG"
  SIG="$(sig_open "$OWNER_B_PK" "$OWNER_B" "$("$CAST" keccak fork-b2)" "$POL" $((now - 1)))"
  expect_revert "openBySig past deadline" 'Expired()' "$RELAY_EOA" "$FAC" "openBySig(address,bytes32,$POL_T,uint256,bytes)" "$OWNER_B" "$("$CAST" keccak fork-b2)" "$POL" $((now - 1)) "$SIG"
  expect_revert "open with slippage above 20%" 'BadPolicy()' "$OWNER_A" "$FAC" "open(bytes32,$POL_T)" "$("$CAST" keccak fork-bad)" "($AGENT,$((now + 3600)),100,100,2001)"

  area "First money"
  SALT_C="$("$CAST" keccak fork-c)"; VC="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$OWNER_C" "$SALT_C")"
  step_tx "(a) plain transfer of 1 USDG into the EMPTY predicted vault address" 'eq "$("$CAST" codesize $VC --rpc-url $RPC)" 0 && eq "$(bal $USDG $VC)" 1000000 && echo "no code yet, 1 USDG held"' \
    -- "$OWNER_C" "$USDG" 'transfer(address,uint256)' "$VC" 1000000
  step_tx "(a) open on top of the early money" 'eq "$(bal $USDG $VC)" 1000000 && eq "$(rd $VC "headroomUsd6()(uint256)")" 5000000000 && echo "1 USDG kept, headroom untouched at 5,000"' \
    -- "$OWNER_C" "$FAC" "open(bytes32,$POL_T)" "$SALT_C" "$POL"
  step_tx "(a) tiny deposit: 1 unit (0.000001 USDG)" 'eq "$(bal $USDG $VC)" 1000001 && echo "balance 1.000001"' -- "$OWNER_C" "$USDG" 'transfer(address,uint256)' "$VC" 1
  step_tx "(a) large deposit: 50,000 USDG" 'eq "$(bal $USDG $VC)" 50001000001 && eq "$(rd $VC "headroomUsd6()(uint256)")" 5000000000 && echo "balance 50,001.000001; headroom unchanged"' \
    -- "$OWNER_C" "$USDG" 'transfer(address,uint256)' "$VC" 50000000000
  local c0; c0="$(bal $USDG $OWNER_C)"
  step_tx "(a) owner withdraws everything (max) incl. the pre-open money" 'eq "$(bal $USDG $VC)" 0 && eq "$(bal $USDG $OWNER_C)" "$(echo "$c0 + 50001000001" | bc)" && echo "all 50,001.000001 back, to the unit"' \
    -- "$OWNER_C" "$VC" 'withdraw(address,address,uint256)' "$USDG" "$OWNER_C" "$MAXU"
  step_tx "(b) first deposit only: 1,000 USDG into vault A" 'eq "$(bal $USDG $VA)" 1000000000 && echo "vault A 1,000 USDG"' -- "$OWNER_A" "$USDG" 'transfer(address,uint256)' "$VA" 1000000000
  step_tx "deposit a Stock Token: 1 TSLA into vault A" 'eq "$(bal $TSLA $VA)" 1000000000000000000 && echo "vault A 1 TSLA"' -- "$OWNER_A" "$TSLA" 'transfer(address,uint256)' "$VA" 1000000000000000000
  step_tx "deposit 500 USDG into vault B" 'eq "$(bal $USDG $VB)" 500000000 && echo ok' -- "$OWNER_B" "$USDG" 'transfer(address,uint256)' "$VB" 500000000

  area "Swap path (real pools, real feeds)"
  local K4 t0 u0 h0
  K4="$("$CAST" abi-encode 'f((address,address,uint24,int24,address))' "($TSLA,$USDG,3000,60,$ZERO)")"
  t0="$(bal $TSLA $VA)"; u0="$(bal $USDG $VA)"
  step_tx "agent swaps 25 USDG -> TSLA (Uniswap v4 adapter)" '[ "$(bal $TSLA $VA)" -gt "$t0" ] && eq "$(bal $USDG $VA)" "$((u0 - 25000000))" && eq "$(rd $VA "headroomUsd6()(uint256)")" 4975000000 && echo "+$(( $(bal $TSLA $VA) - t0 )) TSLA wei; headroom 4,975"' \
    -- "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" "$TSLA" 25000000 "$K4"
  t0="$(bal $TSLA $VA)"; u0="$(bal $USDG $VA)"
  step_tx "agent swaps 0.05 TSLA -> USDG (Uniswap v3 adapter, fee 3000)" '[ "$(bal $USDG $VA)" -gt "$u0" ] && eq "$(bal $TSLA $VA)" "$(echo "$t0 - 50000000000000000" | bc)" && echo "+$(( $(bal $USDG $VA) - u0 )) USDG units"' \
    -- "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V3" "$TSLA" "$USDG" 50000000000000000 "$("$CAST" abi-encode 'f(uint24)' 3000)"
  expect_revert "stranger calls swap" 'NotAgent()' "$STRANGER" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" "$TSLA" 25000000 "$K4"
  expect_revert "swap over maxTrade (2,500 > 2,000)" 'TradeTooLarge()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" "$TSLA" 2500000000 "$K4"
  expect_revert "swap through the unlisted 0x adapter" 'NotAdapter()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$ZX" "$USDG" "$TSLA" 25000000 0x
  expect_revert "swap to an unlisted token (QCOM)" 'NotListed()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" 0x0f17206447090e464C277571124dD2688E48AEA9 25000000 "$K4"
  step_tx "owner sets slippage 0 (a real pool loss must trip)" 'echo "maxSlippageBps 0"' -- "$OWNER_A" "$VA" "setPolicy($POL_T)" "($AGENT,$((now + 2592000)),5000000000,2000000000,0)"
  local out; out="$("$CAST" call --from "$AGENT" --rpc-url "$RPC" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" "$TSLA" 25000000 "$K4" 2>&1 || true)"
  case "$out" in *Slippage*|*BelowMinOut*|*"$("$CAST" sig 'Slippage()')"*|*"$("$CAST" sig 'BelowMinOut()')"*) row ok "swap with a 0 bps floor" "reverts (pool fee + spread below the oracle floor)";; *) row FAIL "swap with a 0 bps floor" "did not trip: $(echo "$out" | tail -1 | cut -c1-120)";; esac
  step_tx "owner sets day cap 30 USDG (cap = max trade)" 'eq "$(rd $VA "headroomUsd6()(uint256)")" 0 && echo "headroom 0 (about 45 USD already used today)"' -- "$OWNER_A" "$VA" "setPolicy($POL_T)" "($AGENT,$((now + 2592000)),30000000,30000000,300)" || true
  expect_revert "swap over the day cap" 'DayCapHit()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" "$TSLA" 25000000 "$K4"
  step_tx "owner restores the policy" 'eq "$(policy_agent $VA)" $AGENT && echo ok' -- "$OWNER_A" "$VA" "setPolicy($POL_T)" "$POL"

  area "Venue funding (Lighter, real contract)"
  local LACC_A l0; LACC_A="$(lighter_account "$OWNER_A")"
  step_tx "owner sets the Lighter account (direct)" 'eq "$(rd $VA "venueAccount(address)(bytes32)" $LGW)" $LACC_A && echo ok' -- "$OWNER_A" "$VA" 'setVenueAccount(address,bytes32)' "$LGW" "$LACC_A"
  local LACC_B; LACC_B="$(lighter_account "$OWNER_B")"; SIG="$(sig_venue "$OWNER_B_PK" "$OWNER_B" "$VB" "$LGW" "$LACC_B" "$dl")"
  step_tx "setVenueAccountBySig (relayed)" 'eq "$(rd $VB "venueAccount(address)(bytes32)" $LGW)" $LACC_B && echo ok' -- "$RELAY_EOA" "$FAC" 'setVenueAccountBySig(address,address,bytes32,uint256,bytes)' "$VB" "$LGW" "$LACC_B" "$dl" "$SIG"
  l0="$(bal $USDG $LIGHTER)"; u0="$(bal $USDG $VA)"
  step_tx "agent fundVenue 5 USDG -> Lighter" 'eq "$(bal $USDG $LIGHTER)" "$((l0 + 5000000))" && eq "$(bal $USDG $VA)" "$((u0 - 5000000))" && echo "Lighter proxy +5 USDG, credited to owner A"' \
    -- "$AGENT" "$VA" 'fundVenue(address,address,uint256)' "$LGW" "$USDG" 5000000
  expect_revert "fundVenue below Lighter's 1 USDG minimum" 'BelowMinimum()' "$AGENT" "$VA" 'fundVenue(address,address,uint256)' "$LGW" "$USDG" 500000
  expect_revert "fundVenue to unlisted ArcusGateway" 'NotVenue()' "$AGENT" "$VA" 'fundVenue(address,address,uint256)' "$AGW" "$USDG" 5000000
  expect_revert "fundVenue with TSLA (USDG only)" 'UsdgOnly()' "$AGENT" "$VA" 'fundVenue(address,address,uint256)' "$LGW" "$TSLA" 10000000000000000
  expect_revert "fundVenue with no account set (vault C)" 'NoVenueAccount()' "$AGENT" "$VC" 'fundVenue(address,address,uint256)' "$LGW" "$USDG" 5000000

  area "Withdraw"
  local a0; a0="$(bal $USDG $OWNER_A)"; u0="$(bal $USDG $VA)"
  step_tx "owner withdraws 100 USDG (direct)" 'eq "$(bal $USDG $OWNER_A)" "$((a0 + 100000000))" && eq "$(bal $USDG $VA)" "$((u0 - 100000000))" && echo ok' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$USDG" "$OWNER_A" 100000000
  local b0; b0="$(bal $USDG $OWNER_B)"
  SIG="$(sig_withdraw "$OWNER_B_PK" "$OWNER_B" "$VB" "$USDG" "$OWNER_B" 200000000 "$dl")"
  step_tx "withdrawBySig 200 USDG (relayed)" 'eq "$(bal $USDG $OWNER_B)" "$((b0 + 200000000))" && echo ok' -- "$RELAY_EOA" "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDG" "$OWNER_B" 200000000 "$dl" "$SIG"
  expect_revert "stranger withdraws" 'NotOwner()' "$STRANGER" "$VA" 'withdraw(address,address,uint256)' "$USDG" "$STRANGER" 1
  expect_revert "agent withdraws" 'NotOwner()' "$AGENT" "$VA" 'withdraw(address,address,uint256)' "$USDG" "$AGENT" 1
  SIG="$(sig_withdraw "$OWNER_A_PK" "$OWNER_B" "$VB" "$USDG" "$STRANGER" 1 "$dl")"
  expect_revert "withdrawBySig signed by another key" 'BadSigner()' "$RELAY_EOA" "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDG" "$STRANGER" 1 "$dl" "$SIG"

  area "Corporate action pause (real TSLA issuer role)"
  impersonate "$MULTIPLIER_ROLE"
  now="$(now_ts)"
  step_tx "issuer schedules a TSLA 2:1 multiplier change in 1 h" 'eq "$(rd $TSLA "effectiveAt()(uint256)")" $((now + 3600)) && echo "effectiveAt now+1h"' -- "$MULTIPLIER_ROLE" "$TSLA" 'updateMultiplier(uint256,uint256)' 2000000000000000000 $((now + 3600))
  expect_revert "registry prices TSLA inside the guard window" 'CorporateAction()' "$STRANGER" "$REG" 'priceUsd18(address)' "$TSLA"
  expect_revert "agent swap into TSLA is paused" 'CorporateAction()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" "$TSLA" 25000000 "$K4"
  t0="$(bal $TSLA $OWNER_A)"
  step_tx "owner withdraws 0.1 TSLA during the pause (exit never gated)" 'eq "$(bal $TSLA $OWNER_A)" "$(echo "$t0 + 100000000000000000" | bc)" && echo ok' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$TSLA" "$OWNER_A" 100000000000000000
  step_check "USDG-only paths still work in the pause" '[ "$(rd $REG "priceUsd18(address)(uint256)" $USDG)" = 1000000000000000000 ] && echo "USDG priced 1.0"'

  area "Revoke, agent add, close"
  step_tx "owner revokes the agent (direct)" 'eq "$(policy_agent $VA)" $ZERO && [ "$(rd $VA "agentLive()(bool)")" = false ] && echo "agent zero, not live"' -- "$OWNER_A" "$VA" 'revoke()'
  expect_revert "revoked agent tries fundVenue" 'NotAgent()' "$AGENT" "$VA" 'fundVenue(address,address,uint256)' "$LGW" "$USDG" 5000000
  SIG="$(sig_revoke "$OWNER_B_PK" "$OWNER_B" "$VB" "$dl")"
  step_tx "revokeBySig (relayed)" 'eq "$(policy_agent $VB)" $ZERO && echo ok' -- "$RELAY_EOA" "$FAC" 'revokeBySig(address,uint256,bytes)' "$VB" "$dl" "$SIG"
  now="$(now_ts)"
  step_tx "owner adds a new agent, live for 1 hour" 'eq "$(policy_agent $VA)" $AGENT2 && [ "$(rd $VA "agentLive()(bool)")" = true ] && echo "agent 2 live"' -- "$OWNER_A" "$VA" "setPolicy($POL_T)" "($AGENT2,$((now + 3600)),5000000000,2000000000,300)"
  l0="$(bal $USDG $LIGHTER)"
  step_tx "new agent funds Lighter 2 USDG" 'eq "$(bal $USDG $LIGHTER)" "$((l0 + 2000000))" && echo ok' -- "$AGENT2" "$VA" 'fundVenue(address,address,uint256)' "$LGW" "$USDG" 2000000
  expect_revert "old agent stays out" 'NotAgent()' "$AGENT" "$VA" 'fundVenue(address,address,uint256)' "$LGW" "$USDG" 2000000
  warp 3700
  expect_revert "agent key dead after agentUntil (+1 h)" 'AgentExpired()' "$AGENT2" "$VA" 'fundVenue(address,address,uint256)' "$LGW" "$USDG" 2000000
  a0="$(bal $USDG $OWNER_A)"; u0="$(bal $USDG $VA)"
  step_tx "close: withdraw all USDG (max)" 'eq "$(bal $USDG $VA)" 0 && eq "$(bal $USDG $OWNER_A)" "$((a0 + u0))" && echo "$u0 units back"' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$USDG" "$OWNER_A" "$MAXU"
  t0="$(bal $TSLA $VA)"
  step_tx "close: withdraw all TSLA (max)" 'eq "$(bal $TSLA $VA)" 0 && echo "$t0 TSLA wei back"' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$TSLA" "$OWNER_A" "$MAXU"
  step_tx "close: revoke" 'eq "$(policy_agent $VA)" $ZERO && echo "vault A empty, no agent"' -- "$OWNER_A" "$VA" 'revoke()'
  step_tx "withdraw on an empty vault (max) is a no-op, not a revert" 'eq "$(bal $USDG $VA)" 0 && echo ok' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$USDG" "$OWNER_A" "$MAXU"

  app_paths

  area "Receipts"
  local tagA tagB phA phB LA LB root
  tagA="$("$CAST" keccak acct-a)"; tagB="$("$CAST" keccak acct-b)"; phA="$("$CAST" keccak stmt-a)"; phB="$("$CAST" keccak stmt-b)"
  LA="$(rd "$BOARD" 'leafOf(bytes32,uint64,bytes32,bytes32)(bytes32)' "$BOOK" 1 "$tagA" "$phA")"
  LB="$(rd "$BOARD" 'leafOf(bytes32,uint64,bytes32,bytes32)(bytes32)' "$BOOK" 1 "$tagB" "$phB")"
  if [ "$(lower "$LA")" \< "$(lower "$LB")" ]; then root="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,bytes32)' "$LA" "$LB")")"
  else root="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,bytes32)' "$LB" "$LA")")"; fi
  expect_revert "post by a non-reporter" 'NotReporter()' "$STRANGER" "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" 1 "$root" "$phA" 2
  expect_revert "post skipping an epoch" 'BadEpoch()' "$REPORTER" "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" 2 "$root" "$phA" 2
  step_tx "reporter posts receipt root, epoch 1 (2 leaves)" '[ "$(rd $BOARD "verify(bytes32,uint64,bytes32,bytes32,bytes32[])(bool)" $BOOK 1 $tagA $phA "[$LB]")" = true ] && [ "$(rd $BOARD "verify(bytes32,uint64,bytes32,bytes32,bytes32[])(bool)" $BOOK 1 $tagA $phB "[$LB]")" = false ] && echo "proof for leaf A verifies; a wrong payload does not"' \
    -- "$REPORTER" "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" 1 "$root" "$phA" 2
  NEWREP="$(new_actor)"
  step_tx "Safe queues a reporter rotation (7 day notice)" 'echo queued' -- "$SAFE" "$BOARD" 'queueRotation(bytes32,address,bytes32)' "$BOOK" "$NEWREP" "$("$CAST" keccak new-attestation)"
  expect_revert "apply rotation early" 'TooEarly()' "$STRANGER" "$BOARD" 'applyRotation(bytes32)' "$BOOK"
  expect_revert "stranger queues a rotation" 'NotAdmin()' "$STRANGER" "$BOARD" 'queueRotation(bytes32,address,bytes32)' "$BOOK" "$STRANGER" "$("$CAST" keccak x)"

  area "Subscriptions"
  local P1="(20000000,2592000,true)"
  step_tx "Safe queues plan 1 (20 USDG / 30 days)" 'echo queued' -- "$SAFE" "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 1 "$P1"
  step_tx "Safe queues plan 2 (to be cancelled)" 'echo queued' -- "$SAFE" "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 2 "(5000000,86400,true)"
  expect_revert "apply plan before 2 days" 'TooEarly()' "$STRANGER" "$ROUTER" 'applyPlan(uint8)' 1
  step_tx "Safe cancels queued plan 2" 'echo cancelled' -- "$SAFE" "$ROUTER" 'cancelQueuedPlan(uint8)' 2
  expect_revert "stranger queues a plan" 'NotOwner()' "$STRANGER" "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 3 "$P1"
  NEWOPS="$(new_actor)"
  step_tx "Safe queues new payees" 'echo queued' -- "$SAFE" "$ROUTER" 'queuePayees(address,address,address,address)' "$NEWOPS" "$TREAS" "$PERKS" "$BURN"
  area "Delays (registry timelock)"
  expect_revert "queueDelay below 1 day" 'BadDelay()' "$SAFE" "$REG" 'queueDelay(uint64)' 3600
  step_tx "Safe queues registry delay 3 days" 'eq "$(rd $REG "pendingDelay()(uint64)")" 259200 && echo "eta +2 days"' -- "$SAFE" "$REG" 'queueDelay(uint64)' 259200
  expect_revert "apply delay early" 'TooEarly()' "$STRANGER" "$REG" 'applyDelay()'
  step_tx "Safe queues the 0x adapter (removed below)" 'echo queued' -- "$SAFE" "$REG" 'queueAdapter(address)' "$ZX"
  warp 172800
  step_tx "anyone applies the delay after eta" 'eq "$(rd $REG "delay()(uint64)")" 259200 && echo "delay 3 days"' -- "$STRANGER" "$REG" 'applyDelay()'
  step_tx "Safe queues delay 2 days again" 'echo queued' -- "$SAFE" "$REG" 'queueDelay(uint64)' 172800
  step_tx "Safe cancels the queued delay" 'eq "$(rd $REG "pendingDelayEta()(uint64)")" 0 && echo ok' -- "$SAFE" "$REG" 'cancelQueuedDelay()'
  expect_revert "apply a cancelled delay" 'NotQueued()' "$STRANGER" "$REG" 'applyDelay()'
  step_tx "Safe removes the queued 0x adapter (instant)" 'eq "$(rd $REG "pendingAdapter(address)(uint64)" $ZX)" 0 && echo "removal is instant"' -- "$SAFE" "$REG" 'removeAdapter(address)' "$ZX"
  expect_revert "apply a removed adapter" 'NotQueued()' "$STRANGER" "$REG" 'applyAdapter(address)' "$ZX"
  step_tx "Safe removes the Lighter venue (instant)" '[ "$(rd $REG "isVenue(address)(bool)" $LGW)" = false ] && echo ok' -- "$SAFE" "$REG" 'removeVenue(address)' "$LGW"
  step_tx "Safe delists TSLA (instant)" 'echo delisted' -- "$SAFE" "$REG" 'delistAsset(address)' "$TSLA"
  area "Subscriptions"
  step_tx "anyone applies plan 1 after 2 days" 'echo "plan 1 active"' -- "$STRANGER" "$ROUTER" 'applyPlan(uint8)' 1
  expect_revert "apply cancelled plan 2" 'NotQueued()' "$STRANGER" "$ROUTER" 'applyPlan(uint8)' 2
  step_tx "anyone applies the new payees" 'eq "$(rd $ROUTER "ops()(address)")" $NEWOPS && echo ok' -- "$STRANGER" "$ROUTER" 'applyPayees()'
  local TAG o0 t0s p0 b0s; TAG="$("$CAST" keccak sub-acct-1)"
  step_tx "subscriber approves the router (USDG)" 'echo ok' -- "$OWNER_C" "$USDG" 'approve(address,uint256)' "$ROUTER" 60000000
  o0="$(bal $USDG $NEWOPS)"; t0s="$(bal $USDG $TREAS)"; p0="$(bal $USDG $PERKS)"; b0s="$(bal $USDG $BURN)"; now="$(now_ts)"
  step_tx "subscribe: pay plan 1 x 2 periods (40 USDG)" 'eq "$(bal $USDG $NEWOPS)" $((o0 + 32000000)) && eq "$(bal $USDG $TREAS)" $((t0s + 4000000)) && eq "$(bal $USDG $PERKS)" $((p0 + 2000000)) && eq "$(bal $USDG $BURN)" $((b0s + 2000000)) && [ "$(rd $ROUTER "paidUntil(bytes32)(uint64)" $TAG)" -ge $((now + 5184000)) ] && echo "split 32 / 4 / 2 / 2 USDG; paid 60 days"' \
    -- "$OWNER_C" "$ROUTER" 'pay(bytes32,uint8,uint8,uint256)' "$TAG" 1 2 40000000
  pay_by_auth
  expect_revert "pay 13 periods" 'BadPeriods()' "$OWNER_C" "$ROUTER" 'pay(bytes32,uint8,uint8,uint256)' "$TAG" 1 13 1000000000
  step_tx "Safe deactivates plan 1 (subscription closed for new payments)" 'echo ok' -- "$SAFE" "$ROUTER" 'deactivatePlan(uint8)' 1
  expect_revert "pay a deactivated plan" 'BadPlan()' "$OWNER_C" "$ROUTER" 'pay(bytes32,uint8,uint8,uint256)' "$TAG" 1 1 20000000

  area "Receipts"
  warp 604800
  step_tx "anyone applies the rotation after 7 days" 'eq "$("$CAST" call $BOARD "books(bytes32)(address,address,bytes32,uint64,uint64)" $BOOK --rpc-url $RPC | sed -n 2p)" $NEWREP && echo "new reporter"' -- "$STRANGER" "$BOARD" 'applyRotation(bytes32)' "$BOOK"
  expect_revert "old reporter posts after rotation" 'NotReporter()' "$REPORTER" "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" 2 "$root" "$phA" 2
  step_tx "new reporter posts epoch 2" 'echo ok' -- "$NEWREP" "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" 2 "$root" "$phB" 2

  area "Ownership 2-step"
  local NEWSAFE c
  NEWSAFE="$(new_actor)"
  for c in "$REG" "$ROUTER"; do
    step_tx "Safe starts transfer of $(name_of "$c")" 'eq "$(rd $c "pendingOwner()(address)")" $NEWSAFE && eq "$(rd $c "owner()(address)")" $SAFE && echo "owner unchanged until accept"' -- "$SAFE" "$c" 'transferOwnership(address)' "$NEWSAFE"
    expect_revert "stranger accepts $(name_of "$c")" 'NotPendingOwner()' "$STRANGER" "$c" 'acceptOwnership()'
    step_tx "new Safe accepts $(name_of "$c")" 'eq "$(rd $c "owner()(address)")" $NEWSAFE && eq "$(rd $c "pendingOwner()(address)")" $ZERO && echo ok' -- "$NEWSAFE" "$c" 'acceptOwnership()'
    expect_revert "old Safe is out of $(name_of "$c")" 'NotOwner()' "$SAFE" "$c" 'transferOwnership(address)' "$SAFE"
  done
  local OTHER; OTHER="$(new_actor)"
  step_tx "new Safe starts a transfer it will cancel" 'eq "$(rd $REG "pendingOwner()(address)")" $OTHER && echo ok' -- "$NEWSAFE" "$REG" 'transferOwnership(address)' "$OTHER"
  step_tx "new Safe cancels it (transferOwnership(0))" 'eq "$(rd $REG "pendingOwner()(address)")" $ZERO && eq "$(rd $REG "owner()(address)")" $NEWSAFE && echo "pending cleared, owner unchanged"' -- "$NEWSAFE" "$REG" 'transferOwnership(address)' "$ZERO"
  expect_revert "cancelled pending owner accepts" 'NotPendingOwner()' "$OTHER" "$REG" 'acceptOwnership()'
}
name_of() { case "$(lower "$1")" in "$(lower "$REG")") echo AgentRegistry;; "$(lower "$ROUTER")") echo SubscriptionRouter;; *) echo "$1";; esac; }

# EIP-3009 receiveWithAuthorization signed by the subscriber against USDG's own DOMAIN_SEPARATOR() on this chain
pay_by_auth() {
  local TAG2 salt nonce ds th sh dg sig r s v vb now o0
  TAG2="$("$CAST" keccak sub-acct-2)"; salt="$("$CAST" keccak sub-salt-1)"
  nonce="$(rd "$ROUTER" 'authNonce(bytes32,uint8,uint8,bytes32)(bytes32)' "$TAG2" 1 1 "$salt")"
  ds="$(rd "$USDG" 'DOMAIN_SEPARATOR()(bytes32)')"
  local ds31337 ds4663
  ds31337="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,bytes32,bytes32,uint256,address)' "$("$CAST" keccak 'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')" "$("$CAST" keccak 'Global Dollar')" "$("$CAST" keccak 1)" 31337 "$USDG")")"
  ds4663="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,bytes32,bytes32,uint256,address)' "$("$CAST" keccak 'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')" "$("$CAST" keccak 'Global Dollar')" "$("$CAST" keccak 1)" 4663 "$USDG")")"
  if [ "$(lower "$ds")" = "$(lower "$ds31337")" ]; then USDG_DOMAIN="USDG DOMAIN_SEPARATOR follows block.chainid (31337 on the fork)"
  elif [ "$(lower "$ds")" = "$(lower "$ds4663")" ]; then USDG_DOMAIN="USDG DOMAIN_SEPARATOR stays the 4663 value on the fork (cached)"
  else USDG_DOMAIN="USDG DOMAIN_SEPARATOR matches neither 31337 nor 4663"; fi
  th="$("$CAST" keccak 'ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)')"
  now="$(now_ts)"
  sh="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,address,address,uint256,uint256,uint256,bytes32)' "$th" "$OWNER_C" "$ROUTER" 20000000 0 $((now + 3600)) "$nonce")")"
  dg="$("$CAST" keccak "0x1901${ds#0x}${sh#0x}")"
  sig="$(sign_digest "$OWNER_C_PK" "$dg")"
  r="0x$(printf '%s' "$sig" | cut -c3-66)"; s="0x$(printf '%s' "$sig" | cut -c67-130)"; vb="$(printf '%s' "$sig" | cut -c131-132)"; v="$("$CAST" to-dec "0x$vb")"
  o0="$(bal $USDG "$("$CAST" call $ROUTER 'ops()(address)' --rpc-url $RPC)")"
  step_tx "subscribe by signature (EIP-3009, relayer pays gas)" '[ "$(rd $ROUTER "paidUntil(bytes32)(uint64)" $TAG2)" -gt $now ] && eq "$(bal $USDG $(rd $ROUTER "ops()(address)"))" $((o0 + 16000000)) && echo "20 USDG split; $USDG_DOMAIN"' \
    -- "$RELAY_EOA" "$ROUTER" 'payWithAuthorization(bytes32,uint8,uint8,address,uint256,uint256,bytes32,uint8,bytes32,bytes32)' "$TAG2" 1 1 "$OWNER_C" 0 $((now + 3600)) "$salt" "$v" "$r" "$s"
  expect_revert "replay the same authorization" 'ANY' "$RELAY_EOA" "$ROUTER" 'payWithAuthorization(bytes32,uint8,uint8,address,uint256,uint256,bytes32,uint8,bytes32,bytes32)' "$TAG2" 1 1 "$OWNER_C" 0 $((now + 3600)) "$salt" "$v" "$r" "$s" || true
}

# ───────────────────────────── the app's own chain paths: relayer service and exit script ─────────────────────────────
relay_post() { "$CURL" -sS --max-time 20 -X POST -H 'content-type: application/json' -H 'cf-ipcountry: DE' -d "$1" "$RELAYER_URL/v1/relay"; }
relay_wait() { # relay_wait <id>: prints the final JSON (mined or failed)
  local i=0 j
  while [ $i -lt 90 ]; do
    j="$("$CURL" -sS --max-time 5 "$RELAYER_URL/v1/relay/$1" 2>/dev/null || true)"
    case "$(printf '%s' "$j" | "$JQ" -r '.state // empty' 2>/dev/null)" in mined|failed) printf '%s' "$j"; return 0;; esac
    i=$((i + 1)); sleep 0.5
  done
  printf '%s' "${j:-timeout}"
}
relay_step() { # relay_step <step> <body> <check>
  local res id fin
  res="$(relay_post "$2" 2>&1)" || { row FAIL "$1" "POST failed: $res"; return 0; }
  id="$(printf '%s' "$res" | "$JQ" -r '.id // empty' 2>/dev/null)"
  [ -n "$id" ] || { row FAIL "$1" "refused: $(printf '%s' "$res" | cut -c1-200)"; return 0; }
  fin="$(relay_wait "$id")"
  LAST_TX="$(printf '%s' "$fin" | "$JQ" -r '.txHash // empty')"
  [ -z "$LAST_TX" ] || LAST_GAS="$("$CAST" receipt "$LAST_TX" gasUsed --rpc-url "$RPC" 2>/dev/null | awk '{print $1}')"
  [ "$(printf '%s' "$fin" | "$JQ" -r '.state')" = mined ] || { row FAIL "$1" "relayer: $(printf '%s' "$fin" | cut -c1-200)"; return 0; }
  local msg; if msg="$(eval "$3" 2>&1)"; then row ok "$1" "relayer mined it; ${msg:-ok}"; else row FAIL "$1" "check failed: $msg"; fi
}

app_paths() {
  area "App: relayer service (app/src/relayer) on the fork"
  local port i RADDR
  port="$(free_port 18645)"; RELAYER_URL="http://127.0.0.1:$port"
  "$BUN" "$FORK_LIB/relayer.ts" "$port" "$RPC" "$FAC" "$USDG,$TSLA" > "$FORK_OUT/logs/relayer.out" 2> "$FORK_OUT/logs/relayer.log" &
  RELAYER_PID=$!
  i=0; while ! "$CURL" -s "$RELAYER_URL/v1/health" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || break; sleep 0.5; done
  RADDR="$(head -1 "$FORK_OUT/logs/relayer.out")"
  "$CAST" rpc anvil_setBalance "$RADDR" 0xDE0B6B3A7640000 --rpc-url "$RPC" >/dev/null
  step_check "relayer up (real createRelayer, fresh in-memory hot wallet)" '[ "$("$CURL" -s $RELAYER_URL/v1/health | "$JQ" -r .chainId)" = 31337 ] && echo "chain 31337, signer mounted"'
  local OWNER_D_PK OWNER_D SALT_D VD now dl pol sig d0
  OWNER_D_PK="$(newkey)"; OWNER_D="$(addr_of "$OWNER_D_PK")"; impersonate "$OWNER_D"
  impersonate "$LIGHTER"; tx "$LIGHTER" "$USDG" 'transfer(address,uint256)' "$OWNER_D" 50000000 || true
  SALT_D="$("$CAST" keccak fork-d)"; VD="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$OWNER_D" "$SALT_D")"
  step_tx "first money for the relayed open: 10 USDG into the predicted vault" 'eq "$(bal $USDG $VD)" 10000000 && echo ok' -- "$OWNER_D" "$USDG" 'transfer(address,uint256)' "$VD" 10000000
  now="$(now_ts)"; dl=$((now + 3600))
  pol="($AGENT,$((now + 2592000)),5000000000,2000000000,300)"
  sig="$(sig_open "$OWNER_D_PK" "$OWNER_D" "$SALT_D" "$pol" "$dl")"
  relay_step "relayed open (POST /v1/relay kind open)" \
    "{\"kind\":\"open\",\"args\":{\"owner\":\"$OWNER_D\",\"salt\":\"$SALT_D\",\"deadline\":\"$dl\",\"policy\":{\"agent\":\"$AGENT\",\"agentUntil\":\"$((now + 2592000))\",\"dayCapUsd6\":\"5000000000\",\"maxTradeUsd6\":\"2000000000\",\"maxSlippageBps\":300}},\"sig\":\"$sig\"}" \
    'eq "$(rd $FAC "ownerOf(address)(address)" $VD)" $OWNER_D && echo "vault $VD"'
  d0="$(bal $USDG $OWNER_D)"
  sig="$(sig_withdraw "$OWNER_D_PK" "$OWNER_D" "$VD" "$USDG" "$OWNER_D" 4000000 "$dl")"
  relay_step "relayed withdraw 4 USDG" "{\"kind\":\"withdraw\",\"args\":{\"vault\":\"$VD\",\"token\":\"$USDG\",\"to\":\"$OWNER_D\",\"amount\":\"4000000\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" \
    'eq "$(bal $USDG $OWNER_D)" $((d0 + 4000000)) && echo ok'
  sig="$(sig_venue "$OWNER_D_PK" "$OWNER_D" "$VD" "$LGW" "$(lighter_account "$OWNER_D")" "$dl")"
  relay_step "relayed venue account" "{\"kind\":\"venueAccount\",\"args\":{\"vault\":\"$VD\",\"venue\":\"$LGW\",\"account\":\"$(lighter_account "$OWNER_D")\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" \
    'eq "$(rd $VD "venueAccount(address)(bytes32)" $LGW)" $(lighter_account $OWNER_D) && echo ok'
  sig="$(sig_revoke "$OWNER_D_PK" "$OWNER_D" "$VD" "$dl")"
  relay_step "relayed revoke" "{\"kind\":\"revoke\",\"args\":{\"vault\":\"$VD\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" 'eq "$(policy_agent $VD)" $ZERO && echo ok'
  local res; res="$(relay_post "{\"kind\":\"revoke\",\"args\":{\"vault\":\"$VD\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" 2>&1 || true)"
  case "$res" in *'"state"'*|*nonce_used*|*bad_sig*) row ok "relayer: replayed revoke signature" "answered without a new send: $(printf '%s' "$res" | cut -c1-90)";; *) row FAIL "relayer: replayed revoke signature" "$res";; esac

  area "App: exit script (scripts/exit/exit.sh) on the fork"
  local X="$LIB_DIR/../exit" EXIT_SIG M0 M1 V0 V1 DEST USER now2 out
  export SUBROSA_EXIT_OUT="$FORK_OUT/exit-out"
  EXIT_SIG="$("$CAST" keccak fork-exit-a)$("$CAST" keccak fork-exit-b | cut -c3-)1b"
  M0="$(printf '%s\n{"op":"addr","indexes":[0]}\n' "$EXIT_SIG" | "$BUN" "$X/signer.ts" | "$JQ" -r '.addresses[0]')"
  M1="$(printf '%s\n{"op":"addr","indexes":[1]}\n' "$EXIT_SIG" | "$BUN" "$X/signer.ts" | "$JQ" -r '.addresses[0]')"
  DEST="$(new_actor)"; USER="$(new_actor)"; now2="$(now_ts)"
  for m in "$M0" "$M1"; do
    impersonate "$m"
    tx "$m" "$FAC" "open(bytes32,$POL_T)" "$("$CAST" keccak exit-vault)" "($AGENT,$((now2 + 2592000)),5000000000,2000000000,300)" || true
  done
  V0="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$M0" "$("$CAST" keccak exit-vault)")"
  V1="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$M1" "$("$CAST" keccak exit-vault)")"
  impersonate "$LIGHTER"
  tx "$LIGHTER" "$USDG" 'transfer(address,uint256)' "$V0" 30000000 || true
  tx "$LIGHTER" "$TSLA" 'transfer(address,uint256)' "$V0" 30000000000000000 || true
  tx "$LIGHTER" "$USDG" 'transfer(address,uint256)' "$V1" 12000000 || true
  step_check "exit vaults for derived masters 0 and 1 funded with real USDG + TSLA" '[ "$(bal $USDG $V0)" = 30000000 ] && [ "$(bal $TSLA $V0)" = 30000000000000000 ] && [ "$(bal $USDG $V1)" = 12000000 ] && echo ok'
  run_exit() { local o="$1" c="$2"; shift 2; printf '%s\n%s\n' "$EXIT_SIG" "$c" | /bin/bash "$X/exit.sh" --chain 31337 --rpc "$RPC" --deployments "$DEPLOY_DIR/31337.json" --usdg "$USDG" "$@" > "$o" 2>&1; }
  local L6; L6="$(printf '%s' "$DEST" | cut -c37-42)"
  if run_exit "$FORK_OUT/logs/exit-dry.log" "" --to "$DEST" --index 0 && [ "$(bal $USDG $V0)" = 30000000 ]; then row ok "exit.sh dry run (master 0)" "$(grep -c . "$FORK_OUT/logs/exit-dry.log") lines, nothing sent"
  else row FAIL "exit.sh dry run" "$(tail -2 "$FORK_OUT/logs/exit-dry.log" | tr '\n' ' ')"; fi
  if SUBROSA_EXIT_SENDER="$USER" run_exit "$FORK_OUT/logs/exit-self.log" "$L6" --to "$DEST" --index 0 --token "$TSLA" --execute --self-submit \
    && [ "$(bal $USDG $V0)" = 0 ] && [ "$(bal $TSLA $V0)" = 0 ] && [ "$(bal $USDG $DEST)" = 30000000 ] && [ "$(bal $TSLA $DEST)" = 30000000000000000 ] && eq "$(policy_agent $V0)" $ZERO >/dev/null; then
    row ok "exit.sh --execute --self-submit (master 0)" "30 USDG + 0.03 TSLA to the destination, agent revoked"
  else row FAIL "exit.sh --self-submit" "$(tail -3 "$FORK_OUT/logs/exit-self.log" | tr '\n' ' ')"; fi
  if SUBROSA_EXIT_SENDER="$USER" run_exit "$FORK_OUT/logs/exit-again.log" "$L6" --to "$DEST" --index 0 --token "$TSLA" --execute --self-submit && grep -q "nothing left" "$FORK_OUT/logs/exit-again.log"; then
    row ok "exit.sh run again (master 0)" "nothing left"
  else row FAIL "exit.sh run again" "$(tail -2 "$FORK_OUT/logs/exit-again.log" | tr '\n' ' ')"; fi
  local d1; d1="$(bal $USDG $DEST)"
  if run_exit "$FORK_OUT/logs/exit-relayer.log" "$L6" --to "$DEST" --index 1 --execute --relayer "$RELAYER_URL" \
    && [ "$(bal $USDG $V1)" = 0 ] && [ "$(bal $USDG $DEST)" = "$((d1 + 12000000))" ] && eq "$(policy_agent $V1)" $ZERO >/dev/null; then
    row ok "exit.sh --execute --relayer (master 1, through the fork relayer)" "12 USDG out, agent revoked"
  else row FAIL "exit.sh --relayer" "$(tail -3 "$FORK_OUT/logs/exit-relayer.log" | tr '\n' ' ')"; fi
}

# ───────────────────────────── report ─────────────────────────────
report() {
  local f="$REPORT_DIR/fork-run-$(date -u +%Y-%m-%d).md" a
  {
    echo "# Subrosa fork run, $(date -u +%Y-%m-%d)"
    echo
    echo "**$PASS of $TOTAL passed.** Started $STARTED, ended $(date -u '+%Y-%m-%d %H:%M UTC')."
    echo
    echo "- Fork: anvil, Robinhood Chain mainnet (4663) state at block $FORK_BLOCK, run as chain id 31337 with --hardfork cancun."
    echo "- Deployed with the repo's own scripts/deploy/deploy.sh, queue-listings.sh and apply-listings.sh (config = config/4663.json"
    echo "  with fresh impersonated Safe/payees; listings = listings/4663.json with verifiedBy \"fork-run\")."
    echo "- Real contracts used: USDG, TSLA Stock Token and its issuer multiplier role, Chainlink TSLA/USD proxy, Uniswap v4"
    echo "  PoolManager and v3 SwapRouter02 pools, Lighter. Balances come from impersonating the Lighter proxy (a real holder)."
    echo "- Fork-only relaxation: stock feeds listed with maxStale 7 days (604800) instead of 26 h, because the registry's real"
    echo "  2-day timelock is warped on a chain whose feeds cannot move. All other values are the mainnet config."
    echo "- Senders: fresh impersonated addresses and throwaway keys made for this run. Anvil's default accounts are never used."
    echo "- ${USDG_DOMAIN:-USDG domain not checked}."
    echo "- Expected-failure rows are eth_call checks (no transaction): their tx and gas columns are empty."
    echo
    for a in $(cut -f1 "$ROWS" | awk '!s[$0]++' | tr ' ' '_'); do
      echo "## ${a//_/ }"; echo
      echo "| Step | Tx | Gas | Result |"; echo "|---|---|---|---|"
      awk -F'\t' -v A="${a//_/ }" '$1==A { tx=$3; if (tx!="-") tx="`" substr(tx,3,10) "…`"; printf "| %s | %s | %s | %s %s |\n", $2, tx, $4, ($5=="ok"?"pass":"**FAIL**"), $6 }' "$ROWS" \
        | sed 's/0x\([0-9a-fA-F]\{64\}\)/\1/g'
      echo
    done
    echo "## Failures"; echo
    if [ -n "$FAILS" ]; then printf '%s\n' "$FAILS"; else echo "None."; fi
    echo
    echo "Tx hashes are shortened (without 0x) so the file passes the public guard; full hashes are in scripts/fork/out/rows.tsv."
  } > "$f"
  say ""; say "report: $f"
}

if [ "$AGAIN" = 1 ]; then
  anvil_alive || die "no running fork: run without --again first"
  . "$ENV_FILE"; need_fork "$RPC"; load_addrs
  "$CAST" rpc evm_revert "$SNAP" --rpc-url "$RPC" >/dev/null || die "snapshot $SNAP is gone: run scripts/fork/down.sh and start fresh"
  SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"
  sed -i '' "s/^SNAP=.*/SNAP=$SNAP/" "$ENV_FILE"
  for v in SAFE DEP REPORTER OPS TREAS PERKS BURN; do impersonate "$(eval echo \$$v)"; done
else
  setup
fi
exercise
report
say ""
say "$PASS of $TOTAL passed"
[ "$PASS" = "$TOTAL" ]
