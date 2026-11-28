#!/bin/bash
# R3: works with nothing of ours running. Statically, the scripts name only the public RPCs (Elysium, and HyperEVM's
# rpc.hyperliquid.xyz in the printed forced-inclusion route), the explorer and the
# venues' public APIs. At run time every proxy variable points at a dead port and only 127.0.0.1 bypasses it, so any
# call to another host would fail the run; the venue stand-in records every request it got (no relayer call unless
# --relayer is given).
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
allowed='^(rpc\.elysium\.kinetiq\.xyz|rpc\.hyperliquid\.xyz|testnet-rpc\.elysium\.kinetiq\.xyz|api\.hyperliquid\.xyz|api\.hyperliquid-testnet\.xyz|foundry\.paradigm\.xyz|bun\.sh|127\.0\.0\.1|localhost)$'
hosts="$(cat "$X_DIR"/*.sh "$X_DIR/signer.ts" | grep -o 'https\{0,1\}://[a-zA-Z0-9.:-]*' | sed 's#^https\{0,1\}://##; s#:.*##' | sort -u)"
for h in $hosts; do printf '%s\n' "$h" | grep -Eq "$allowed" || fail "unexpected host in the exit scripts: $h"; done
ok "hosts named by the scripts: $(echo $hosts)"
venue_world
export http_proxy=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run: $(cat "$WORK/r1")"
grep -q 'sent: hyperliquid accepted' "$WORK/r1" || fail "run: $(cat "$WORK/r1")"
log="$(curl -s "$MOCK/log" | "$JQ" -r '.[]' | sed 's/?.*//' | sort -u | tr '\n' ' ')"
case "$log" in *relay*) fail "a relayer was called without --relayer: $log" ;; esac
ok "full exit with every proxy dead: only the local RPC and the venue APIs were used ($log)"
pass
