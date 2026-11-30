#!/bin/bash
# Every Subrosa transaction on a local copy of Elysium mainnet (99901), against the real bridged USDC, Safe-less
# impersonated owners and the deployed (not listed) Uniswap adapters. Ends with "N of N passed" and a markdown report.
#   /bin/bash app/scripts/fork/run.sh [--report-dir DIR] [--again] [--stop]
#     (no flag)  start a fresh fork on a free port from 18545 (or SUBROSA_FORK_PORT), deploy with app/scripts/deploy/*.sh, list, run every step;
#                the fork stays up afterwards (pid in app/scripts/fork/out/anvil.pid; stop it with app/scripts/fork/down.sh)
#     --again    reuse the running fork: revert to the snapshot taken right after deploy + listing, run every step again
#     --stop     stop the fork (by its recorded pid) when the run ends
#     --setup-only  fork, deploy and list, then stop before the exercise (app/scripts/staging/up.sh uses it)
#   env SUBROSA_FORK_REAL_SAFE=1: the owner is a real Safe made on the fork by the real ProxyFactory from the 99901
#     safeOwners and threshold (saltNonce 0), not an impersonated address; owner calls still go out as that address.
#   env SUBROSA_FORK_REPORTER=<address>: the receipt book's reporter (staging gives the statements service's own).
# Safety: anvil runs with --chain-id 31337 (signatures made here cannot be replayed on 99901); every send goes to that
# local anvil only (need_fork); every sender is a fresh impersonated address or a throwaway key made for this run and
# kept in shell variables only. Anvil's default accounts are never used (they carry sweepers on live chains).
# W1 on Elysium lists USDC only at a fixed 1 USD and no adapter or venue (D45: no oracle on the chain), so vault swaps
# are refused here by design. USDC comes from the token's own L2 gateway (impersonated) calling bridgeMint, the way a
# HyperEVM deposit arrives; every step is a real transaction or an eth_call check.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
AGAIN=0; STOP=0; SETUP_ONLY=0; REPORT_DIR="$FORK_OUT"
while [ $# -gt 0 ]; do
  case "$1" in
    --again) AGAIN=1; shift ;;
    --stop) STOP=1; shift ;;
    --setup-only) SETUP_ONLY=1; shift ;;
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
  if anvil_alive; then die "a fork is already running (pid $(cat "$PID_FILE")): use --again, or app/scripts/fork/down.sh first"; fi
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
  step_check "fork up: chain 31337, 99901 state at block $FORK_BLOCK" \
    '[ "$("$CAST" codesize $USDC --rpc-url $RPC)" != 0 ] && [ "$(rd $USDC "decimals()(uint8)")" = 6 ] && [ "$("$CAST" codesize $POOL_MANAGER --rpc-url $RPC)" != 0 ] && [ "$("$CAST" codesize $MULTICALL3 --rpc-url $RPC)" != 0 ] && echo "USDC (6 decimals), PoolManager, Multicall3 have code; pid $(cat $PID_FILE), $RPC"'

  SAFE="$(new_actor)"; DEP="$(new_actor)"; REPORTER="${SUBROSA_FORK_REPORTER:-$(new_actor)}"
  if [ "${SUBROSA_FORK_REAL_SAFE:-0}" = 1 ]; then SAFE="$(real_safe "$DEP" 0)" || die "owner Safe: $SAFE"; impersonate "$SAFE"; fi
  OPS="$(new_actor)"; TREAS="$(new_actor)"; PERKS="$(new_actor)"
  BURN="$(jget "$CONTRACTS/script/config/99901.json" .payees.burn)" # the burn escrow Safe (D74), created by deploy.sh
  "$JQ" --arg s "$SAFE" --arg o "$OPS" --arg t "$TREAS" --arg p "$PERKS" --arg b "$BURN" \
    '.chainId=31337 | .safe=$s | .payees={ops:$o,treasury:$t,perks:$p,burn:$b}' "$CONTRACTS/script/config/99901.json" > "$CONFIG_DIR/31337.json"
  # the 99901 listing (USDC only), with verifiedBy filled and the receipt book the owner adds before mainnet
  "$JQ" --arg r "$REPORTER" --arg a "$(openssl rand -hex 32)" \
    '(.assets[] |= (.verifiedBy = "fork-run")) | .book = {salt: "subrosa-receipts-v1", reporter: $r, attestation: $a, rotationDelay: 604800}' \
    "$CONTRACTS/script/listings/99901.json" > "$LISTINGS_DIR/31337.json"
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
    '[ "$("$CAST" call $REG "asset(address)((bool,bool,uint8,address))" $USDC --rpc-url $RPC | tr -d "( ")" = "true,true,6,$ZERO)" ] && [ "$(rd $REG "priceUsd18(address)(uint256)" $USDC)" = 1000000000000000000 ] && [ "$(rd $REG "isAdapter(address)(bool)" $V4)" = false ] && [ "$(rd $REG "isAdapter(address)(bool)" $V3)" = false ] && echo "USDC listed at a fixed 1 USD; the v4 and v3 adapters are deployed but not listed (D45)"'
  BOOK="$(rd "$BOARD" 'bookId(address,bytes32)(bytes32)' "$SAFE" "$("$CAST" keccak subrosa-receipts-v1)")"
  step_check "receipt book opened by the Safe" 'eq "$("$CAST" call $BOARD "books(bytes32)(address,address,bytes32,uint64,uint64)" $BOOK --rpc-url $RPC | sed -n 2p)" $REPORTER && echo "reporter set, rotation delay 7 days"'

  SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"
  { echo "RPC=$RPC"; echo "FORK_BLOCK=$FORK_BLOCK"; echo "SNAP=$SNAP"
    for v in SAFE DEP REPORTER OPS TREAS PERKS BURN BOOK; do eval "echo $v=\$$v"; done; } > "$ENV_FILE"
}
D_SCRIPTS="$LIB_DIR"

