#!/bin/bash
# R7: --to is required, never defaulted, printed in full, and an execute run needs its last 6 characters typed back.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"; V0="$(open_vault "$M0" c0)"; fund_local "$USDC" "$V0" 5000000
DEST="$(new_actor)"; USER="$(new_actor)"
if run_exit "$WORK/a" ""; then fail "ran without --to"; fi
grep -q 'STOP: --to is required' "$WORK/a" || fail "$(cat "$WORK/a")"
if run_exit "$WORK/b" "" --to "$ZERO"; then fail "accepted the zero address"; fi
if run_exit "$WORK/c" "" --to 0x1234; then fail "accepted a short address"; fi
ok "missing, zero and malformed --to all stop"
b0="$(blocknum)"
if SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/d" "abcdef" --to "$DEST" --execute --self-submit; then fail "wrong confirmation accepted"; fi
grep -q 'confirmation did not match' "$WORK/d" && [ "$(blocknum)" = "$b0" ] || fail "$(cat "$WORK/d")"
if SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/e" "" --to "$DEST" --execute --self-submit; then fail "empty confirmation accepted"; fi
ok "wrong or empty confirmation: STOP, 0 transactions"
grep -q "Destination (everything goes here): $DEST\$" "$WORK/d" || fail "destination not printed in full"
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/f" "$(lower "$(last6 "$DEST")")" --to "$(lower "$DEST")" --execute --self-submit || fail "$(cat "$WORK/f")"
[ "$(bal "$USDC" "$DEST")" = 5000000 ] || fail "funds did not reach --to"
ok "printed in full (checksummed); the right 6 characters (any case) proceed and the funds reach --to"
pass
