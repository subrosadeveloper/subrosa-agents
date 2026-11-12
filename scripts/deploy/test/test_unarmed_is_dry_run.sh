#!/bin/bash
# R3: off 31337, without SUBROSA_ARM nothing is broadcast (forge runs without --broadcast) and the last line says so.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
grep -n -- '--broadcast' "$D_DIR/deploy.sh" "$D_DIR/apply-listings.sh" | grep -v 'BFLAG="--broadcast"' | grep -v '^[^:]*:[0-9]*:#' && fail "--broadcast outside the armed flag"
start_anvil 46630
use_test_config
S="$(new_actor)"
fill_owner_fields 46630 "$S"
# local stand-ins: no tokens exist on this plain chain, so the apply check uses one adapter only
jedit "$CONFIG_DIR/46630.json" '.poolManager = "0x000000000000000000000000000000000000C0D1"'
jedit "$LISTINGS_DIR/46630.json" '.assets = [] | .adapters = [{"name":"UniswapV4Adapter","forkProof":"stand-in"}]'
b0="$(blocknum)"
out="$(unset SUBROSA_ARM; /bin/bash "$D_DIR/deploy.sh" 46630 "$RPC")" || fail "dry run failed"
[ "$(blocknum)" = "$b0" ] || fail "a block was mined"
printf '%s\n' "$out" | tail -1 | grep -q '^DRY RUN' || fail "last line is not DRY RUN"
[ ! -f "$DEPLOY_DIR/46630.json" ] || fail "dry run wrote a deployments file"
ok "deploy.sh unarmed: dry run, 0 blocks, no file"
# armed for real on the same chain: it does broadcast (so the dry run above was the arming, not a broken script)
SUBROSA_ARM=46630 SUBROSA_SENDER="$(new_actor)" /bin/bash "$D_DIR/deploy.sh" 46630 "$RPC" > "$WORK/armed" || fail "armed run"
[ -f "$DEPLOY_DIR/46630.json" ] || fail "armed run wrote nothing"
ok "deploy.sh armed: broadcast"
/bin/bash "$D_DIR/queue-listings.sh" 46630 "$RPC" > /dev/null || fail queue
exec_batch 46630 "$S"
warp 172800
b0="$(blocknum)"
out="$(unset SUBROSA_ARM; /bin/bash "$D_DIR/apply-listings.sh" 46630 "$RPC")" || fail "apply dry run failed"
printf '%s\n' "$out" | tail -1 | grep -q '^DRY RUN: simulated only, nothing broadcast (1 due' || fail "apply: $out"
[ "$(blocknum)" = "$b0" ] || fail "apply dry run mined a block"
ok "apply-listings.sh unarmed: 1 due, dry run, 0 blocks"
pass
