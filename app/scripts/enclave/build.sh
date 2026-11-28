#!/bin/bash
# Reproducible build of the enclave image (FS-2). macOS bash 3.2 safe. Needs docker with buildx.
#   bash app/scripts/enclave/build.sh           build (cached), print the digest
#   bash app/scripts/enclave/build.sh --prove   build twice with no cache, fail unless both digests are equal
#   bash app/scripts/enclave/build.sh --check   build, fail unless the digest is the one pinned in app/compose.yaml
#   bash app/scripts/enclave/build.sh --pin     build twice with no cache, write the digest into app/compose.yaml and
#                                           refresh app/app-compose.json (both must be committed)
set -eu
. "$(dirname "$0")/lib.sh"
prove() {
  A="$(build_enclave --no-cache)" || die "build 1 failed"
  B="$(build_enclave --no-cache)" || die "build 2 failed"
  echo "build 1: $A"; echo "build 2: $B"
  [ -n "$A" ] && [ "$A" = "$B" ] || die "the two builds differ: the image is not reproducible"
  echo "reproducible: two builds with no cache gave the same image digest"
}
case "${1:-}" in
  "") D="$(build_enclave)" || die "build failed"; echo "$D";;
  --prove) prove;;
  --check)
    D="$(build_enclave)" || die "build failed"
    P="$(pinned_digest "$COMPOSE" "$ENCLAVE_REPO")"
    [ -n "$P" ] || die "app/compose.yaml does not pin $ENCLAVE_REPO by digest"
    [ "$D" = "$P" ] || die "image built from this tree is $D but app/compose.yaml pins $P (run build.sh --pin and commit)"
    echo "pinned digest matches this tree: $D";;
  --pin)
    prove
    sed -i.bak "s|^\( *image: *\)$ENCLAVE_REPO@sha256:[0-9a-f]\{64\} *$|\1$ENCLAVE_REPO@$A|" "$COMPOSE" && rm -f "$COMPOSE.bak"
    [ "$(pinned_digest "$COMPOSE" "$ENCLAVE_REPO")" = "$A" ] || die "could not write the digest into app/compose.yaml"
    echo "pinned $A; compose hash now $(bash "$ROOT/app/scripts/enclave/app-compose.sh")";;
  *) die "unknown option $1";;
esac
