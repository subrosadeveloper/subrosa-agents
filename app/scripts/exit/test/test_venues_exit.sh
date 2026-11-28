#!/bin/bash
# Venue exit (a mock API that checks the master's signature like Hyperliquid does): withdraw3 to --to, then a run finds
# nothing left. Arcus and Lighter are not venues on Elysium: the script has no such step or flag, and refuses the old
# flags. The run ends with the about 24 hour Elysium to HyperEVM note. Gas for the master comes from the user's wallet.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
venue_world
# shellcheck disable=SC2086
run_exit "$WORK/dry" "" --to "$DEST" $VFLAGS || fail "dry: $(cat "$WORK/dry")"
grep -q 'would: hyperliquid withdraw3 of 12.5 USDC' "$WORK/dry" || fail "dry plan: $(cat "$WORK/dry")"
! grep -qi 'arcus\|lighter' "$WORK/dry" || fail "dry run names a retired venue: $(cat "$WORK/dry")"
grep -q 'takes about 24 hours' "$WORK/dry" || fail "no 24 hour note: $(cat "$WORK/dry")"
ok "dry run plans the HL withdrawal, names no retired venue, says about 24 hours"
for f in --arcus-api --lighter-api --usdg; do
  rc=0; run_exit "$WORK/old" "" --to "$DEST" $f x || rc=$?
  [ "$rc" != 0 ] && grep -q "unknown option $f" "$WORK/old" || fail "$f accepted: $(cat "$WORK/old")"
done
ok "the retired --arcus-api, --lighter-api and --usdg flags are refused"
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 1: $(cat "$WORK/r1")"
grep -q 'sent: hyperliquid accepted' "$WORK/r1" || fail "venues: $(cat "$WORK/r1") $(cat "$WORK/mock.log")"
[ "$(bal "$USDC" "$DEST")" = 25000000 ] || fail "vault not withdrawn"
ok "run 1: vault out, HL accepted (signature recovered to master 0)"
nu="$(nonce "$USER")"; nm="$(nonce "$M0")"; b="$(blocknum)"
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r2" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 2"
[ "$(nonce "$USER")" = "$nu" ] && [ "$(nonce "$M0")" = "$nm" ] && [ "$(blocknum)" = "$b" ] && grep -q '^nothing left$' "$WORK/r2" || fail "run 2: $(cat "$WORK/r2")"
ok "run 2: 0 transactions, 0 venue writes, prints nothing left"
pass
