#!/bin/bash
# R8: macOS bash 3.2: no mapfile/readarray, no associative arrays, no negative indexes, no ${x,,}/${x^^}, no &>> or |&,
# every script parses under /bin/bash, outputs are created with mkdir -p, cast by absolute path.
set -eu
X_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
fail() { printf 'FAIL test_bash32: %s\n' "$*"; exit 1; }
for f in "$X_DIR"/*.sh "$X_DIR"/test/*.sh; do
  case "$f" in */test_bash32.sh) continue ;; esac
  /bin/bash -n "$f" || fail "does not parse under /bin/bash: $f"
  if grep -vE '^[[:space:]]*#' "$f" | grep -nE '\bmapfile\b|\breadarray\b|declare -A|local -A|local -n|declare -n|\[-[0-9]+\]|:[[:space:]]-[0-9]+\}|\$\{[a-zA-Z_]+(,,|\^\^)|&>>|\|&'; then fail "bash 4+ construct in $f"; fi
done
/bin/bash --version | head -1 | grep -q 'version 3\.2' && echo "ok   test_bash32: /bin/bash is 3.2" || echo "ok   test_bash32: /bin/bash is not 3.2 here; lint still applied"
grep -q 'mkdir -p "$OUT/$CHAIN/state"' "$X_DIR/exit.sh" || fail "exit.sh does not mkdir -p its output folder"
grep -q '^CAST="$HOME/.foundry/bin/cast"' "$X_DIR/lib.sh" || fail "cast not by absolute path"
! grep -nE '^[^#]*[^/"]\bcast (send|call|wallet)' "$X_DIR"/exit.sh "$X_DIR"/derive.sh || fail "bare cast call"
/bin/bash "$X_DIR/exit.sh" --help | grep -q 'DRY RUN' || fail "--help"
echo "ok   test_bash32: all scripts parse under /bin/bash, no bash 4 constructs, mkdir -p output, absolute cast"
echo "PASS test_bash32"