# real_safe <sender> <saltNonce>: a Safe 1.4.1 (L2 singleton) made by the chain's real ProxyFactory with the 99901
# safeOwners, safeThreshold and fallback handler; prints its address once it has code. CREATE2: the sender does not matter.
real_safe() {
  local C="$CONTRACTS/script/config/99901.json" owners init addr
  owners="[$("$JQ" -r '.safeOwners | join(",")' "$C")]"
  init="$("$CAST" calldata 'setup(address[],uint256,address,bytes,address,address,uint256,address)' "$owners" "$(jget "$C" .safeThreshold)" "$ZERO" 0x "$(jget "$C" .safeFallbackHandler)" "$ZERO" 0 "$ZERO")"
  addr="$("$CAST" call --from "$1" "$(jget "$C" .safeProxyFactory)" 'createProxyWithNonce(address,bytes,uint256)(address)' "$(jget "$C" .safeSingletonL2)" "$init" "$2" --rpc-url "$RPC")" || { echo "createProxyWithNonce call failed"; return 1; }
  tx "$1" "$(jget "$C" .safeProxyFactory)" 'createProxyWithNonce(address,bytes,uint256)' "$(jget "$C" .safeSingletonL2)" "$init" "$2" || { echo "createProxyWithNonce: $LAST_ERR"; return 1; }
  [ "$("$CAST" codesize "$addr" --rpc-url "$RPC")" != 0 ] || { echo "no code at $addr"; return 1; }
  [ "$(rd "$addr" 'getThreshold()(uint256)')" = "$(jget "$C" .safeThreshold)" ] || { echo "threshold mismatch at $addr"; return 1; }
  "$CAST" to-check-sum-address "$addr"
}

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
  ZX="$(deployed_addr 31337 ZeroExAdapter)" # empty on Elysium: 0x is not confirmed there (config allowanceHolder unset)
}

# ───────────────────────────── signing helpers (throwaway fork keys, never printed) ─────────────────────────────
POL_T='(address,uint64,uint64,uint64,uint16)'
DEAD=0x000000000000000000000000000000000000dEaD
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
sig_bind() { # <pk> <owner> <vault> <hlAccount> <registrar> <deadline>: BindHyperCore, the owner's shared nonce
  sign_digest "$1" "$(fac_digest 'f(bytes32,address,address,address,uint256,uint256)' "$(rd "$FAC" 'BIND_TYPEHASH()(bytes32)')" "$3" "$4" "$5" "$(fnonce "$2")" "$6")"
}
fund() { mint_usdc "$1" "$2"; } # fund <to> <amount>: real USDC, bridge-minted by its gateway
bound() { "$CAST" call "$1" 'hyperCoreBinding()(address,address)' --rpc-url "$RPC" | tr '\n' ',' | sed 's/,$//'; }
policy_agent() { "$CAST" call "$1" 'policy()(address,uint64,uint64,uint64,uint16)' --rpc-url "$RPC" | sed -n 1p; }

