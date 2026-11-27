#!/bin/bash
# R9: the plain-language guide has one numbered step per action, copy-pasteable commands that match the scripts'
# real options, names the Elysium public RPC and explorer and the about 24 hour exit, and has none of the banned copy.
set -eu
X_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
G="${SUBROSA_EXIT_GUIDE:-$X_DIR/../../../docs/runbooks/exit-without-website.md}"
fail() { printf 'FAIL test_exit_guide: %s\n' "$*"; exit 1; }
[ -f "$G" ] || { echo "SKIP test_exit_guide: guide not in this checkout (set SUBROSA_EXIT_GUIDE)"; exit 0; }
n="$(grep -cE '^[0-9]+\. ' "$G")"; [ "$n" -ge 12 ] || fail "only $n numbered steps"
grep -q 'https://rpc.elysium.kinetiq.xyz' "$G" && grep -q 'https://elysium.kinetiq.xyz/explorer' "$G" || fail "Elysium RPC or explorer missing"
grep -q -- '--chain 99901' "$G" && ! grep -q -- '--chain 4663' "$G" || fail "commands do not target chain 99901"
grep -q 'about 24 hours' "$G" || fail "the about 24 hour canonical exit is not said"
if grep -niE 'robinhood|usdg|arcus|lighter|chainlink|\bETH\b' "$G"; then fail "a retired chain, token or venue is still named"; fi
if grep -niE 'anonymous|invisible|unhackable|guarantee|risk[- ]free|\bfirst\b|[0-9]+(\.[0-9]+)? ?% (APY|APR|return)' "$G"; then fail "banned copy"; fi
for o in $(grep -oE '/bin/bash scripts/exit/[a-z]+\.sh.*' "$G" | grep -oE -- '--[a-z-]+' | sort -u); do
  grep -q -- "    $o)" "$X_DIR/exit.sh" || grep -q -- "    $o)" "$X_DIR/derive.sh" || fail "guide uses $o, which the scripts do not accept"
done
if grep -nE '\b(utilize|leverage|robust|seamless|cutting-edge)\b' "$G"; then fail "jargon"; fi
echo "ok   test_exit_guide: $n numbered steps, RPC + explorer named, no banned copy, every option in the commands exists"
echo "PASS test_exit_guide"
