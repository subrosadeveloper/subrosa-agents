#!/bin/bash
# Venue exits (mock APIs that check the master's signature like the venue does): Hyperliquid withdraw3 to --to,
# Arcus wallet-signed withdraw and the Lighter L1 withdraw request, both paying the master; once they settle, the
# master's balance is swept to --to; then a run finds nothing left. Gas for the master comes from the user's wallet.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
venue_world
# shellcheck disable=SC2086
run_exit "$WORK/dry" "" --to "$DEST" $VFLAGS || fail "dry: $(cat "$WORK/dry")"
grep -q 'would: hyperliquid withdraw3 of 12.5 USDC' "$WORK/dry" && grep -q 'would: arcus withdraw 20.5 USDG from sub-account 1' "$WORK/dry" \
  && grep -q 'would: lighter withdraw 5.25 USDG from account 77' "$WORK/dry" || fail "dry plan: $(cat "$WORK/dry")"
ok "dry run plans the HL, Arcus and Lighter withdrawals"
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 1: $(cat "$WORK/r1")"
grep -q 'sent: hyperliquid accepted' "$WORK/r1" && grep -q 'sent: arcus withdrawal' "$WORK/r1" || fail "venues: $(cat "$WORK/r1") $(cat "$WORK/mock.log")"
st="$SUBROSA_EXIT_OUT/31337/state/lighter-$m0"; [ -f "$st" ] || fail "no lighter record"
tx="$(sed -n 3p "$st")"
[ "$("$CAST" tx "$tx" input --rpc-url "$RPC")" = "$("$CAST" calldata 'withdraw(uint48,uint16,uint8,uint64)' 77 3 0 5250000)" ] || fail "lighter calldata"
[ "$(lower "$("$CAST" tx "$tx" from --rpc-url "$RPC")")" = "$m0" ] || fail "lighter request not from the master"
[ "$(bal "$USDG" "$DEST")" = 25000000 ] || fail "vault not withdrawn"
ok "run 1: vault out, HL accepted (signature recovered to master 0), Arcus accepted, Lighter withdraw(77,3,0,5250000) sent by the master"
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r2" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 2"
grep -q 'wait: lighter withdrawal requested' "$WORK/r2" && grep -q 'ok:   hyperliquid withdrawable 0.0' "$WORK/r2" || fail "run 2: $(cat "$WORK/r2")"
! grep -q 'sent:' "$WORK/r2" || fail "run 2 sent something before the venues settled"
ok "run 2 before settlement: nothing re-sent; Lighter shown as processing"
# the venues settle: Lighter's account empties, Arcus pays 20.5 USDG to the master
curl -s -X POST -d "{\"lighter\":{}}" "$MOCK/control" >/dev/null
fund_local "$USDG" "$M0" 20500000
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r3" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 3: $(cat "$WORK/r3")"
[ "$(bal "$USDG" "$DEST")" = 45500000 ] && [ "$(bal "$USDG" "$M0")" = 0 ] || fail "sweep: $(cat "$WORK/r3")"
ok "run 3: the master's 20.5 USDG venue payout swept to --to"
nu="$(nonce "$USER")"; nm="$(nonce "$M0")"; b="$(blocknum)"
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r4" "$(last6 "$DEST")" --to "$DEST" $VFLAGS --execute --self-submit --top-up-gas || fail "run 4"
[ "$(nonce "$USER")" = "$nu" ] && [ "$(nonce "$M0")" = "$nm" ] && [ "$(blocknum)" = "$b" ] && grep -q '^nothing left$' "$WORK/r4" || fail "run 4: $(cat "$WORK/r4")"
ok "run 4: 0 transactions, 0 venue writes, prints nothing left"
pass
