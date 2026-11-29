# Test helpers for app/scripts/deploy/test/test_*.sh (sourced). /bin/bash 3.2.
# Each test starts its own anvil on a free port and stops only the pid it started (never pkill).
# Outputs go to a fresh temp folder via SUBROSA_DEPLOYMENTS_DIR / SUBROSA_OUT_DIR, so committed files stay untouched.
set -eu
T_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
D_DIR="$(cd "$T_DIR/.." && pwd -P)"
. "$D_DIR/lib.sh"
ANVIL="$HOME/.foundry/bin/anvil"
TNAME="$(basename "$0" .sh)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-$TNAME.XXXXXX")"
export SUBROSA_DEPLOYMENTS_DIR="$WORK/deployments" SUBROSA_OUT_DIR="$WORK/out"
mkdir -p "$SUBROSA_DEPLOYMENTS_DIR" "$SUBROSA_OUT_DIR"
# tests run from a working tree that may hold edits; the clean-tree gate has its own test (local anvil only)
export SUBROSA_ALLOW_DIRTY=1
DEPLOY_DIR="$SUBROSA_DEPLOYMENTS_DIR"
OUT_DIR="$SUBROSA_OUT_DIR"
ANVIL_PID=""
RPC=""
FORK_URL="${ELYSIUM_RPC_URL:-https://rpc.elysium.kinetiq.xyz}"

cleanup() {
  if [ -n "$ANVIL_PID" ]; then kill "$ANVIL_PID" 2>/dev/null || true; wait "$ANVIL_PID" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() { printf 'FAIL %s: %s\n' "$TNAME" "$*"; exit 1; }
ok() { printf 'ok   %s: %s\n' "$TNAME" "$*"; }
pass() { printf 'PASS %s\n' "$TNAME"; }

free_port() {
  local p tries=0
  while [ $tries -lt 50 ]; do
    p=$(( (RANDOM % 30000) + 20000 ))
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then echo "$p"; return 0; fi
    tries=$((tries + 1))
  done
  fail "no free port"
}

# start_anvil <chainId>            plain local chain
# start_anvil fork                 Elysium mainnet fork (FORK_URL)
start_anvil() {
  local port i
  port="$(free_port)"
  if [ "$1" = "fork" ]; then
    # cancun: without it the fork's first eth_call fails with "Excess blob gas not set" (Elysium blocks)
    "$ANVIL" --port "$port" --fork-url "$FORK_URL" --hardfork cancun --accounts 1 --compute-units-per-second 30 --retries 20 \
      > "$WORK/anvil.log" 2>&1 &
  else
    "$ANVIL" --port "$port" --chain-id "$1" > "$WORK/anvil.log" 2>&1 &
  fi
  ANVIL_PID=$!
  # Watchdog for the case no trap can cover (this shell is SIGKILLed): stops only our anvil pid when we vanish, and
  # after a hard 30 minute lifetime. Detached, no output, ends by itself.
  ( me=$$; a=$ANVIL_PID; n=0
    while kill -0 "$me" 2>/dev/null && kill -0 "$a" 2>/dev/null && [ $n -lt 1800 ]; do sleep 1; n=$((n + 1)); done
    kill "$a" 2>/dev/null || true ) >/dev/null 2>&1 &
  RPC="http://127.0.0.1:$port"
  i=0
  while ! "$CAST" chain-id --rpc-url "$RPC" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -lt 120 ] || fail "anvil did not start (see $WORK/anvil.log)"; sleep 0.5
  done
}

nonce() { "$CAST" nonce "$1" --rpc-url "$RPC"; }
blocknum() { "$CAST" block-number --rpc-url "$RPC"; }

# a fresh funded, impersonated address (never one of anvil's default keys: public keys get swept on real chains)
new_actor() {
  local a
  a="$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")"
  "$CAST" rpc anvil_setBalance "$a" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null
  "$CAST" rpc anvil_impersonateAccount "$a" --rpc-url "$RPC" >/dev/null
  echo "$a"
}

impersonate() {
  "$CAST" rpc anvil_setBalance "$1" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null
  "$CAST" rpc anvil_impersonateAccount "$1" --rpc-url "$RPC" >/dev/null
}

# send_as <from> <to> <sig> [args...]
send_as() { local f="$1"; shift; "$CAST" send --unlocked --from "$f" --rpc-url "$RPC" "$@" >/dev/null; }

# exec_batch <chainId> <safe>: the Safe (impersonated) executes every call of the queue batch
exec_batch() {
  local f="$OUT_DIR/$1/queue-calls.txt" to data rest
  [ -f "$f" ] || fail "no batch at $f"
  impersonate "$2"
  while read -r to data rest; do
    "$CAST" send --unlocked --from "$2" --rpc-url "$RPC" "$to" "$data" >/dev/null || fail "batch call failed: $rest"
  done < "$f"
}

warp() {
  "$CAST" rpc evm_increaseTime "$1" --rpc-url "$RPC" >/dev/null
  "$CAST" rpc evm_mine --rpc-url "$RPC" >/dev/null
}

# test config/listings dirs: copies of the committed files the caller may then edit with jq
use_test_config() {
  mkdir -p "$WORK/config" "$WORK/listings"
  cp "$CONTRACTS/script/config/"*.json "$WORK/config/"
  cp "$CONTRACTS/script/listings/"*.json "$WORK/listings/"
  export SUBROSA_CONFIG_DIR="$WORK/config" SUBROSA_LISTINGS_DIR="$WORK/listings"
  CONFIG_DIR="$WORK/config"; LISTINGS_DIR="$WORK/listings"
}

# jedit <file> <jq program>
jedit() {
  case "$1" in "$WORK"/*) ;; *) fail "jedit refuses to edit $1 (outside the test folder)" ;; esac
  "$JQ" "$2" "$1" > "$1.tmp" && mv "$1.tmp" "$1"
}

# fill_owner_fields <chainId> <safe>: Safe + payees for a non-local config; the burn payee stays the config's burn
# escrow Safe (D74)
fill_owner_fields() {
  "$JQ" --arg s "$2" '.safe=$s | .payees={ops:"0x00000000000000000000000000000000000a0001",treasury:"0x00000000000000000000000000000000000a0002",perks:"0x00000000000000000000000000000000000a0003",burn:.payees.burn}' \
    "$CONFIG_DIR/$1.json" > "$CONFIG_DIR/$1.json.tmp" && mv "$CONFIG_DIR/$1.json.tmp" "$CONFIG_DIR/$1.json"
}

LOCAL_SAFE="$(jget "$CONTRACTS/script/config/31337.json" .safe)"
