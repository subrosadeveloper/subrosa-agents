#!/bin/bash
# P-I-01 (port review r1, from poc/P-I/review_pi01_hl_spot_unread.sh): USDC in the master's HyperCore SPOT balance
# (where a HyperEVM -> Core deposit lands) and margin on any dex perpDexs lists must never read as "nothing left".
# Spot USDC moves to perp by a usdClassTransfer signed by the MASTER, then withdraw3; other spot coins and dexes whose
# collateral is not USDC are STUCK with the action to take; an unreadable spot or dex list is unknown (exit 2).
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
venue_world
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 1: $(cat "$WORK/r1")"
ctl() { curl -s -X POST -d "$1" "$MOCK/control" >/dev/null; }
ctl "{\"hl\":{\"$m0\":\"0.0\"},\"hlDex\":{},\"spot\":{}}"
rc=0; run_exit "$WORK/c" "" --to "$DEST" $VFLAGS || rc=$?
grep -q '^nothing left$' "$WORK/c" || fail "control: expected nothing left (exit $rc): $(cat "$WORK/c")"
ok "control: empty spot and perp dexes -> nothing left"
# the PoC: 500 USDC in HyperCore spot
ctl "{\"spot\":{\"$m0\":[{\"coin\":\"USDC\",\"token\":0,\"total\":\"500.0\",\"hold\":\"0.0\"}]}}"
rc=0; run_exit "$WORK/s" "" --to "$DEST" $VFLAGS || rc=$?
! grep -q '^nothing left' "$WORK/s" || fail "500 USDC in HyperCore spot, exit says nothing left (exit $rc)"
grep -q 'would: hyperliquid usdClassTransfer of 500.0 USDC from spot to perp' "$WORK/s" && grep -q 'would: hyperliquid withdraw3 of 500.0 USDC' "$WORK/s" \
  || fail "dry plan (exit $rc): $(cat "$WORK/s")"
ok "dry run with 500 USDC in spot: plans usdClassTransfer spot -> perp, then withdraw3 of 500.0"
rc=0
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/x" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || rc=$?
[ "$rc" = 0 ] || fail "execute (exit $rc): $(cat "$WORK/x")"
[ "$(curl -s "$MOCK/hl-sends" | "$JQ" -c "map(select(.type==\"usdClassTransfer\")) | map([.signer,.toPerp,.amount])")" = "[[\"$m0\",\"true\",\"500.0\"]]" ] \
  || fail "usdClassTransfer not master-signed: $(curl -s "$MOCK/hl-sends")"
grep -q 'sent: hyperliquid moved 500.0 USDC from spot to perp' "$WORK/x" && grep -q 'sent: hyperliquid accepted the withdrawal' "$WORK/x" || fail "execute lines: $(cat "$WORK/x")"
rc=0; run_exit "$WORK/x2" "" --to "$DEST" $VFLAGS || rc=$?
grep -q '^nothing left$' "$WORK/x2" || fail "after the move and withdraw3 (exit $rc): $(cat "$WORK/x2")"
ok "execute: one usdClassTransfer signed by master 0 (toPerp), withdraw3, then nothing left"
# USDC held by open spot orders, and a non-USDC coin: STUCK with the action, never nothing left
ctl "{\"spot\":{\"$m0\":[{\"coin\":\"USDC\",\"token\":0,\"total\":\"8.0\",\"hold\":\"8.0\"},{\"coin\":\"PURR\",\"token\":1,\"total\":\"62.5\",\"hold\":\"0.0\"}]}}"
rc=0; run_exit "$WORK/k" "" --to "$DEST" $VFLAGS || rc=$?
! grep -q '^nothing left' "$WORK/k" && grep -q 'STUCK: hyperliquid spot holds 8.0 USDC in open spot orders' "$WORK/k" \
  && grep -q 'STUCK: hyperliquid spot holds 62.5 PURR' "$WORK/k" || fail "spot coins (exit $rc): $(cat "$WORK/k")"
ok "spot USDC in open orders and 62.5 PURR: both STUCK with the action"
# unreadable spot: could not check, exit 2
ctl "{\"spot\":{},\"failType\":{\"spotClearinghouseState\":500}}"
rc=0; run_exit "$WORK/u" "" --to "$DEST" $VFLAGS || rc=$?
[ "$rc" = 2 ] && ! grep -q '^nothing left' "$WORK/u" && grep -q 'could not check the hyperliquid spot balance' "$WORK/u" || fail "unreadable spot (exit $rc): $(cat "$WORK/u")"
ok "spot read fails (500): could not check, exit 2"
# every dex perpDexs lists is read: a USDC dex is moved, a dex with another collateral is STUCK
ctl "{\"failType\":{},\"perpDexs\":[null,{\"name\":\"xyz\"},{\"name\":\"abcd\"},{\"name\":\"flx\"},{\"name\":\"mkts\"}],\"collateral\":{\"flx\":360},\"hlDex\":{\"abcd\":{\"$m0\":\"40.0\"},\"flx\":{\"$m0\":\"30.0\"}}}"
rc=0; run_exit "$WORK/d" "" --to "$DEST" $VFLAGS || rc=$?
! grep -q '^nothing left' "$WORK/d" && grep -q 'would: hyperliquid sendAsset of 40.0 USDC from dex abcd to the main dex' "$WORK/d" \
  && grep -q 'STUCK: hyperliquid dex flx holds 30.0 of collateral token 360' "$WORK/d" || fail "perpDexs dexes (exit $rc): $(cat "$WORK/d")"
ok "perpDexs: 40 USDC on abcd planned to main; 30 on flx (collateral 360, not USDC) STUCK"
# an unreadable dex list: could not check, exit 2, and the product's own dexes are still read
ctl "{\"hlDex\":{\"xyz\":{\"$m0\":\"9.0\"}},\"failType\":{\"perpDexs\":429}}"
rc=0; run_exit "$WORK/p" "" --to "$DEST" $VFLAGS || rc=$?
[ "$rc" = 2 ] && grep -q 'could not check the hyperliquid dex list' "$WORK/p" && grep -q 'would: hyperliquid sendAsset of 9.0 USDC from dex xyz' "$WORK/p" \
  || fail "unreadable perpDexs (exit $rc): $(cat "$WORK/p")"
ok "perpDexs fails (429): could not check, exit 2; xyz still read and planned"
pass
