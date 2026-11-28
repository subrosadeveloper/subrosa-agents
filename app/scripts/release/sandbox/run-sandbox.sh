#!/bin/bash
# Host side (macOS, colima/docker): run the whole-queue stress test in a fresh Ubuntu 26.04 container, nothing real.
# Usage: app/scripts/release/sandbox/run-sandbox.sh clean|inject [out dir]
# Reads (read-only mounts): this worktree, the private repo, the docs folder, the local public mirror, the owner's
# PUBLIC signing keys (allowed_signers). Remotes, GitHub and Telegram are local stand-ins inside the container.
set -euo pipefail
SC="${1:?clean|inject}"
HERE="$(cd "$(dirname "$0")/../../../.." && pwd)"          # the worktree root
ROOT="${SUBROSA_ROOT:-$HOME/Documents/GitHub/Subrosa}"
OUT="${2:-$HOME/.subrosa/release-sandbox/$SC-$(date -u +%Y%m%dT%H%M%SZ)}"
PORT="${PORT:-48810}"
mkdir -p "$OUT"
docker build -q -t subrosa-release-sandbox:26.04 "$HERE/app/scripts/release/sandbox" >/dev/null
# the public identity only (name and email), never the key
NAME="$(sed -n 's/^export SYNC_PUBLIC_NAME=//p' "$ROOT/docs/sync/public.env" | tr -d '"')"
EMAIL="$(sed -n 's/^export SYNC_PUBLIC_EMAIL=//p' "$ROOT/docs/sync/public.env" | tr -d '"')"
docker run --rm --name "subrosa-release-sbx-$SC" --cpus 2 --memory 2600m \
  -e PORT="$PORT" -e KNOWN_HOLDS="${KNOWN_HOLDS:-}" -e SYNC_PUBLIC_NAME="$NAME" -e SYNC_PUBLIC_EMAIL="$EMAIL" \
  -v "$HERE:/src:ro" -v "$ROOT/backend:/seed/private:ro" -v "$ROOT/docs:/seed/docs:ro" \
  -v "$ROOT/public-mirror.git:/seed/public.git:ro" -v "$HOME/.ssh/allowed_signers:/seed/allowed_signers:ro" \
  -v "$OUT:/out" subrosa-release-sandbox:26.04 \
  bash -c "/src/app/scripts/release/sandbox/setup.sh && python3 /src/app/scripts/release/sandbox/stress.py $SC" \
  > "$OUT/console.log" 2>&1 && rc=0 || rc=$?
grep -E '^(PASS|FAIL)|checks passed|setup:' "$OUT/console.log" || tail -30 "$OUT/console.log"
echo "exit $rc, logs in $OUT"
exit $rc
