#!/bin/bash
# Builds the ONE post-deploy Safe batch: the listings (queue-listings.sh: queueAsset / queueAdapter, openBook for the
# daily and the weekly receipt book) and the subscription plans (queue-plans.sh: queuePlan Solo and Plus), so the Safe
# signers sign and execute once. Both delays are the config's registryDelaySecs (172800 s on 99901), so everything
# applies together: apply-listings.sh, then timelock/apply.sh <chainId> <rpcUrl> plan <ID> for each plan.
#   /bin/bash app/scripts/deploy/launch-batch.sh <chainId> <rpcUrl>
# Runs the two scripts (each reads the chain first and leaves out what is listed, open or pending, and stops on any
# failed read), then joins their call lists in that order into app/scripts/deploy/out/<chainId>/launch-batch.json (Safe
# Transaction Builder) and launch-calls.txt (one "to data what" line per call). Sends nothing. Safe to re-run: with
# nothing left to queue it prints "batch: nothing to queue" and writes no file.
set -eu
set -o pipefail
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -eq 2 ] || die "usage: launch-batch.sh <chainId> <rpcUrl>"
CHAIN="$1"; RPC="$2"
need_tools
check_chain "$CHAIN" "$RPC"
OUTD="$OUT_DIR/$CHAIN"
mkdir -p "$OUTD"
BATCH="$OUTD/launch-batch.json"; CALLS="$OUTD/launch-calls.txt"
rm -f "$BATCH" "$CALLS" # a run that stops never leaves an older batch behind to be signed
say "== listings (queue-listings.sh)"
/bin/bash "$LIB_DIR/queue-listings.sh" "$CHAIN" "$RPC" || die "queue-listings.sh stopped: no launch batch written"
say "== plans (queue-plans.sh)"
/bin/bash "$LIB_DIR/queue-plans.sh" "$CHAIN" "$RPC" || die "queue-plans.sh stopped: no launch batch written"
TMP="$OUTD/.launch-calls.$$"
: > "$TMP"
for f in "$OUTD/queue-calls.txt" "$OUTD/plan-calls.txt"; do
  if [ -f "$f" ]; then cat "$f" >> "$TMP"; fi
done
n="$(grep -c . "$TMP" || true)"
if [ "$n" -eq 0 ]; then rm -f "$TMP"; say "batch: nothing to queue"; exit 0; fi
mv "$TMP" "$CALLS"
SAFE="$(jget "$CONFIG_DIR/$CHAIN.json" .safe)"
NOW="$("$CAST" block latest -f timestamp --rpc-url "$RPC")"
"$JQ" -Rn --arg chain "$CHAIN" --arg safe "$SAFE" --arg now "$NOW" '
  { version: "1.0", chainId: $chain, createdAt: (($now | tonumber) * 1000),
    meta: { name: "Subrosa launch batch", description: "queue*/openBook/queuePlan only; apply after the delay",
            createdFromSafeAddress: $safe },
    transactions: [ inputs | split(" ") | { to: .[0], value: "0", data: .[1], contractMethod: null, contractInputsValues: null } ] }
' < "$CALLS" > "$BATCH"
say "batch: $n calls -> $BATCH (calls also in $CALLS)"
