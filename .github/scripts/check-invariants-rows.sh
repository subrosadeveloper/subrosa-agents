#!/bin/bash
# Every test named in a contracts/INVARIANTS.md row must exist: a forge test (function <name>( under contracts/test) or a file
# under contracts/ or app/scripts/. Prints one MISSING line per dangling name; exit 1 if any. Run by ci-local.
#   /bin/bash .github/scripts/check-invariants-rows.sh
cd "$(dirname "$0")/../.." || exit 1
grep '^| [0-9]' contracts/INVARIANTS.md | while IFS= read -r line; do
  row=$(echo "$line" | awk -F'|' '{print $2}' | tr -d ' '); col=$(echo "$line" | awk -F'|' '{print $4}')
  for n in $(echo "$col" | grep -o '`[^`]*`' | tr -d '`'); do
    case "$n" in */*|*.sh) find contracts app/scripts -name "$(basename "$n")" | grep -q . || echo "row $row MISSING file $n";;
      *) grep -rqE "function $n\(" contracts/test || echo "row $row MISSING $n";; esac
  done
done > "${TMPDIR:-/tmp}/invariants-rows.$$"
out="$(cat "${TMPDIR:-/tmp}/invariants-rows.$$")"; rm -f "${TMPDIR:-/tmp}/invariants-rows.$$"
if [ -n "$out" ]; then printf '%s\n' "$out"; exit 1; fi
echo "invariants: every named test exists"
