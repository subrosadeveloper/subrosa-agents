#!/bin/bash
# Runs every app/scripts/timelock/test/test_*.sh; prints one PASS/FAIL line each and "N of N passed".
set -u
T="$(cd "$(dirname "$0")" && pwd -P)"
pass=0; total=0; failed=""
for t in "$T"/test_*.sh; do
  total=$((total + 1))
  if out="$(/bin/bash "$t" 2>&1)"; then pass=$((pass + 1)); echo "PASS $(basename "$t")"
  else failed="$failed $(basename "$t")"; echo "FAIL $(basename "$t")"; printf '%s\n' "$out" | tail -5; fi
done
echo "$pass of $total passed"
[ -z "$failed" ]
