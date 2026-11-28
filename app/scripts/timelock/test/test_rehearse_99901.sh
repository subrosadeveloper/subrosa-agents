#!/bin/bash
# The run-sheet rehearsal with the chain id 99901: its own anvil forked from Elysium mainnet (read-only RPC reads;
# ELYSIUM_RPC_URL or the public RPC), deployed with the 99901 config (test owners) and the W1 listings. The adapter
# levers W1 refuses (D45) become a refusal check; the asset lever runs on USDC. rehearse.sh stops its own anvil.
set -eu
TL="$(cd "$(dirname "$0")/.." && pwd -P)"
o="$(/bin/bash "$TL/rehearse.sh" --chain 99901 2>&1)" || { printf '%s\n' "$o" | tail -5; printf 'FAIL test_rehearse_99901\n'; exit 1; }
printf '%s\n' "$o" | grep -q 'chain 99901): deployed and listed' || { printf '%s\n' "$o" | tail -3; printf 'FAIL test_rehearse_99901: not chain 99901\n'; exit 1; }
printf '%s\n' "$o" | grep -q 'ADAPTER (W1, D45): safe-batch refuses queue-adapter on 99901' || { printf 'FAIL test_rehearse_99901: no W1 adapter refusal\n'; exit 1; }
printf '%s\n' "$o" | grep -qE '^rehearsal PASS: ([0-9]+) of \1 \(elysium mode' || { printf '%s\n' "$o" | tail -3; printf 'FAIL test_rehearse_99901: no PASS line\n'; exit 1; }
printf '%s\n' "$o" | tail -1
printf 'PASS test_rehearse_99901\n'
