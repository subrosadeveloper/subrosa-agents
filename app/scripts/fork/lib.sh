# Helpers for app/scripts/fork/*.sh (sourced, never run). macOS /bin/bash 3.2: no mapfile, no declare -A.
# Fork-only: every sender is an impersonated address on a local anvil. Nothing here can reach a real network:
# each send goes to $RPC, and need_fork refuses any RPC that is not 127.0.0.1 with chain id 31337.
FORK_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
. "$FORK_LIB/../deploy/lib.sh"
ANVIL="$HOME/.foundry/bin/anvil"
BUN="${SUBROSA_BUN:-/opt/homebrew/bin/bun}"; [ -x "$BUN" ] || BUN="$HOME/.bun/bin/bun"
CURL=/usr/bin/curl
FORK_OUT="${SUBROSA_FORK_OUT:-$FORK_LIB/out}"
PID_FILE="$FORK_OUT/anvil.pid"
RPC_FILE="$FORK_OUT/anvil.rpc"
FORK_URL="${ELYSIUM_RPC_URL:-https://rpc.elysium.kinetiq.xyz}"
MAXU="$("$CAST" max-uint)"

# ── real Elysium mainnet (99901) addresses (docs/research/elysium-facts.md 3.1, 5, 6.2) ──
USDC=0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65          # bridged USDC (6 decimals), the only W1 listing (D45)
POOL_MANAGER=0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1  # Uniswap v4 PoolManager (adapter deployed, not listed)
SWAP_ROUTER02=0x2d01411773c8C24805306E89A41F7855C3c4Fe65 # Uniswap v3 SwapRouter02 (adapter deployed, not listed)
MULTICALL3=0xcA11bde05977b3631167028862bE2a173976CA11

# need_fork <rpc>: only a local anvil on chain 31337
need_fork() {
  is_local_rpc "$1" || die "refusing $1: the fork run only talks to a local anvil"
  [ "$("$CAST" chain-id --rpc-url "$1" 2>/dev/null)" = "31337" ] || die "$1 is not chain 31337"
}

free_port() { # free_port <first>: the first port from <first> with no listener
  local p="$1" n=0
  while [ $n -lt 200 ]; do
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then echo "$p"; return 0; fi
    p=$((p + 1)); n=$((n + 1))
  done
  die "no free port from $1"
}

# mint_usdc <to> <amount>: real USDC on the fork, minted the way the bridge does it: the token's own L2 gateway
# (read from the token, impersonated) calls bridgeMint. Checked by reading the balance back.
mint_usdc() {
  local gw b0; gw="$("$CAST" call "$USDC" 'l2Gateway()(address)' --rpc-url "$RPC")"; b0="$(bal "$USDC" "$1")"
  impersonate "$gw"
  tx "$gw" "$USDC" 'bridgeMint(address,uint256)' "$1" "$2" || die "USDC bridgeMint by its gateway $gw failed: $LAST_ERR"
  [ "$(bal "$USDC" "$1")" = "$(echo "$b0 + $2" | bc)" ] || die "USDC bridgeMint did not credit $1"
}

anvil_alive() { [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }

# a fresh funded, impersonated address (never one of anvil's default keys: those carry sweepers on live chains)
new_actor() {
  local a
  a="$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")"
  impersonate "$a"; echo "$a"
}
impersonate() {
  "$CAST" rpc anvil_setBalance "$1" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null
  "$CAST" rpc anvil_impersonateAccount "$1" --rpc-url "$RPC" >/dev/null
}
warp() { "$CAST" rpc evm_increaseTime "$1" --rpc-url "$RPC" >/dev/null; "$CAST" rpc evm_mine --rpc-url "$RPC" >/dev/null; }
now_ts() { "$CAST" block latest -f timestamp --rpc-url "$RPC"; }
bal() { cnum "$1" 'balanceOf(address)(uint256)' "$2" --rpc-url "$RPC"; }
rd() { local to="$1" sig="$2"; shift 2; "$CAST" call "$to" "$sig" "$@" --rpc-url "$RPC" | awk '{print $1}'; }

# ── run ledger: one row per step; TX/GAS of the last send ──
PASS=0; TOTAL=0; FAILS=""; ROWS="$FORK_OUT/rows.tsv"; LAST_TX=""; LAST_GAS=""; AREA=""
area() { AREA="$1"; say ""; say "== $1"; }
row() { # row <ok|FAIL> <step> <result text>   (uses LAST_TX/LAST_GAS, then clears them)
  TOTAL=$((TOTAL + 1))
  if [ "$1" = ok ]; then PASS=$((PASS + 1)); else FAILS="$FAILS
- $AREA / $2: $3"; fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$AREA" "$2" "${LAST_TX:--}" "${LAST_GAS:--}" "$1" "$3" >> "$ROWS"
  printf '%-4s %-48s %s\n' "$1" "$2" "$3"
  LAST_TX=""; LAST_GAS=""
}

# tx <from> <to> <sig> [args...]: send as an impersonated sender; sets LAST_TX/LAST_GAS; non-zero on any failure
tx() {
  local f="$1" out st; shift
  LAST_TX=""; LAST_GAS=""
  out="$("$CAST" send --unlocked --from "$f" --rpc-url "$RPC" --json "$@" 2>&1)" || { LAST_ERR="$(printf '%s' "$out" | tail -2 | tr '\n' ' ' | cut -c1-220)"; return 1; }
  LAST_TX="$(printf '%s' "$out" | "$JQ" -r '.transactionHash')"
  LAST_GAS="$("$CAST" to-dec "$(printf '%s' "$out" | "$JQ" -r '.gasUsed')")"
  st="$(printf '%s' "$out" | "$JQ" -r '.status')"
  [ "$st" = "0x1" ] || { LAST_ERR="mined with status $st"; return 1; }
}

# step_tx <step> <check command> -- <from> <to> <sig> [args...]: send, then run the check (an eval string)
step_tx() {
  local name="$1" chk="$2"; shift 3
  if ! tx "$@"; then row FAIL "$name" "reverted: $LAST_ERR"; return 0; fi
  local msg
  if msg="$(eval "$chk" 2>&1)"; then row ok "$name" "${msg:-ok}"; else row FAIL "$name" "check failed: $msg"; fi
}

# expect_revert <step> <ErrorName(args)> <from> <to> <sig> [args...]: eth_call must revert with that error
expect_revert() {
  local name="$1" err="$2" f="$3" out sel want; shift 3
  want="${err%%(*}"
  if out="$("$CAST" call --from "$f" --rpc-url "$RPC" "$@" 2>&1)"; then row FAIL "$name" "did not revert (wanted $want)"; return 0; fi
  out="$(printf '%s' "$out" | sed 's/^Error: //')"
  case "$err" in
    ANY) row ok "$name" "reverts: $(printf '%s' "$out" | tail -1 | cut -c1-90)"; return 0 ;;
    *"("*) sel="$("$CAST" sig "$err")" ;;
    *) sel="//none//" ;;
  esac
  case "$out" in
    *"$want"*|*"$sel"*) row ok "$name" "reverts $want (expected)" ;;
    *) row FAIL "$name" "wrong revert: $(printf '%s' "$out" | tail -1 | cut -c1-160) (wanted $want)" ;;
  esac
}

# step_check <step> <eval string>: a read-only assertion (no transaction)
step_check() {
  local msg
  if msg="$(eval "$2" 2>&1)"; then row ok "$1" "${msg:-ok}"; else row FAIL "$1" "$msg"; fi
}

eq() { [ "$(lower "$1")" = "$(lower "$2")" ] || { echo "got $1, want $2"; return 1; }; }
