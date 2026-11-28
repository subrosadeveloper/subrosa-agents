#!/bin/bash
# Records the demo videos: the real web app (production build) against a local fork of Elysium, desktop and
# phone, with captions and a stand-in wallet confirm sheet. One command:
#   /bin/bash app/scripts/videos/record.sh [--only REGEX] [--fresh-fork] [--out DIR]
#     --only REGEX   record only the clips whose name matches (e.g. 03-approve)
#     --fresh-fork   make a new copy of mainnet first (default: reuse the saved one in ~/.subrosa/videos)
#     --out DIR      where the mp4s go (default: <Subrosa>/docs/videos, outside the repo)
#   Ports: VIDEO_RPC_PORT (anvil, default 19090) and VIDEO_PORT_BASE (relayer, enclave, region, stubs, web from
#   there up, default 19100); each is the first free port from that number.
# The copy: app/scripts/fork/run.sh forks Elysium 99901 at the latest block (chain id 31337), deploys and lists everything and runs
# every step; its anvil saves its own accounts (our contracts and actors) on exit. Each recording forks 99901 again at the
# latest block and loads that saved state on top: a fresh fork, because the public RPC keeps recent state only and an
# old fork can no longer load a new address.
# Safety: chain 31337 on 127.0.0.1 only (need_fork), throwaway test keys made in memory, no real funds. The enclave
# runs behind a network fence (app/scripts/videos/enclave.ts) so no venue receives an approval. Every process this script
# starts is stopped by its own pid; nothing is killed by name.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(cd "$HERE/../../.." && pwd -P)"
WORK="$HOME/.subrosa/videos"
export SUBROSA_FORK_OUT="$WORK/fork"
. "$ROOT/app/scripts/fork/lib.sh"
ONLY=""; FRESH=0; OUT="$(cd "$ROOT/.." && pwd -P)/docs/videos"
case "$(basename "$(cd "$ROOT/.." && pwd -P)")" in Subrosa) ;; *) OUT="$HOME/Documents/GitHub/Subrosa/docs/videos" ;; esac
while [ $# -gt 0 ]; do
  case "$1" in
    --only) ONLY="${2:-}"; shift 2 ;;
    --fresh-fork) FRESH=1; shift ;;
    --out) OUT="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
RUN="$WORK/run"; RAW="$RUN/raw"
mkdir -p "$WORK" "$OUT/desktop" "$OUT/phone"
rm -rf "$RUN"; mkdir -p "$RUN/logs" "$RAW"
PIDS=""; CHAIN_PID=""; WEB_PID=""
stop_pids() { local p; for p in $PIDS; do kill "$p" 2>/dev/null || true; wait "$p" 2>/dev/null || true; done; PIDS=""; }
on_exit() {
  stop_pids
  if [ -n "$WEB_PID" ]; then kill "$WEB_PID" 2>/dev/null || true; wait "$WEB_PID" 2>/dev/null || true; fi
  if [ -n "$CHAIN_PID" ]; then kill "$CHAIN_PID" 2>/dev/null || true; wait "$CHAIN_PID" 2>/dev/null || true; fi
}
trap on_exit EXIT

# 1) the chain: a fresh fork of Elysium 99901 (chain id 31337) with the saved deployment loaded on top
SAVED="$WORK/chain"
if [ "$FRESH" = 1 ] || [ ! -f "$SAVED/state.json" ] || [ ! -f "$SAVED/env.sh" ]; then
  anvil_alive && die "a fork is already running from $SUBROSA_FORK_OUT (pid $(cat "$PID_FILE")): stop it with SUBROSA_FORK_OUT=$SUBROSA_FORK_OUT app/scripts/fork/down.sh"
  echo "chain: new copy of mainnet with app/scripts/fork/run.sh (deploy + listing + every step), log $RUN/logs/fork-run.log"
  /bin/bash "$ROOT/app/scripts/fork/run.sh" --stop > "$RUN/logs/fork-run.log" 2>&1 || { tail -5 "$RUN/logs/fork-run.log"; die "fork run failed"; }
  [ -s "$SUBROSA_FORK_OUT/state.json" ] || die "the fork run saved no state"
  rm -rf "$SAVED"; mkdir -p "$SAVED"
  cp "$SUBROSA_FORK_OUT/state.json" "$SUBROSA_FORK_OUT/env.sh" "$SAVED/"
  cp "$SUBROSA_FORK_OUT/deployments/31337.json" "$SAVED/deployments.json"
fi
. "$SAVED/env.sh"
P_RPC="$(free_port "${VIDEO_RPC_PORT:-19090}")"
"$ANVIL" --port "$P_RPC" --fork-url "$FORK_URL" --chain-id 31337 --hardfork cancun --block-time 1 --accounts 1 --load-state "$SAVED/state.json" \
  > "$RUN/logs/anvil.log" 2>&1 &
CHAIN_PID=$!
RPC="http://127.0.0.1:$P_RPC"
i=0; while ! "$CAST" chain-id --rpc-url "$RPC" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 120 ] || die "anvil did not start"; sleep 0.5; done
need_fork "$RPC"
[ "$("$CAST" codesize "$USDC" --rpc-url "$RPC")" != 0 ] || die "saved state has no USDC code"
# the fork run delists USDC and lists it again through the registry delay; a chain saved before that step ends
# delisted and every deposit in the clips would be refused, so stop and ask for a new copy
REGA="$("$JQ" -r '.addresses.AgentRegistry' "$SAVED/deployments.json")"
[ "$("$CAST" call "$REGA" 'asset(address)((bool,bool,uint8,address))' "$USDC" --rpc-url "$RPC" | tr -d '( ' | cut -d, -f1)" = true ] \
  || die "the saved chain has USDC delisted (saved before the fork run listed it again): run again with --fresh-fork"
