# Helpers for scripts/exit/test/test_*.sh (sourced). /bin/bash 3.2.
# Reuses the deploy test helpers (own anvil on a random free port, fresh temp folder, stops only its own pids).
set -eu
X_TEST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
X_DIR="$(cd "$X_TEST/.." && pwd -P)"
. "$X_DIR/../deploy/test/helpers.sh"
EXIT_SH="$X_DIR/exit.sh"
DERIVE_SH="$X_DIR/derive.sh"
BUN="${SUBROSA_BUN:-/opt/homebrew/bin/bun}"; [ -x "$BUN" ] || BUN="$HOME/.bun/bin/bun"
export SUBROSA_EXIT_OUT="$WORK/exit-out"
MOCK_PID=""; MOCK=""
x_cleanup() {
  if [ -n "$MOCK_PID" ]; then kill "$MOCK_PID" 2>/dev/null || true; wait "$MOCK_PID" 2>/dev/null || true; fi
  cleanup
}
trap x_cleanup EXIT

# a fixed, test-only account signature (65 bytes); never a real wallet's
TEST_SIG="$("$CAST" keccak exit-test-a)$("$CAST" keccak exit-test-b | cut -c3-)1b"
master_addr() { printf '%s\n{"op":"addr","indexes":[%s]}\n' "$TEST_SIG" "$1" | "$BUN" "$X_DIR/signer.ts" | "$JQ" -r '.addresses[0]'; }

setup_local() {
  start_anvil 31337
  /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/deploy.log" 2>&1 || fail "deploy: $(tail -3 "$WORK/deploy.log")"
  FAC="$(deployed_addr 31337 AgentVaultFactory)"; USDG="$(deployed_addr 31337 MockUSDG)"; TSLA="$(deployed_addr 31337 MockTSLA)"
  DEPS="$DEPLOY_DIR/31337.json"
}

setup_fork() {
  start_anvil fork
  [ "$("$CAST" chain-id --rpc-url "$RPC")" = "4663" ] || fail "fork is not 4663"
  use_test_config
  SAFE="$(new_actor)"; DEP="$(new_actor)"
  fill_owner_fields 4663 "$SAFE"
  echo 4663 | SUBROSA_ALLOW_DIRTY=1 SUBROSA_ARM=4663 SUBROSA_SENDER="$DEP" /bin/bash "$D_DIR/deploy.sh" 4663 "$RPC" > "$WORK/deploy.log" 2>&1 \
    || fail "fork deploy: $(tail -3 "$WORK/deploy.log")"
  FAC="$(deployed_addr 4663 AgentVaultFactory)"; DEPS="$DEPLOY_DIR/4663.json"
  USDG=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168
}

# open_vault <master> <label>: the master opens a vault with a live agent (anvil impersonation; no key needed)
open_vault() {
  local now agent salt
  impersonate "$1"
  agent="$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")"
  now="$("$CAST" block latest -f timestamp --rpc-url "$RPC")"
  salt="$("$CAST" keccak "$2")"
  send_as "$1" "$FAC" 'open(bytes32,(address,uint64,uint64,uint64,uint16))' "$salt" "($agent,$((now + 2592000)),1000000000,100000000,100)" || fail "open vault"
  "$CAST" call "$FAC" 'vaultOf(address,bytes32)(address)' "$1" "$salt" --rpc-url "$RPC"
}

# fund_local <token> <to> <amount>: mint to a fresh actor, then a real transfer (so a Transfer log exists)
fund_local() {
  local a; a="$(new_actor)"
  send_as "$a" "$1" 'mint(address,uint256)' "$a" "$3" || fail "mint"
  send_as "$a" "$1" 'transfer(address,uint256)' "$2" "$3" || fail "transfer"
}

# fund_fork_usdg <to> <amount>: real USDG on the fork: balance slot written for a fresh actor, who transfers it
fund_fork_usdg() {
  local a slot; a="$(new_actor)"
  slot="$("$CAST" index address "$a" 1)"
  "$CAST" rpc anvil_setStorageAt "$USDG" "$slot" "$("$CAST" to-uint256 "$2")" --rpc-url "$RPC" >/dev/null
  send_as "$a" "$USDG" 'transfer(address,uint256)' "$1" "$2" || fail "fork USDG transfer"
}

bal() { cnum "$1" 'balanceOf(address)(uint256)' "$2" --rpc-url "$RPC"; }
agent_of() { "$CAST" call "$1" 'policy()(address,uint64,uint64,uint64,uint16)' --rpc-url "$RPC" | sed -n 1p; }

# start_mock <state json>: local venue + relayer stand-in on a random port (MOCK=http://127.0.0.1:port)
start_mock() {
  local p i=0
  p="$(free_port)"; printf '%s' "$1" > "$WORK/mock-state.json"
  MOCK_RPC="$RPC" MOCK_FACTORY="$FAC" MOCK_RELAY_FROM="${MOCK_RELAY_FROM:-$(new_actor)}" MOCK_ARCUS_BRIDGE="$ARCUS_BRIDGE_T" \
    "$BUN" "$X_TEST/mock-venues.ts" "$p" "$WORK/mock-state.json" > "$WORK/mock.log" 2>&1 &
  MOCK_PID=$!; MOCK="http://127.0.0.1:$p"
  while ! curl -s "$MOCK/log" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || fail "mock did not start"; sleep 0.25; done
}
ARCUS_BRIDGE_T=0x14b107cf534239c59571b066cb6497a321da897c
venue_flags() { printf '%s' "--venues --hl-api $MOCK --arcus-api $MOCK --arcus-chain 4663 --arcus-bridge $ARCUS_BRIDGE_T --lighter-api $MOCK"; }

# run_exit <outfile> <confirm text> args...: the account signature and the confirmation come in on stdin
run_exit() {
  local out="$1" conf="$2"; shift 2
  printf '%s\n%s\n' "$TEST_SIG" "$conf" | /bin/bash "$EXIT_SH" --chain "$("$CAST" chain-id --rpc-url "$RPC")" --rpc "$RPC" --deployments "$DEPS" "$@" > "$out" 2>&1
}
last6() { printf '%s' "$1" | cut -c37-42; }

# venue_world: local chain, master 0 with a funded vault and money at all three venues (mock APIs). Lighter's L1
# contract is a stub that accepts any call and answers 0 (no Lighter contract exists on a local chain).
venue_world() {
  setup_local
  M0="$(master_addr 0)"; m0="$(lower "$M0")"
  V0="$(open_vault "$M0" w0)"; fund_local "$USDG" "$V0" 25000000
  STUB="$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")"
  "$CAST" rpc anvil_setCode "$STUB" 0x600060005260206000f3 --rpc-url "$RPC" >/dev/null
  start_mock "{\"hl\":{\"$m0\":\"12.5\"},\"arcus\":{\"$m0\":{\"1\":\"20.5\"}},\"lighter\":{\"$m0\":{\"index\":77,\"collateral\":\"5.25\"}}}"
  DEST="$(new_actor)"; USER="$(new_actor)"
  VFLAGS="$(venue_flags) --lighter-contract $STUB"
}
