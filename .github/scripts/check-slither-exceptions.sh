#!/bin/bash
# SA-EXCEPTIONS: every inline slither-disable comment in contracts/src has a row in SECURITY.md "Static-analysis
# exceptions" (same file and detector, same count), and every row has its comment. Exit 1 on any difference.
#   /bin/bash .github/scripts/check-slither-exceptions.sh       (run by ci-local and ci.yml)
cd "$(dirname "$0")/../.." || exit 1
tmp="$(mktemp -d "${TMPDIR:-/tmp}/sa-exc.XXXXXX")" || exit 1
trap 'rm -rf "$tmp"' EXIT
# source side: "<path under src> <detector>" per comment
grep -rnE 'slither-disable' contracts/src | while IFS= read -r line; do
  f="${line%%:*}"; f="${f#contracts/src/}"
  d="$(printf '%s' "$line" | sed -E 's/.*slither-disable(-next-line|-start|-end)? +([a-z0-9,-]+).*/\2/')"
  echo "$f $d"
done | sort > "$tmp/src"
# doc side: the SA-n rows of the table
grep -E '^\| SA-[0-9]+ \|' SECURITY.md | awk -F'|' '{f=$3; d=$5; gsub(/[ `]/, "", f); gsub(/[ `]/, "", d); print f, d}' | sort > "$tmp/doc"
if ! diff "$tmp/src" "$tmp/doc" > "$tmp/diff"; then
  echo "slither exceptions differ (< in contracts/src without a SECURITY.md row, > row without a comment):"
  cat "$tmp/diff"; exit 1
fi
echo "slither exceptions: $(wc -l < "$tmp/src" | tr -d ' ') inline comments, each with its SECURITY.md row"
