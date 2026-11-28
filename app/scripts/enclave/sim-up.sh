#!/bin/bash
# Starts the enclave on the dstack simulator: containers subrosa-dstack-sim and subrosa-enclave-sim, API on
# 127.0.0.1:48787 (SUBROSA_SIM_PORT to change). Refuses to start an image that is not the pinned digest.
# macOS bash 3.2 safe. Stop with app/scripts/enclave/sim-down.sh.
set -eu
. "$(dirname "$0")/lib.sh"
bash "$ROOT/app/scripts/enclave/app-compose.sh" --check >/dev/null
bash "$ROOT/app/scripts/enclave/build.sh" --check
SIMPIN="$(pinned_digest "$COMPOSE_SIM" "$SIM_REPO")"
[ -n "$SIMPIN" ] || die "app/compose.sim.yaml does not pin $SIM_REPO by digest"
docker image inspect "$SIM_REPO@$SIMPIN" >/dev/null 2>&1 \
  || die "simulator image $SIMPIN is not on this machine: run app/scripts/enclave/sim-build.sh (a build on another machine can give another digest; --pin records yours)"
# the attestation the simulator replays, derived for this repo's compose hash from the upstream fixture in the image
mkdir -p "$SIM_STATE"; chmod 700 "$SIM_STATE"
HASH="$(bash "$ROOT/app/scripts/enclave/app-compose.sh" --check)"
docker run --rm --network none --entrypoint cat "$SIM_REPO@$SIMPIN" /sim/attestation.bin > "$SIM_STATE/attestation.upstream.bin" \
  || die "could not read the upstream fixture from the simulator image"
python3 -I "$ROOT/app/scripts/enclave/attest_lib.py" fixture "$SIM_STATE/attestation.upstream.bin" "$SIM_STATE/attestation.bin" "$HASH"
chmod 644 "$SIM_STATE/attestation.bin"
sim_compose up -d --no-build --pull never
i=0
until curl -fsS -m 2 "http://127.0.0.1:$SIM_PORT/v1/health" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then docker logs --tail 30 "$SIM_ENCLAVE" >&2 || true; die "enclave did not answer on port $SIM_PORT"; fi
  sleep 1
done
echo "enclave on the simulator: http://127.0.0.1:$SIM_PORT (containers $SIM_DSTACK, $SIM_ENCLAVE)"
