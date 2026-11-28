#!/bin/bash
# Stops and removes only the simulator stack this repo started (compose project subrosa-enclave-sim: its two
# containers, network and volumes). --keep-data keeps the sealed volume. macOS bash 3.2 safe.
set -eu
. "$(dirname "$0")/lib.sh"
if [ "${1:-}" = "--keep-data" ]; then sim_compose down --remove-orphans; else sim_compose down --volumes --remove-orphans; fi
