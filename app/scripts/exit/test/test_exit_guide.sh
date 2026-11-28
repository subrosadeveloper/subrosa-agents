#!/bin/bash
# R9: the plain-language guide has one numbered step per action, copy-pasteable commands that match the scripts'
# real options, names the Elysium public RPC and explorer and the about 24 hour exit, and has none of the banned copy.
set -eu
X_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
G="${SUBROSA_EXIT_GUIDE:-$X_DIR/../../../../docs/runbooks/exit-without-website.md}"
fail() { printf 'FAIL test_exit_guide: %s\n' "$*"; exit 1; }
# PI-3: the forced-inclusion route ships in the public files (SECURITY.md, the README pointer, exit.sh --forced-inclusion):
# the HyperEVM delayed inbox, sendL2Message, the SequencerInbox, forceInclusion and the 86,400 s / 69,120-block delay.
R="$X_DIR/../../.."
FI="$(/bin/bash "$X_DIR/exit.sh" --forced-inclusion)" || fail "exit.sh --forced-inclusion failed"
/bin/bash "$X_DIR/exit.sh" --help | grep -q -- '--forced-inclusion' || fail "--help does not name --forced-inclusion"
for src in SECURITY.md exit.sh; do
  if [ "$src" = SECURITY.md ]; then t="$(awk '/^## If Elysium will not take your transactions/{on=1; print; next} on && /^## /{exit} on' "$R/SECURITY.md")"; else t="$FI"; fi
  for want in 0xce59f8B65ad41C9DAE4c07A0571a39824bD92cff 0x7f3Ff53aecB87261206ad3bDc27A88b6D8420fa6 'sendL2Message(bytes)' \
      forceInclusion maxTimeVariation '86,400 seconds' '69,120 HyperEVM blocks' 'about 24 hours' 'rpc.hyperliquid.xyz/evm' '--chain 99901'; do
    printf '%s' "$t" | grep -qF -- "$want" || fail "$src forced-inclusion route lacks: $want"
  done
  if printf '%s' "$t" | grep -niE 'anonymous|invisible|unhackable|guarantee|risk[- ]free'; then fail "$src: banned copy"; fi
done
grep -qi 'forced inclusion' "$R/README.md" && grep -q -- '--forced-inclusion' "$R/README.md" || fail "README has no forced-inclusion pointer"
echo "ok   test_exit_guide: forced-inclusion route in SECURITY.md, README and exit.sh --forced-inclusion"
[ -f "$G" ] || { echo "SKIP test_exit_guide: private guide not in this checkout (set SUBROSA_EXIT_GUIDE)"; echo "PASS test_exit_guide"; exit 0; }
n="$(grep -cE '^[0-9]+\. ' "$G")"; [ "$n" -ge 12 ] || fail "only $n numbered steps"
grep -q 'https://rpc.elysium.kinetiq.xyz' "$G" && grep -q 'https://elysium.kinetiq.xyz/explorer' "$G" || fail "Elysium RPC or explorer missing"
grep -q -- '--chain 99901' "$G" && ! grep -q -- '--chain 4663' "$G" || fail "commands do not target chain 99901"
grep -q 'about 24 hours' "$G" || fail "the about 24 hour canonical exit is not said"
if grep -niE 'robinhood|usdg|arcus|lighter|chainlink|\bETH\b' "$G"; then fail "a retired chain, token or venue is still named"; fi
if grep -niE 'anonymous|invisible|unhackable|guarantee|risk[- ]free|\bfirst\b|[0-9]+(\.[0-9]+)? ?% (APY|APR|return)' "$G"; then fail "banned copy"; fi
for o in $(grep -oE '/bin/bash app/scripts/exit/[a-z]+\.sh.*' "$G" | grep -oE -- '--[a-z-]+' | sort -u); do
  grep -q -- "    $o)" "$X_DIR/exit.sh" || grep -q -- "    $o)" "$X_DIR/derive.sh" || fail "guide uses $o, which the scripts do not accept"
done
if grep -nE '\b(utilize|leverage|robust|seamless|cutting-edge)\b' "$G"; then fail "jargon"; fi
echo "ok   test_exit_guide: $n numbered steps, RPC + explorer named, no banned copy, every option in the commands exists"
echo "PASS test_exit_guide"
