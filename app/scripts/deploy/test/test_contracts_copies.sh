#!/bin/bash
# R9 wrapper so the shell test loop covers it: bun test of contracts-copies.test.ts + gen-contracts.ts --check.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
BUN="/opt/homebrew/bin/bun"; [ -x "$BUN" ] || BUN="$HOME/.bun/bin/bun"
[ -x "$BUN" ] || fail "bun not found"
( cd "$ROOT" && "$BUN" app/scripts/deploy/gen-contracts.ts --check ) || fail "generated copies are stale"
( cd "$ROOT" && "$BUN" test app/scripts/deploy/test/contracts-copies.test.ts ) > "$WORK/bun" 2>&1 || fail "$(tail -5 "$WORK/bun")"
ok "$(grep -E '^ *[0-9]+ pass' "$WORK/bun" | tr -s ' ')"
pass
