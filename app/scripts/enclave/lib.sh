#!/bin/bash
# Shared by the scripts in app/scripts/enclave (macOS bash 3.2 safe). Source it; do not run it.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
ENCLAVE_REPO="subrosa-enclave"                 # local image name; a real host needs a registry name (see README)
SIM_REPO="subrosa-dstack-sim"
COMPOSE="$ROOT/app/compose.yaml"
COMPOSE_SIM="$ROOT/app/compose.sim.yaml"
# Fixed build time (2026-01-01T00:00:00Z): every file and layer in the image carries it, so the digest depends only
# on the sources. Never "now".
SOURCE_DATE_EPOCH=1767225600
export SOURCE_DATE_EPOCH

die() { echo "error: $*" >&2; exit 1; }
sha256_file() { shasum -a 256 "$1" | cut -d' ' -f1; }

# buildx as a docker plugin, or the standalone binary (brew install docker-buildx)
buildx() {
  if docker buildx version >/dev/null 2>&1; then docker buildx "$@"
  elif command -v docker-buildx >/dev/null 2>&1; then docker-buildx "$@"
  else die "docker buildx not found (brew install docker-buildx)"; fi
}

# The digest pinned for a repository name in a compose file: first "image: <repo>@sha256:<64 hex>".
pinned_digest() { # pinned_digest <compose file> <repo>
  sed -n "s|^ *image: *$2@\(sha256:[0-9a-f]\{64\}\) *$|\1|p" "$1" | head -1
}

# Builds the enclave image; prints its digest. Extra args go to buildx (e.g. --no-cache).
build_enclave() {
  local meta; meta="$(mktemp)"
  buildx build "$@" --quiet --provenance=false --sbom=false \
    --build-arg SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" \
    --output "type=image,name=$ENCLAVE_REPO:local,rewrite-timestamp=true,unpack=false" \
    --metadata-file "$meta" -f "$ROOT/app/Dockerfile" "$ROOT" >/dev/null || { rm -f "$meta"; return 1; }
  sed -n 's/.*"containerimage.digest": *"\(sha256:[0-9a-f]*\)".*/\1/p' "$meta" | head -1
  rm -f "$meta"
}

# The simulator stack: one compose project, fixed names, one loopback port.
SIM_PROJECT="subrosa-enclave-sim"
SIM_ENCLAVE="subrosa-enclave-sim"            # container names (compose.sim.yaml)
SIM_DSTACK="subrosa-dstack-sim"
SIM_PORT="${SUBROSA_SIM_PORT:-48787}"
SIM_GATEWAY="10.87.46.1"                     # compose.sim.yaml network gateway: where the published port arrives from
# Simulator state outside every repo: the derived attestation fixture (not a secret) and the smoke test's throwaway keys.
SIM_STATE="$HOME/.subrosa/enclave-test/sim"
sim_compose() {
  SUBROSA_SIM_ATTESTATION="$SIM_STATE/attestation.bin" SUBROSA_SIM_PORT="$SIM_PORT" REGION_MODE=header REGION_TRUSTED_PROXIES="$SIM_GATEWAY" REGION_COUNTRY_HEADER=CF-IPCountry \
  NET=testnet docker compose -p "$SIM_PROJECT" -f "$COMPOSE" -f "$COMPOSE_SIM" "$@"
}
