#!/bin/bash
# DEP-7: every deployed contract's runtime code stays under the EIP-170 limit (24,576 bytes) with headroom: fail above
# 95% (23,347 bytes) so a later fix never blocks a deploy. Scripts are skipped (Deploy.s.sol is never deployed on chain).
#   /bin/bash .github/scripts/check-contract-sizes.sh
# Needs forge (also looked up in ~/.foundry/bin). Run by ci-local and ci.yml.
set -u
export PATH="$HOME/.foundry/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
CONTRACTS="AgentVault AgentVaultFactory AgentRegistry ReceiptBoard SubscriptionRouter PythPriceSource LifiAdapter UniswapV3Adapter UniswapV4Adapter ZeroExAdapter"
cd "$ROOT/contracts" || exit 1
json="$(forge build --sizes --json --skip test --skip script 2>/dev/null)" || { echo "sizes: forge build --sizes failed"; forge build --sizes --skip test --skip script; exit 1; }
printf '%s' "$json" | python3 -I -c '
import json, sys
limit, cap = 24576, 24576 * 95 // 100
names = sys.argv[1].split()
d = json.load(sys.stdin)
bad = 0
for n in names:
    if n not in d:
        print(f"sizes {n}: missing from forge build --sizes"); bad = 1; continue
    r = d[n]["runtime_size"]
    state = "ok" if r <= cap else ("OVER 95%" if r <= limit else "OVER EIP-170")
    print(f"{state:12} {n:20} runtime {r:>6} bytes  headroom {limit - r:>6}")
    bad |= r > cap
print(f"contract sizes: limit {limit}, fail above {cap}" + (" (FAILED)" if bad else ", all under"))
sys.exit(bad)' "$CONTRACTS"
