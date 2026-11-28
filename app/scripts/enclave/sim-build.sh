#!/bin/bash
# Builds the dstack simulator image from the official source at the pinned commit (app/enclave-sim/
# Dockerfile.simulator). A first build compiles the guest agent (about 10 to 20 minutes). macOS bash 3.2 safe.
#   bash app/scripts/enclave/sim-build.sh          build, print the digest
#   bash app/scripts/enclave/sim-build.sh --pin    build, write the digest into app/compose.sim.yaml
set -eu
. "$(dirname "$0")/lib.sh"
META="$(mktemp)"; trap 'rm -f "$META"' EXIT
buildx build --provenance=false --sbom=false --build-arg SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" \
  --output "type=image,name=$SIM_REPO:local,rewrite-timestamp=true,unpack=false" \
  --metadata-file "$META" -f "$ROOT/app/enclave-sim/Dockerfile.simulator" "$ROOT" >&2 || die "simulator build failed"
D="$(sed -n 's/.*"containerimage.digest": *"\(sha256:[0-9a-f]*\)".*/\1/p' "$META" | head -1)"
[ -n "$D" ] || die "no digest from the simulator build"
if [ "${1:-}" = "--pin" ]; then
  sed -i.bak "s|^\( *image: *\)$SIM_REPO@sha256:[0-9a-f]\{64\} *$|\1$SIM_REPO@$D|" "$COMPOSE_SIM" && rm -f "$COMPOSE_SIM.bak"
  [ "$(pinned_digest "$COMPOSE_SIM" "$SIM_REPO")" = "$D" ] || die "could not write the digest into app/compose.sim.yaml"
fi
echo "$D"
