#!/bin/bash
# The usage scripts run under macOS /bin/bash 3.2, use ~/.foundry/bin/cast, and the committed files hold no real
# wallet address (only the synthetic 0x00..00xx test ones); addresses from the private runbook never appear.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
case "$(/bin/bash --version | head -1)" in *"version 3.2."*) ok "/bin/bash is 3.2" ;; *) fail "/bin/bash is not 3.2" ;; esac
for f in "$U_DIR"/*.sh "$T_DIR"/*.sh "$FX"/*.sh; do
  b="$(basename "$f")"; [ "$b" = test_bash32_and_privacy.sh ] && continue
  if grep -nE '(^|[^[:alnum:]_])(mapfile|readarray|declare -A|local -A|declare -n|coproc)([^[:alnum:]_]|$)|\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)|\|&|&>>' "$f" | grep -vE '^[0-9]+:[[:space:]]*#'; then fail "$b uses a construct bash 3.2 lacks"; fi
  /bin/bash -n "$f" || fail "$b does not parse"
done
grep -q 'CAST="${USAGE_CAST:-$HOME/.foundry/bin/cast}"' "$U_DIR/gas_runway.sh" || fail "cast path"
grep -q 'mkdir -p "$(dirname "$READINGS")"' "$U_DIR/gas_runway.sh" || fail "readings folder not mkdir -p"
ok "bash 3.2 constructs only; ~/.foundry/bin/cast; mkdir -p"
APPD="$(cd "$U_DIR/../../../app" && pwd -P)"
FILES="$(ls "$U_DIR"/*.sh "$T_DIR"/*.sh "$FX"/* "$APPD"/src/usage/* "$APPD"/test/usage/*.ts "$APPD"/test/usage/fixtures/* 2>/dev/null || true)"
for f in $FILES; do
  if grep -oE '0x[0-9a-fA-F]+' "$f" | awk 'length($0) == 42' | grep -viE '^0x0{38}[0-9a-f]{2}$|^0x(1{40}|2{40})$' | head -1 | grep -q .; then fail "$(basename "$f") holds a non-synthetic address"; fi
done
RB="${SUBROSA_WALLETS_RUNBOOK:-$U_DIR/../../../../docs/runbooks/testnet-wallets.md}"
if [ -f "$RB" ]; then
  for a in $(grep -oE '0x[0-9a-fA-F]{40}' "$RB" | sort -u); do
    for f in $FILES; do grep -qi "$a" "$f" && fail "$(basename "$f") holds a runbook address"; done
  done
  ok "no runbook address in committed usage files"
fi
ok "only synthetic addresses in committed usage files"
pass
