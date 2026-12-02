#!/bin/bash
# R4: macOS bash 3.2 only. Greps the owner scripts and tests for constructs 3.2 lacks, checks every script parses and
# runs under /bin/bash (asserted 3.2), uses absolute tool paths, and mkdir -p's its outputs.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
case "$(/bin/bash --version | head -1)" in *"version 3.2."*) ok "/bin/bash is 3.2" ;; *) fail "/bin/bash is not 3.2" ;; esac
FILES="$D_DIR/lib.sh $D_DIR/phala-deploy.sh $D_DIR/doctor.sh $D_DIR/deploy.sh $D_DIR/check-deploy.sh $D_DIR/queue-listings.sh $D_DIR/apply-listings.sh $D_DIR/queue-plans.sh $D_DIR/launch-batch.sh $D_DIR/../ops/policy-limits.sh $(ls "$T_DIR"/*.sh "$D_DIR"/../ops/test/*.sh)"
for f in $FILES; do
  b="$(basename "$f")"
  [ "$b" = "test_bash32_lint.sh" ] && continue
  if grep -nE '(^|[^[:alnum:]_])(mapfile|readarray|declare -A|local -A|typeset -A|declare -n|local -n|coproc)([^[:alnum:]_]|$)|\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)|\[-1\]|\|&|&>>|\$\{[A-Za-z_]+\[@\]\}' "$f" | grep -vE '^[0-9]+:[[:space:]]*#'; then
    fail "$b uses a construct bash 3.2 lacks"
  fi
  /bin/bash -n "$f" || fail "$b does not parse under /bin/bash"
done
ok "no mapfile/declare -A/negative index/array expansion/|& in $(echo $FILES | wc -w | tr -d ' ') files"
for s in deploy.sh check-deploy.sh queue-listings.sh apply-listings.sh launch-batch.sh; do
  head -1 "$D_DIR/$s" | grep -q '^#!/bin/bash$' || fail "$s shebang"
  grep -q '^set -eu' "$D_DIR/$s" || fail "$s lacks set -eu"
  o="$(/bin/bash "$D_DIR/$s" 2>&1 || true)"
  printf '%s\n' "$o" | grep -q "STOP: usage: $s" || fail "$s did not run under /bin/bash: $o"
  grep -nE '(^|[ ;(])(cast|forge|anvil|jq|bun) ' "$D_DIR/$s" | grep -v '^\s*[0-9]*:\s*#' && fail "$s calls a tool without its absolute path"
done
grep -q 'CAST="$HOME/.foundry/bin/cast"' "$D_DIR/lib.sh" && grep -q 'FORGE="$HOME/.foundry/bin/forge"' "$D_DIR/lib.sh" || fail "tool paths"
ok "each script runs under /bin/bash and uses ~/.foundry/bin paths"
grep -q 'mkdir -p "$STAGE_DIR" "$LOG_DIR" "$DEPLOY_DIR"' "$D_DIR/deploy.sh" || fail "deploy.sh mkdir -p"
grep -q 'mkdir -p "$OUTD"' "$D_DIR/queue-listings.sh" || fail "queue-listings.sh mkdir -p"
grep -q 'mkdir -p "$OUTD"' "$D_DIR/launch-batch.sh" || fail "launch-batch.sh mkdir -p"
grep -q 'mkdir -p "$STAGE_DIR" "$LOG_DIR"' "$D_DIR/apply-listings.sh" || fail "apply-listings.sh mkdir -p"
ok "outputs created with mkdir -p"
pass
