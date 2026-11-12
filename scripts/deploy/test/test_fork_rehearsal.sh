#!/bin/bash
# R11: full fork rehearsal (see fork_flow.sh). Needs network: RHC_RPC_URL or the public mainnet RPC; anvil only.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
. "$T_DIR/fork_flow.sh"
fork_rehearse
pass
