# Test helpers for app/scripts/usage/test/test_*.sh (sourced). /bin/bash 3.2. No network: cast is a fixture stand-in.
set -eu
T_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
U_DIR="$(cd "$T_DIR/.." && pwd -P)"
FX="$T_DIR/fixtures"
TNAME="$(basename "$0" .sh)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-$TNAME.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
fail() { printf 'FAIL %s: %s\n' "$TNAME" "$*"; exit 1; }
ok() { printf 'ok   %s: %s\n' "$TNAME" "$*"; }
pass() { printf 'PASS %s\n' "$TNAME"; }
