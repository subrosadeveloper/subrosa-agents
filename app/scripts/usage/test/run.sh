#!/bin/bash
# Runs every app/scripts/usage shell test under /bin/bash (3.2). Exit 1 if any failed.
D="$(cd "$(dirname "$0")" && pwd -P)"; bad=0; n=0
for t in "$D"/test_*.sh; do n=$((n + 1)); /bin/bash "$t" || bad=$((bad + 1)); done
echo "usage shell tests: $((n - bad)) of $n passed"
[ "$bad" = 0 ]