"$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"' > "$WORK/base.snap"
"$BUN" "$HERE/profile.ts" "$SAVED/deployments.json" "$("$CAST" block-number --rpc-url "$RPC")" "$RUN/contracts.json"
FACTORY="$("$JQ" -r '."31337".addresses.AgentVaultFactory' "$RUN/contracts.json")"

# 2) the web app: the production build with the fork profile, served by vite preview
P_REL="$(free_port "${VIDEO_PORT_BASE:-19100}")"; P_ENC="$(free_port $((P_REL + 1)))"; P_REG="$(free_port $((P_ENC + 1)))"
P_STUB="$(free_port $((P_REG + 1)))"; P_WEB="$(free_port $((P_STUB + 1)))"
H=http://127.0.0.1
( cd "$ROOT/web" && VIDEO_CONTRACTS="$RUN/contracts.json" VITE_ENCLAVE_URL="$H:$P_ENC" VITE_RELAYER_URL="$H:$P_REL" \
    VITE_STATEMENTS_URL="$H:$P_STUB/statements" VITE_REGION_URL="$H:$P_REG" VITE_RPC_URL="$RPC" VITE_HL_API="$H:$P_STUB/hl" \
    VITE_HL_NETWORK=testnet "$BUN" x vite build --config videos/vite.config.ts --outDir "$RUN/dist" --emptyOutDir ) \
  > "$RUN/logs/build.log" 2>&1 || { tail -20 "$RUN/logs/build.log"; die "web build failed"; }
( cd "$ROOT/web" && VIDEO_CONTRACTS="$RUN/contracts.json" exec /usr/bin/env node node_modules/vite/bin/vite.js preview --config videos/vite.config.ts --outDir "$RUN/dist" --host 127.0.0.1 --port "$P_WEB" --strictPort ) \
  > "$RUN/logs/preview.log" 2>&1 &
WEB_PID=$!

wait_http() { local i=0; while ! "$CURL" -s -o /dev/null "$1"; do i=$((i + 1)); [ $i -lt 120 ] || die "$2 did not start (see $RUN/logs)"; sleep 0.5; done; }

# 3) one pass per format, each on a freshly reverted fork with fresh services and a fresh test wallet
pass() { # pass <desktop|phone>
  local kind="$1" relayer_addr
  "$CAST" rpc evm_revert "$(cat "$WORK/base.snap")" --rpc-url "$RPC" >/dev/null
  "$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"' > "$WORK/base.snap"
  rm -rf "$RUN/state" "$RUN/enclave"; mkdir -p "$RUN/state" "$RUN/enclave"
  RELAYER_CORS_ORIGINS="$H:$P_WEB" "$BUN" "$ROOT/app/scripts/fork/relayer.ts" "$P_REL" "$RPC" "$FACTORY" "$USDC" > "$RUN/logs/relayer-$kind.log" 2>&1 &
  PIDS="$PIDS $!"
  local i=0; while [ ! -s "$RUN/logs/relayer-$kind.log" ]; do i=$((i + 1)); [ $i -lt 60 ] || die "relayer did not start"; sleep 0.5; done
  relayer_addr="$(head -1 "$RUN/logs/relayer-$kind.log")"
  "$CAST" rpc anvil_setBalance "$relayer_addr" 0x8ac7230489e80000 --rpc-url "$RPC" >/dev/null
  VIDEO_WEB_ORIGIN="$H:$P_WEB" "$BUN" "$HERE/enclave.ts" "$P_ENC" "$RUN/enclave" > "$RUN/logs/enclave-$kind.log" 2>&1 &
  PIDS="$PIDS $!"
  ( cd "$ROOT/app" && REGION_PORT="$P_REG" REGION_HOST=127.0.0.1 REGION_CORS_ORIGINS="$H:$P_WEB" REGION_MODE=header REGION_TRUSTED_PROXIES=127.0.0.1,::1,::ffff:127.0.0.1 \
      REGION_COUNTRY_HEADER=CF-IPCountry exec "$BUN" src/bin/region.ts ) > "$RUN/logs/region-$kind.log" 2>&1 &
  PIDS="$PIDS $!"
  "$BUN" "$HERE/stubs.ts" "$P_STUB" "$RUN/state" > "$RUN/logs/stubs-$kind.log" 2>&1 &
  PIDS="$PIDS $!"
  wait_http "$H:$P_REL/v1/health" relayer; wait_http "$H:$P_ENC/" enclave; wait_http "$H:$P_REG/" region; wait_http "$H:$P_STUB/" stubs
  echo "pass $kind: recording"
  ( cd "$ROOT/web" && VIDEO_BASE_URL="$H:$P_WEB" VIDEO_RPC="$RPC" VIDEO_CONTRACTS="$RUN/contracts.json" VIDEO_RAW_DIR="$RAW" \
      VIDEO_RELAYER_URL="$H:$P_REL" VIDEO_STATE_DIR="$RUN/state" VIDEO_BOOK="$BOOK" \
      VIDEO_SERVICE_ORIGINS="$H:$P_ENC,$H:$P_REL,$H:$P_REG" VIDEO_ONLY="$ONLY" \
      "$BUN" x playwright test --config videos/playwright.config.ts --project "$kind" ) 2>&1 | tee "$RUN/logs/playwright-$kind.log" | grep -E "passed|failed|Error|✘" || true
  stop_pids
}
wait_http "$H:$P_WEB/" "preview server"
pass desktop
pass phone
kill "$WEB_PID" 2>/dev/null || true; wait "$WEB_PID" 2>/dev/null || true; WEB_PID=""

# 4) mp4s, frame-gap check and the clip list
python3 "$HERE/convert.py" "$RAW" "$OUT"
