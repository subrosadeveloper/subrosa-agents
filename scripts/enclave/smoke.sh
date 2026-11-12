#!/bin/bash
# Smoke test through the enclave running on the simulator (start it with sim-up.sh). Test keys only: a fresh
# throwaway wallet per run in ~/.subrosa/enclave-test/sim (mode 600), never printed. Nothing is sent to any chain or
# venue. macOS bash 3.2 safe.
set -eu
. "$(dirname "$0")/lib.sh"
export PATH="/opt/homebrew/bin:$HOME/.bun/bin:$PATH"
KEYDIR="$HOME/.subrosa/enclave-test/sim"
mkdir -p "$KEYDIR"; chmod 700 "$KEYDIR"
URL="http://127.0.0.1:$SIM_PORT"
HASH="$(bash "$ROOT/scripts/enclave/app-compose.sh" --check)"
run() { ( cd "$ROOT/app" && SUBROSA_SIM_URL="$URL" SUBROSA_SIM_KEYDIR="$KEYDIR" EXPECT_COMPOSE_HASH="$HASH" bun test/enclave/sim-smoke.ts "$@" ); }
run first
N="$(docker exec "$SIM_ENCLAVE" sh -c 'ls /data/sealed | grep -c "\.sealed$"' || true)"
if [ "${N:-0}" -gt 0 ]; then echo "PASS  sealed blobs on the enclave volume: $N (AES-256-GCM under a key from the simulator's GetKey)"; else die "no sealed blobs under /data/sealed"; fi
docker restart "$SIM_ENCLAVE" >/dev/null
i=0
until curl -fsS -m 2 "$URL/v1/health" >/dev/null 2>&1; do i=$((i + 1)); [ "$i" -le 60 ] || die "enclave did not come back after restart"; sleep 1; done
run after-restart
echo "smoke: all checks passed"
