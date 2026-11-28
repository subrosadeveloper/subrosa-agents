#!/bin/bash
# The full run-sheet rehearsal on its own anvil (chain 31337): every queue, cancel, early apply, warp, apply and verify
# step, plus the pause ledger. Its anvil is stopped by rehearse.sh itself (only the pid it started).
set -eu
TL="$(cd "$(dirname "$0")/.." && pwd -P)"
o="$(/bin/bash "$TL/rehearse.sh" 2>&1)" || { printf '%s\n' "$o" | tail -5; printf 'FAIL test_rehearse\n'; exit 1; }
printf '%s\n' "$o" | grep -qE '^rehearsal PASS: ([0-9]+) of \1 ' || { printf '%s\n' "$o" | tail -3; printf 'FAIL test_rehearse: no PASS line\n'; exit 1; }
printf '%s\n' "$o" | tail -1
printf 'PASS test_rehearse\n'
