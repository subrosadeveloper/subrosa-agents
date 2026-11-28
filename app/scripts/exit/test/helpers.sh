# Helpers for app/scripts/exit/test/test_*.sh (sourced). /bin/bash 3.2.
# Reuses the deploy test helpers (own anvil on a random free port, fresh temp folder, stops only its own pids).
set -eu
X_TEST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
X_DIR="$(cd "$X_TEST/.." && pwd -P)"
. "$X_DIR/../deploy/test/helpers.sh"
# SUBROSA_TEST_PORTS="LO HI": take ports only from that range (parallel agents on one machine keep apart)
if [ -n "${SUBROSA_TEST_PORTS:-}" ]; then
  free_port() {
    local lo hi p
    lo="${SUBROSA_TEST_PORTS% *}"; hi="${SUBROSA_TEST_PORTS#* }"; p="$lo"
    while [ "$p" -le "$hi" ]; do
      if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1 && ! grep -qx "$p" "$WORK/.ports" 2>/dev/null; then
        echo "$p" >> "$WORK/.ports"; echo "$p"; return 0
      fi
      p=$((p + 1))
    done
    fail "no free port in $SUBROSA_TEST_PORTS"
  }
fi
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
  FAC="$(deployed_addr 31337 AgentVaultFactory)"
  USDC="$(deployed_addr 31337 MockUSDC)"
  # a second token that emits no Transfer log on mint (named with --token, as a user would): a copy of the USDC mock's
  # code at a fresh address (empty storage, unrestricted mint)
  TOK2="$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")"
  "$CAST" rpc anvil_setCode "$TOK2" "$("$CAST" code "$USDC" --rpc-url "$RPC")" --rpc-url "$RPC" >/dev/null
  DEPS="$DEPLOY_DIR/31337.json"
}

setup_fork() {
  start_anvil fork
  [ "$("$CAST" chain-id --rpc-url "$RPC")" = "99901" ] || fail "fork is not Elysium 99901"
  use_test_config
  SAFE="$(new_actor)"; DEP="$(new_actor)"
  fill_owner_fields 99901 "$SAFE"
  echo 99901 | SUBROSA_ALLOW_DIRTY=1 SUBROSA_ARM=99901 SUBROSA_SENDER="$DEP" /bin/bash "$D_DIR/deploy.sh" 99901 "$RPC" > "$WORK/deploy.log" 2>&1 \
    || fail "fork deploy: $(tail -3 "$WORK/deploy.log")"
  FAC="$(deployed_addr 99901 AgentVaultFactory)"; DEPS="$DEPLOY_DIR/99901.json"
  USDC=0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65 # canonical bridged USDC (elysium-facts 3.1)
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

# fund_fork_usdc <to> <amount>: real USDC on the fork. A fresh actor's balance is written at slot 51 (_balances of the
# OpenZeppelin upgradeable ERC20 under the Arbitrum bridge token), checked by reading it back; then it transfers.
fund_fork_usdc() {
  local a slot; a="$(new_actor)"
  slot="$("$CAST" index address "$a" 51)"
  "$CAST" rpc anvil_setStorageAt "$USDC" "$slot" "$("$CAST" to-uint256 "$2")" --rpc-url "$RPC" >/dev/null
  [ "$(bal "$USDC" "$a")" = "$2" ] || fail "fork USDC balance slot 51 did not take (bridge token layout changed?)"
  send_as "$a" "$USDC" 'transfer(address,uint256)' "$1" "$2" || fail "fork USDC transfer"
}

bal() { cnum "$1" 'balanceOf(address)(uint256)' "$2" --rpc-url "$RPC"; }
agent_of() { "$CAST" call "$1" 'policy()(address,uint64,uint64,uint64,uint16)' --rpc-url "$RPC" | sed -n 1p; }

# start_mock <state json>: local venue + relayer stand-in on a random port (MOCK=http://127.0.0.1:port)
start_mock() {
  local p i=0
  p="$(free_port)"; printf '%s' "$1" > "$WORK/mock-state.json"
  MOCK_RPC="$RPC" MOCK_FACTORY="$FAC" MOCK_RELAY_FROM="${MOCK_RELAY_FROM:-$(new_actor)}" \
    "$BUN" "$X_TEST/mock-venues.ts" "$p" "$WORK/mock-state.json" > "$WORK/mock.log" 2>&1 &
  MOCK_PID=$!; MOCK="http://127.0.0.1:$p"
  while ! curl -s "$MOCK/log" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || fail "mock did not start"; sleep 0.25; done
}
venue_flags() { printf '%s' "--venues --hl-api $MOCK"; }

# run_exit <outfile> <confirm text> args...: the account signature and the confirmation come in on stdin
run_exit() {
  local out="$1" conf="$2"; shift 2
  printf '%s\n%s\n' "$TEST_SIG" "$conf" | /bin/bash "$EXIT_SH" --chain "$("$CAST" chain-id --rpc-url "$RPC")" --rpc "$RPC" --deployments "$DEPS" "$@" > "$out" 2>&1
}
last6() { printf '%s' "$1" | cut -c37-42; }

# venue_world: local chain, master 0 with a funded vault and money on Hyperliquid (mock API).
venue_world() {
  setup_local
  M0="$(master_addr 0)"; m0="$(lower "$M0")"
  V0="$(open_vault "$M0" w0)"; fund_local "$USDC" "$V0" 25000000
  start_mock "{\"hl\":{\"$m0\":\"12.5\"}}"
  DEST="$(new_actor)"; USER="$(new_actor)"
  VFLAGS="$(venue_flags)"
}
