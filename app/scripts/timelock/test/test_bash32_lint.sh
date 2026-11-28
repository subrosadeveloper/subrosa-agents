#!/bin/bash
# The timelock owner scripts: macOS /bin/bash 3.2 only constructs, parse under /bin/bash, absolute tool paths,
# `set -eu`, a usage line when run bare, and mkdir -p on every output folder.
set -eu
TL="$(cd "$(dirname "$0")/.." && pwd -P)"
fail() { printf 'FAIL test_bash32_lint: %s\n' "$*"; exit 1; }
ok() { printf 'ok   test_bash32_lint: %s\n' "$*"; }
case "$(/bin/bash --version | head -1)" in *"version 3.2."*) ;; *) fail "/bin/bash is not 3.2" ;; esac
for f in "$TL"/*.sh "$TL"/test/*.sh; do
  b="$(basename "$f")"
  [ "$b" = "test_bash32_lint.sh" ] && continue
  if grep -nE '(^|[^[:alnum:]_])(mapfile|readarray|declare -A|local -A|typeset -A|declare -n|local -n|coproc)([^[:alnum:]_]|$)|\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)|\[-1\]|\|&|&>>|\$\{[A-Za-z_]+\[@\]\}' "$f" | grep -vE '^[0-9]+:[[:space:]]*#'; then
    fail "$b uses a construct bash 3.2 lacks"
  fi
  /bin/bash -n "$f" || fail "$b does not parse"
done
ok "every script parses under /bin/bash 3.2 and avoids 3.2-missing constructs"
for s in safe-batch.sh apply.sh status.sh ledger.sh rehearse.sh; do
  head -1 "$TL/$s" | grep -q '^#!/bin/bash$' || fail "$s shebang"
  grep -q '^set -eu' "$TL/$s" || fail "$s lacks set -eu"
  grep -nE '(^|[ ;(])(cast|forge|anvil|jq|shasum) ' "$TL/$s" | grep -v '^[0-9]*:[[:space:]]*#' && fail "$s calls a tool without its absolute path"
  o="$(/bin/bash "$TL/$s" 2>&1 < /dev/null || true)"
  case "$s" in rehearse.sh) ;; *) printf '%s\n' "$o" | grep -q 'STOP: usage:' || fail "$s bare run: $o" ;; esac
done
grep -q 'mkdir -p "$D"' "$TL/safe-batch.sh" && grep -q 'mkdir -p "$LOGD"' "$TL/rehearse.sh" && grep -q 'mkdir -p "$(dirname "$LEDGER")"' "$TL/ledger.sh" || fail "mkdir -p"
ok "absolute tool paths, set -eu, usage on a bare run, outputs made with mkdir -p"
printf 'PASS test_bash32_lint\n'
