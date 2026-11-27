#!/bin/bash
# ER-1 regression (from the audit PoC test_poc_hip3_dex_left.sh): USDC on the Hyperliquid HIP-3 "xyz" dex, where the
# agent trades, must never read as "nothing left". The exit reads every dex, moves xyz -> main with a sendAsset signed
# by the MASTER to the master itself, then withdraw3; open margin on any dex is STUCK; an unreadable dex is unknown.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
venue_world
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 1: $(cat "$WORK/r1")"
[ "$(bal "$USDC" "$DEST")" = 25000000 ] || fail "control: vault not withdrawn: $(cat "$WORK/r1")"
ok "control: the vault's 25 USDC is withdrawn"
curl -s -X POST -d "{\"hl\":{\"$m0\":\"0.0\"},\"hlDex\":{\"xyz\":{\"$m0\":\"500.0\"}}}" "$MOCK/control" >/dev/null
# dry run: planned, never "nothing left"
rc=0
# shellcheck disable=SC2086
run_exit "$WORK/dry" "" --to "$DEST" $VFLAGS || rc=$?
! grep -q '^nothing left' "$WORK/dry" || fail "dry run says nothing left with 500 USDC on xyz: $(cat "$WORK/dry")"
grep -q 'would: hyperliquid sendAsset of 500.0 USDC from dex xyz to the main dex' "$WORK/dry" \
  && grep -q 'would: hyperliquid withdraw3 of 500.0 USDC' "$WORK/dry" || fail "dry plan (exit $rc): $(cat "$WORK/dry")"
ok "dry run with 500 USDC on xyz: plans sendAsset xyz -> main, then withdraw3 of 500.0"
# execute: the move is signed by master 0, to master 0, then withdrawn
rc=0
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r2" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || rc=$?
x="$(curl -s -X POST -H 'content-type: application/json' -d "{\"type\":\"clearinghouseState\",\"user\":\"$m0\",\"dex\":\"xyz\"}" "$MOCK/info")"
mn="$(curl -s -X POST -H 'content-type: application/json' -d "{\"type\":\"clearinghouseState\",\"user\":\"$m0\"}" "$MOCK/info")"
s="$(curl -s "$MOCK/hl-sends")"
[ "$rc" = 0 ] && ! grep -q '^nothing left' "$WORK/r2" || fail "run 2 (exit $rc): $(cat "$WORK/r2")"
[ "$("$JQ" -r '.withdrawable' <<<"$x")" = 0 ] && [ "$("$JQ" -r '.withdrawable' <<<"$mn")" = 0.0 ] || fail "funds left: xyz $x main $mn; $(cat "$WORK/r2")"
[ "$("$JQ" -c 'map([.signer,.destination,.sourceDex,.destinationDex,.amount])' <<<"$s")" = "[[\"$m0\",\"$m0\",\"xyz\",\"\",\"500.0\"]]" ] || fail "sendAsset not master-signed to itself: $s"
grep -q 'sent: hyperliquid moved 500.0 USDC from dex xyz' "$WORK/r2" && grep -q 'sent: hyperliquid accepted the withdrawal' "$WORK/r2" || fail "run 2 lines: $(cat "$WORK/r2")"
ok "execute: one sendAsset (signer = destination = master 0, xyz -> main, 500.0), then withdraw3; both dexes at 0"
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r3" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 3: $(cat "$WORK/r3")"
grep -q '^nothing left$' "$WORK/r3" && [ "$(curl -s "$MOCK/hl-sends" | "$JQ" length)" = 1 ] || fail "run 3: $(cat "$WORK/r3")"
ok "run 3: nothing left, no second sendAsset"
# Markets by Kinetiq (HIP-3 dex "mkts", D46/D59): its own margin is read and moved the same way
curl -s -X POST -d "{\"hl\":{\"$m0\":\"0.0\"},\"hlDex\":{\"mkts\":{\"$m0\":\"70.0\"}}}" "$MOCK/control" >/dev/null
rc=0
# shellcheck disable=SC2086
run_exit "$WORK/mk" "" --to "$DEST" $VFLAGS || rc=$?
! grep -q '^nothing left' "$WORK/mk" && grep -q 'would: hyperliquid sendAsset of 70.0 USDC from dex mkts to the main dex' "$WORK/mk" || fail "mkts dex (exit $rc): $(cat "$WORK/mk")"
ok "70 USDC on the Kinetiq dex mkts: planned sendAsset mkts -> main, never nothing left"
# open positions on xyz: margin held is STUCK (the user closes them), never nothing left
curl -s -X POST -d "{\"hlDex\":{\"xyz\":{\"$m0\":{\"withdrawable\":\"0.0\",\"accountValue\":\"300.0\"}}}}" "$MOCK/control" >/dev/null
rc=0
# shellcheck disable=SC2086
run_exit "$WORK/pos" "" --to "$DEST" $VFLAGS || rc=$?
! grep -q '^nothing left' "$WORK/pos" && grep -q 'STUCK: hyperliquid dex xyz holds 300.0 USDC in open positions' "$WORK/pos" || fail "open margin (exit $rc): $(cat "$WORK/pos")"
ok "open margin on xyz (account value 300.0, withdrawable 0.0): STUCK, not nothing left"
# the same on the main dex
curl -s -X POST -d "{\"hl\":{\"$m0\":{\"withdrawable\":\"0.0\",\"accountValue\":\"40.0\"}},\"hlDex\":{}}" "$MOCK/control" >/dev/null
rc=0
# shellcheck disable=SC2086
run_exit "$WORK/pos2" "" --to "$DEST" $VFLAGS || rc=$?
! grep -q '^nothing left' "$WORK/pos2" && grep -q 'STUCK: hyperliquid main dex holds 40.0 USDC in open positions' "$WORK/pos2" || fail "main open margin (exit $rc): $(cat "$WORK/pos2")"
ok "open margin on the main dex: STUCK"
# an unreadable xyz dex is unknown: could not check, exit 2
curl -s -X POST -d "{\"hl\":{\"$m0\":\"0.0\"},\"failDex\":{\"xyz\":429}}" "$MOCK/control" >/dev/null
rc=0
# shellcheck disable=SC2086
run_exit "$WORK/unk" "" --to "$DEST" $VFLAGS || rc=$?
[ "$rc" = 2 ] && ! grep -q '^nothing left' "$WORK/unk" && grep -q 'could not check the hyperliquid dex xyz' "$WORK/unk" || fail "unreadable xyz (exit $rc): $(cat "$WORK/unk")"
ok "xyz read fails (429): could not check, exit 2"
pass