# ───────────────────────────── exercise: every user and admin transaction ─────────────────────────────
exercise() {
  local now dl
  area "Funding (real USDC, fresh holders)"
  OWNER_A_PK="$(newkey)"; OWNER_A="$(addr_of "$OWNER_A_PK")"; impersonate "$OWNER_A"
  OWNER_B_PK="$(newkey)"; OWNER_B="$(addr_of "$OWNER_B_PK")"; impersonate "$OWNER_B"
  OWNER_C_PK="$(newkey)"; OWNER_C="$(addr_of "$OWNER_C_PK")"; impersonate "$OWNER_C"
  AGENT="$(new_actor)"; AGENT2="$(new_actor)"; RELAY_EOA="$(new_actor)"; STRANGER="$(new_actor)"
  HOLDER="$(new_actor)"; GW="$("$CAST" call "$USDC" 'l2Gateway()(address)' --rpc-url "$RPC")"; impersonate "$GW"
  step_tx "the USDC gateway bridge-mints 161,000 USDC to a fresh holder (as a HyperEVM deposit would)" 'eq "$(bal $USDC $HOLDER)" 161000000000 && echo "gateway $GW; symbol $(rd $USDC "symbol()(string)")"' -- "$GW" "$USDC" 'bridgeMint(address,uint256)' "$HOLDER" 161000000000
  step_tx "USDC 100,000 from the holder to owner A" 'eq "$(bal $USDC $OWNER_A)" 100000000000 && echo "owner A holds 100,000 USDC"' -- "$HOLDER" "$USDC" 'transfer(address,uint256)' "$OWNER_A" 100000000000
  step_tx "USDC 1,000 from the holder to owner B" 'eq "$(bal $USDC $OWNER_B)" 1000000000 && echo ok' -- "$HOLDER" "$USDC" 'transfer(address,uint256)' "$OWNER_B" 1000000000
  step_tx "USDC 60,000 from the holder to owner C" 'eq "$(bal $USDC $OWNER_C)" 60000000000 && echo ok' -- "$HOLDER" "$USDC" 'transfer(address,uint256)' "$OWNER_C" 60000000000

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
  step_tx "(a) plain transfer of 1 USDC into the EMPTY predicted vault address" 'eq "$("$CAST" codesize $VC --rpc-url $RPC)" 0 && eq "$(bal $USDC $VC)" 1000000 && echo "no code yet, 1 USDC held"' \
    -- "$OWNER_C" "$USDC" 'transfer(address,uint256)' "$VC" 1000000
  step_tx "(a) open on top of the early money" 'eq "$(bal $USDC $VC)" 1000000 && eq "$(rd $VC "headroomUsd6()(uint256)")" 5000000000 && echo "1 USDC kept, headroom untouched at 5,000"' \
    -- "$OWNER_C" "$FAC" "open(bytes32,$POL_T)" "$SALT_C" "$POL"
  step_tx "(a) tiny deposit: 1 unit (0.000001 USDC)" 'eq "$(bal $USDC $VC)" 1000001 && echo "balance 1.000001"' -- "$OWNER_C" "$USDC" 'transfer(address,uint256)' "$VC" 1
  step_tx "(a) large deposit: 50,000 USDC" 'eq "$(bal $USDC $VC)" 50001000001 && eq "$(rd $VC "headroomUsd6()(uint256)")" 5000000000 && echo "balance 50,001.000001; headroom unchanged"' \
    -- "$OWNER_C" "$USDC" 'transfer(address,uint256)' "$VC" 50000000000
  local c0; c0="$(bal $USDC $OWNER_C)"
  step_tx "(a) owner withdraws everything (max) incl. the pre-open money" 'eq "$(bal $USDC $VC)" 0 && eq "$(bal $USDC $OWNER_C)" "$(echo "$c0 + 50001000001" | bc)" && echo "all 50,001.000001 back, to the unit"' \
    -- "$OWNER_C" "$VC" 'withdraw(address,address,uint256)' "$USDC" "$OWNER_C" "$MAXU"
  step_tx "(b) first deposit only: 1,000 USDC into vault A" 'eq "$(bal $USDC $VA)" 1000000000 && echo "vault A 1,000 USDC"' -- "$OWNER_A" "$USDC" 'transfer(address,uint256)' "$VA" 1000000000
  step_tx "deposit 500 USDC into vault B" 'eq "$(bal $USDC $VB)" 500000000 && echo ok' -- "$OWNER_B" "$USDC" 'transfer(address,uint256)' "$VB" 500000000

  area "Agent limits (W1: no adapter listed, D45)"
  expect_revert "stranger calls swap" 'NotAgent()' "$STRANGER" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDC" "$DEAD" 25000000 0x
  expect_revert "agent swaps through the deployed, unlisted v4 adapter" 'NotAdapter()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDC" "$DEAD" 25000000 0x
  expect_revert "agent swaps through the deployed, unlisted v3 adapter" 'NotAdapter()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V3" "$USDC" "$DEAD" 25000000 0x
  expect_revert "agent withdraws" 'NotOwner()' "$AGENT" "$VA" 'withdraw(address,address,uint256)' "$USDC" "$AGENT" 1

  area "HyperCore binding (store-only, D47)"
  local HL_A HL_B REGR BT u0 nB
  HL_A="$(new_actor)"; HL_B="$(new_actor)"; REGR="$(new_actor)"
  BT="$("$CAST" keccak 'HyperCoreAccountBound(address,address)')"
  step_check "BIND_TYPEHASH is BindHyperCore(address vault,address hlAccount,address registrar,uint256 nonce,uint256 deadline)" \
    'eq "$(rd $FAC "BIND_TYPEHASH()(bytes32)")" "$("$CAST" keccak "BindHyperCore(address vault,address hlAccount,address registrar,uint256 nonce,uint256 deadline)")" && echo ok'
  u0="$(bal $USDC $VA)"
  step_tx "owner binds a HyperCore account (direct)" 'eq "$(rd $VA "hlAccount()(address)")" $HL_A && eq "$(rd $VA "hlRegistrar()(address)")" $REGR && eq "$(bound $VA)" "$HL_A,$REGR" && eq "$(bal $USDC $VA)" $u0 && "$CAST" receipt $LAST_TX --json --rpc-url $RPC | "$JQ" -e --arg t $BT "[.logs[].topics[0]] | index(\$t) != null" >/dev/null && echo "bound, HyperCoreAccountBound emitted, no funds moved"' \
    -- "$OWNER_A" "$VA" 'bindHyperCoreAccount(address,address)' "$HL_A" "$REGR"
  expect_revert "bind with only the account set" 'BadBinding()' "$OWNER_A" "$VA" 'bindHyperCoreAccount(address,address)' "$HL_A" "$ZERO"
  expect_revert "bind with only the registrar set" 'BadBinding()' "$OWNER_A" "$VA" 'bindHyperCoreAccount(address,address)' "$ZERO" "$REGR"
  expect_revert "stranger binds" 'NotOwner()' "$STRANGER" "$VA" 'bindHyperCoreAccount(address,address)' "$STRANGER" "$STRANGER"
  expect_revert "agent binds" 'NotOwner()' "$AGENT" "$VA" 'bindHyperCoreAccount(address,address)' "$AGENT" "$AGENT"
  nB="$(fnonce "$OWNER_B")"
  SIG="$(sig_bind "$OWNER_B_PK" "$OWNER_B" "$VB" "$HL_B" "$REGR" "$dl")"
  step_tx "bindHyperCoreAccountBySig (relayed, the owner's shared nonce)" 'eq "$(bound $VB)" "$HL_B,$REGR" && eq "$(fnonce $OWNER_B)" $((nB + 1)) && echo "bound; owner B nonce $nB -> $((nB + 1))"' \
    -- "$RELAY_EOA" "$FAC" 'bindHyperCoreAccountBySig(address,address,address,uint256,bytes)' "$VB" "$HL_B" "$REGR" "$dl" "$SIG"
  expect_revert "bindHyperCoreAccountBySig replayed" 'BadSigner()' "$RELAY_EOA" "$FAC" 'bindHyperCoreAccountBySig(address,address,address,uint256,bytes)' "$VB" "$HL_B" "$REGR" "$dl" "$SIG"
  SIG="$(sig_bind "$OWNER_A_PK" "$OWNER_B" "$VB" "$STRANGER" "$STRANGER" "$dl")"
  expect_revert "bindHyperCoreAccountBySig signed by another key" 'BadSigner()' "$RELAY_EOA" "$FAC" 'bindHyperCoreAccountBySig(address,address,address,uint256,bytes)' "$VB" "$STRANGER" "$STRANGER" "$dl" "$SIG"
  SIG="$(sig_bind "$OWNER_B_PK" "$OWNER_B" "$VB" "$HL_A" "$REGR" $((now - 1)))"
  expect_revert "bindHyperCoreAccountBySig past deadline" 'Expired()' "$RELAY_EOA" "$FAC" 'bindHyperCoreAccountBySig(address,address,address,uint256,bytes)' "$VB" "$HL_A" "$REGR" $((now - 1)) "$SIG"
  # one nonce per owner across every signed action: the next withdraw signature takes the nonce after the binding
  SIG="$(sig_withdraw "$OWNER_B_PK" "$OWNER_B" "$VB" "$USDC" "$OWNER_B" 1 "$dl")"
  step_tx "a withdraw signed after the binding uses the next shared nonce" 'eq "$(fnonce $OWNER_B)" $((nB + 2)) && echo "owner B nonce $((nB + 2))"' \
    -- "$RELAY_EOA" "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDC" "$OWNER_B" 1 "$dl" "$SIG"

  area "Withdraw"
  local a0; a0="$(bal $USDC $OWNER_A)"; u0="$(bal $USDC $VA)"
  step_tx "owner withdraws 100 USDC (direct)" 'eq "$(bal $USDC $OWNER_A)" "$((a0 + 100000000))" && eq "$(bal $USDC $VA)" "$((u0 - 100000000))" && echo ok' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$USDC" "$OWNER_A" 100000000
  local b0; b0="$(bal $USDC $OWNER_B)"
  SIG="$(sig_withdraw "$OWNER_B_PK" "$OWNER_B" "$VB" "$USDC" "$OWNER_B" 200000000 "$dl")"
  step_tx "withdrawBySig 200 USDC (relayed)" 'eq "$(bal $USDC $OWNER_B)" "$((b0 + 200000000))" && echo ok' -- "$RELAY_EOA" "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDC" "$OWNER_B" 200000000 "$dl" "$SIG"
  expect_revert "stranger withdraws" 'NotOwner()' "$STRANGER" "$VA" 'withdraw(address,address,uint256)' "$USDC" "$STRANGER" 1
  SIG="$(sig_withdraw "$OWNER_A_PK" "$OWNER_B" "$VB" "$USDC" "$STRANGER" 1 "$dl")"
  expect_revert "withdrawBySig signed by another key" 'BadSigner()' "$RELAY_EOA" "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDC" "$STRANGER" 1 "$dl" "$SIG"

  area "Revoke, agent add, close"
  step_tx "owner revokes the agent (direct); the HyperCore binding is cleared" 'eq "$(policy_agent $VA)" $ZERO && [ "$(rd $VA "agentLive()(bool)")" = false ] && eq "$(rd $VA "hlAccount()(address)")" $ZERO && eq "$(rd $VA "hlRegistrar()(address)")" $ZERO && echo "agent zero, not live; hlAccount and hlRegistrar zero"' -- "$OWNER_A" "$VA" 'revoke()'
  expect_revert "revoked agent tries a swap" 'NotAgent()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDC" "$DEAD" 5000000 0x
  SIG="$(sig_revoke "$OWNER_B_PK" "$OWNER_B" "$VB" "$dl")"
  step_tx "revokeBySig (relayed); the HyperCore binding is cleared" 'eq "$(policy_agent $VB)" $ZERO && eq "$(rd $VB "hlAccount()(address)")" $ZERO && eq "$(rd $VB "hlRegistrar()(address)")" $ZERO && echo "agent zero; binding cleared"' -- "$RELAY_EOA" "$FAC" 'revokeBySig(address,uint256,bytes)' "$VB" "$dl" "$SIG"
  now="$(now_ts)"
  step_tx "owner adds a new agent, live for 1 hour" 'eq "$(policy_agent $VA)" $AGENT2 && [ "$(rd $VA "agentLive()(bool)")" = true ] && echo "agent 2 live"' -- "$OWNER_A" "$VA" "setPolicy($POL_T)" "($AGENT2,$((now + 3600)),5000000000,2000000000,300)"
  expect_revert "new agent passes the agent check (stops at the unlisted adapter)" 'NotAdapter()' "$AGENT2" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDC" "$DEAD" 2000000 0x
  expect_revert "old agent stays out" 'NotAgent()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDC" "$DEAD" 2000000 0x
  step_tx "owner binds again after the revoke" 'eq "$(bound $VA)" "$HL_A,$REGR" && echo ok' -- "$OWNER_A" "$VA" 'bindHyperCoreAccount(address,address)' "$HL_A" "$REGR"
  step_tx "owner clears the binding with (0, 0)" 'eq "$(bound $VA)" "$ZERO,$ZERO" && echo "cleared"' -- "$OWNER_A" "$VA" 'bindHyperCoreAccount(address,address)' "$ZERO" "$ZERO"
  warp 3700
  expect_revert "agent key dead after agentUntil (+1 h)" 'AgentExpired()' "$AGENT2" "$VA" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDC" "$DEAD" 2000000 0x
  a0="$(bal $USDC $OWNER_A)"; u0="$(bal $USDC $VA)"
  step_tx "close: withdraw all USDC (max)" 'eq "$(bal $USDC $VA)" 0 && eq "$(bal $USDC $OWNER_A)" "$((a0 + u0))" && echo "$u0 units back"' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$USDC" "$OWNER_A" "$MAXU"
  step_tx "close: revoke" 'eq "$(policy_agent $VA)" $ZERO && echo "vault A empty, no agent"' -- "$OWNER_A" "$VA" 'revoke()'
  step_tx "withdraw on an empty vault (max) is a no-op, not a revert" 'eq "$(bal $USDC $VA)" 0 && echo ok' -- "$OWNER_A" "$VA" 'withdraw(address,address,uint256)' "$USDC" "$OWNER_A" "$MAXU"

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
  step_tx "Safe queues plan 1 (20 USDC / 30 days)" 'echo queued' -- "$SAFE" "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 1 "$P1"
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
  step_tx "Safe queues the v4 adapter (removed below)" 'echo queued' -- "$SAFE" "$REG" 'queueAdapter(address)' "$V4"
  warp 172800
  step_tx "anyone applies the delay after eta" 'eq "$(rd $REG "delay()(uint64)")" 259200 && echo "delay 3 days"' -- "$STRANGER" "$REG" 'applyDelay()'
  step_tx "Safe queues delay 2 days again" 'echo queued' -- "$SAFE" "$REG" 'queueDelay(uint64)' 172800
  step_tx "Safe cancels the queued delay" 'eq "$(rd $REG "pendingDelayEta()(uint64)")" 0 && echo ok' -- "$SAFE" "$REG" 'cancelQueuedDelay()'
  expect_revert "apply a cancelled delay" 'NotQueued()' "$STRANGER" "$REG" 'applyDelay()'
  step_tx "Safe removes the queued v4 adapter (instant)" 'eq "$(rd $REG "pendingAdapter(address)(uint64)" $V4)" 0 && echo "removal is instant"' -- "$SAFE" "$REG" 'removeAdapter(address)' "$V4"
  expect_revert "apply a removed adapter" 'NotQueued()' "$STRANGER" "$REG" 'applyAdapter(address)' "$V4"
  step_tx "Safe delists USDC (instant)" '[ "$("$CAST" call $REG "asset(address)((bool,bool,uint8,address))" $USDC --rpc-url $RPC | tr -d "( " | cut -d, -f1)" = false ] && echo "USDC no longer listed"' -- "$SAFE" "$REG" 'delistAsset(address)' "$USDC"
  local bD; bD="$(bal $USDC $OWNER_B)"; u0="$(bal $USDC $VB)"
  step_tx "owner withdraws after the delist (exit never gated)" 'eq "$(bal $USDC $VB)" 0 && eq "$(bal $USDC $OWNER_B)" $((bD + u0)) && echo "$u0 units back with USDC delisted"' -- "$OWNER_B" "$VB" 'withdraw(address,address,uint256)' "$USDC" "$OWNER_B" "$MAXU"
  expect_revert "a delisted asset cannot be listed again instantly" 'NotQueued()' "$STRANGER" "$REG" 'applyAsset(address)' "$USDC"
  step_tx "Safe queues USDC again (listing waits the registry delay)" 'eq "$(rd $REG "delay()(uint64)")" 259200 && echo "queued, due in 3 days"' -- "$SAFE" "$REG" 'queueAsset(address,(bool,bool,uint8,address))' "$USDC" "(true,true,6,$ZERO)"
  expect_revert "apply the USDC listing early" 'TooEarly()' "$STRANGER" "$REG" 'applyAsset(address)' "$USDC"
  area "Subscriptions"
  step_tx "anyone applies plan 1 after 2 days" 'echo "plan 1 active"' -- "$STRANGER" "$ROUTER" 'applyPlan(uint8)' 1
  expect_revert "apply cancelled plan 2" 'NotQueued()' "$STRANGER" "$ROUTER" 'applyPlan(uint8)' 2
  step_tx "anyone applies the new payees" 'eq "$(rd $ROUTER "ops()(address)")" $NEWOPS && echo ok' -- "$STRANGER" "$ROUTER" 'applyPayees()'
  local TAG o0 t0s p0 b0s; TAG="$("$CAST" keccak sub-acct-1)"
  step_check "the router pays in USDC" 'eq "$(rd $ROUTER "usdc()(address)")" $USDC && echo "router.usdc() = $USDC"'
  step_tx "subscriber approves the router (USDC)" 'echo ok' -- "$OWNER_C" "$USDC" 'approve(address,uint256)' "$ROUTER" 60000000
  o0="$(bal $USDC $NEWOPS)"; t0s="$(bal $USDC $TREAS)"; p0="$(bal $USDC $PERKS)"; b0s="$(bal $USDC $BURN)"; now="$(now_ts)"
  step_tx "subscribe: pay plan 1 x 2 periods (40 USDC)" 'eq "$(bal $USDC $NEWOPS)" $((o0 + 32000000)) && eq "$(bal $USDC $TREAS)" $((t0s + 4000000)) && eq "$(bal $USDC $PERKS)" $((p0 + 2000000)) && eq "$(bal $USDC $BURN)" $((b0s + 2000000)) && [ "$(rd $ROUTER "paidUntil(bytes32)(uint64)" $TAG)" -ge $((now + 5184000)) ] && echo "split 32 / 4 / 2 / 2 USDC; paid 60 days"' \
    -- "$OWNER_C" "$ROUTER" 'pay(bytes32,uint8,uint8,uint256)' "$TAG" 1 2 40000000
  expect_revert "pay 13 periods" 'BadPeriods()' "$OWNER_C" "$ROUTER" 'pay(bytes32,uint8,uint8,uint256)' "$TAG" 1 13 1000000000
  step_tx "Safe deactivates plan 1 (subscription closed for new payments)" 'echo ok' -- "$SAFE" "$ROUTER" 'deactivatePlan(uint8)' 1
  expect_revert "pay a deactivated plan" 'BadPlan()' "$OWNER_C" "$ROUTER" 'pay(bytes32,uint8,uint8,uint256)' "$TAG" 1 1 20000000

  area "Receipts"
  warp 604800
  step_tx "anyone applies the rotation after 7 days" 'eq "$("$CAST" call $BOARD "books(bytes32)(address,address,bytes32,uint64,uint64)" $BOOK --rpc-url $RPC | sed -n 2p)" $NEWREP && echo "new reporter"' -- "$STRANGER" "$BOARD" 'applyRotation(bytes32)' "$BOOK"
  # the run ends with USDC listed again, through the timelock (the saved state is the base for the demo videos)
  step_tx "anyone applies the USDC listing after the delay" '[ "$("$CAST" call $REG "asset(address)((bool,bool,uint8,address))" $USDC --rpc-url $RPC | tr -d "( ")" = "true,true,6,$ZERO)" ] && echo "USDC listed again at a fixed 1 USD"' -- "$STRANGER" "$REG" 'applyAsset(address)' "$USDC"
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
  "$BUN" "$FORK_LIB/relayer.ts" "$port" "$RPC" "$FAC" "$USDC" > "$FORK_OUT/logs/relayer.out" 2> "$FORK_OUT/logs/relayer.log" &
  RELAYER_PID=$!
  i=0; while ! "$CURL" -s "$RELAYER_URL/v1/health" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || break; sleep 0.5; done
  RADDR="$(head -1 "$FORK_OUT/logs/relayer.out")"
  "$CAST" rpc anvil_setBalance "$RADDR" 0xDE0B6B3A7640000 --rpc-url "$RPC" >/dev/null
  step_check "relayer up (real createRelayer, fresh in-memory hot wallet)" '[ "$("$CURL" -s $RELAYER_URL/v1/health | "$JQ" -r .chainId)" = 31337 ] && echo "chain 31337, signer mounted"'
  local OWNER_D_PK OWNER_D SALT_D VD now dl pol sig d0
  OWNER_D_PK="$(newkey)"; OWNER_D="$(addr_of "$OWNER_D_PK")"; impersonate "$OWNER_D"
  fund "$OWNER_D" 50000000 || true
  SALT_D="$("$CAST" keccak fork-d)"; VD="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$OWNER_D" "$SALT_D")"
  step_tx "first money for the relayed open: 10 USDC into the predicted vault" 'eq "$(bal $USDC $VD)" 10000000 && echo ok' -- "$OWNER_D" "$USDC" 'transfer(address,uint256)' "$VD" 10000000
  now="$(now_ts)"; dl=$((now + 3600))
  pol="($AGENT,$((now + 2592000)),5000000000,2000000000,300)"
  sig="$(sig_open "$OWNER_D_PK" "$OWNER_D" "$SALT_D" "$pol" "$dl")"
  relay_step "relayed open (POST /v1/relay kind open)" \
    "{\"kind\":\"open\",\"args\":{\"owner\":\"$OWNER_D\",\"salt\":\"$SALT_D\",\"deadline\":\"$dl\",\"policy\":{\"agent\":\"$AGENT\",\"agentUntil\":\"$((now + 2592000))\",\"dayCapUsd6\":\"5000000000\",\"maxTradeUsd6\":\"2000000000\",\"maxSlippageBps\":300}},\"sig\":\"$sig\"}" \
    'eq "$(rd $FAC "ownerOf(address)(address)" $VD)" $OWNER_D && echo "vault $VD"'
  d0="$(bal $USDC $OWNER_D)"
  sig="$(sig_withdraw "$OWNER_D_PK" "$OWNER_D" "$VD" "$USDC" "$OWNER_D" 4000000 "$dl")"
  relay_step "relayed withdraw 4 USDC" "{\"kind\":\"withdraw\",\"args\":{\"vault\":\"$VD\",\"token\":\"$USDC\",\"to\":\"$OWNER_D\",\"amount\":\"4000000\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" \
    'eq "$(bal $USDC $OWNER_D)" $((d0 + 4000000)) && echo ok'
  local HL_D REG_D; HL_D="$(new_actor)"; REG_D="$(new_actor)"
  sig="$(sig_bind "$OWNER_D_PK" "$OWNER_D" "$VD" "$HL_D" "$REG_D" "$dl")"
  relay_step "relayed bind (POST /v1/relay kind bind)" "{\"kind\":\"bind\",\"args\":{\"vault\":\"$VD\",\"hlAccount\":\"$HL_D\",\"registrar\":\"$REG_D\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" \
    'eq "$(bound $VD)" "$HL_D,$REG_D" && echo "bound by bindHyperCoreAccountBySig"'
  sig="$(sig_revoke "$OWNER_D_PK" "$OWNER_D" "$VD" "$dl")"
  relay_step "relayed revoke" "{\"kind\":\"revoke\",\"args\":{\"vault\":\"$VD\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" 'eq "$(policy_agent $VD)" $ZERO && echo ok'
  local res; res="$(relay_post "{\"kind\":\"revoke\",\"args\":{\"vault\":\"$VD\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}" 2>&1 || true)"
  case "$res" in *'"state"'*|*nonce_used*|*bad_sig*) row ok "relayer: replayed revoke signature" "answered without a new send: $(printf '%s' "$res" | cut -c1-90)";; *) row FAIL "relayer: replayed revoke signature" "$res";; esac

  area "App: exit script (app/scripts/exit/exit.sh) on the fork"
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
  fund "$V0" 30000000 || true
  fund "$V1" 12000000 || true
  step_check "exit vaults for derived masters 0 and 1 funded with real USDC" '[ "$(bal $USDC $V0)" = 30000000 ] && [ "$(bal $USDC $V1)" = 12000000 ] && echo ok'
  run_exit() { local o="$1" c="$2"; shift 2; printf '%s\n%s\n' "$EXIT_SIG" "$c" | /bin/bash "$X/exit.sh" --chain 31337 --rpc "$RPC" --deployments "$DEPLOY_DIR/31337.json" --usdc "$USDC" "$@" > "$o" 2>&1; }
  local L6; L6="$(printf '%s' "$DEST" | cut -c37-42)"
  if run_exit "$FORK_OUT/logs/exit-dry.log" "" --to "$DEST" --index 0 && [ "$(bal $USDC $V0)" = 30000000 ]; then row ok "exit.sh dry run (master 0)" "$(grep -c . "$FORK_OUT/logs/exit-dry.log") lines, nothing sent"
  else row FAIL "exit.sh dry run" "$(tail -2 "$FORK_OUT/logs/exit-dry.log" | tr '\n' ' ')"; fi
  if SUBROSA_EXIT_SENDER="$USER" run_exit "$FORK_OUT/logs/exit-self.log" "$L6" --to "$DEST" --index 0 --execute --self-submit \
    && [ "$(bal $USDC $V0)" = 0 ] && [ "$(bal $USDC $DEST)" = 30000000 ] && eq "$(policy_agent $V0)" $ZERO >/dev/null; then
    row ok "exit.sh --execute --self-submit (master 0)" "30 USDC to the destination, agent revoked"
  else row FAIL "exit.sh --self-submit" "$(tail -3 "$FORK_OUT/logs/exit-self.log" | tr '\n' ' ')"; fi
  if SUBROSA_EXIT_SENDER="$USER" run_exit "$FORK_OUT/logs/exit-again.log" "$L6" --to "$DEST" --index 0 --execute --self-submit && grep -q "nothing left" "$FORK_OUT/logs/exit-again.log"; then
    row ok "exit.sh run again (master 0)" "nothing left"
  else row FAIL "exit.sh run again" "$(tail -2 "$FORK_OUT/logs/exit-again.log" | tr '\n' ' ')"; fi
  local d1; d1="$(bal $USDC $DEST)"
  if run_exit "$FORK_OUT/logs/exit-relayer.log" "$L6" --to "$DEST" --index 1 --execute --relayer "$RELAYER_URL" \
    && [ "$(bal $USDC $V1)" = 0 ] && [ "$(bal $USDC $DEST)" = "$((d1 + 12000000))" ] && eq "$(policy_agent $V1)" $ZERO >/dev/null; then
    row ok "exit.sh --execute --relayer (master 1, through the fork relayer)" "12 USDC out, agent revoked"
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
    echo "- Fork: anvil, Elysium mainnet (99901) state at block $FORK_BLOCK, run as chain id 31337 with --hardfork cancun."
    echo "- Deployed with the repo's own app/scripts/deploy/deploy.sh, queue-listings.sh and apply-listings.sh (config = config/99901.json"
    echo "  with fresh impersonated Safe/payees; listings = listings/99901.json, USDC only, with verifiedBy \"fork-run\" and a receipt book)."
    echo "- Real contracts used: bridged USDC (0xb47c...0B65), the Uniswap v4 PoolManager and v3 SwapRouter02 the adapters are built"
    echo "  against (deployed, not listed: D45). USDC: bridge-minted by the token's own L2 gateway (impersonated), as a deposit would arrive."
    echo "- Senders: fresh impersonated addresses and throwaway keys made for this run. Anvil's default accounts are never used."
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
    echo "Tx hashes are shortened (without 0x) so the file passes the public guard; full hashes are in app/scripts/fork/out/rows.tsv."
  } > "$f"
  say ""; say "report: $f"
}

if [ "$AGAIN" = 1 ]; then
  anvil_alive || die "no running fork: run without --again first"
  . "$ENV_FILE"; need_fork "$RPC"; load_addrs
  "$CAST" rpc evm_revert "$SNAP" --rpc-url "$RPC" >/dev/null || die "snapshot $SNAP is gone: run app/scripts/fork/down.sh and start fresh"
  SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"
  sed -i '' "s/^SNAP=.*/SNAP=$SNAP/" "$ENV_FILE"
  for v in SAFE DEP REPORTER OPS TREAS PERKS BURN; do impersonate "$(eval echo \$$v)"; done
else
  setup
fi
if [ "$SETUP_ONLY" = 1 ]; then say ""; say "setup only: $PASS of $TOTAL passed; fork $RPC (env $ENV_FILE)"; [ "$PASS" = "$TOTAL" ]; exit $?; fi
exercise
report
say ""
say "$PASS of $TOTAL passed"
[ "$PASS" = "$TOTAL" ]
