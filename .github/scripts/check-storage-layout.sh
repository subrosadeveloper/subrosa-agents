#!/bin/bash
# TEST-7: the storage layout of every deployed contract matches its committed snapshot in contracts/storage-layout/.
# AgentVault is a clone of one implementation (AgentVaultFactory), so a moved slot would corrupt every live vault on
# the next implementation; the other contracts are snapshotted too so any layout change is a reviewed diff.
#   /bin/bash .github/scripts/check-storage-layout.sh            # diff, exit 1 on any change
#   /bin/bash .github/scripts/check-storage-layout.sh --write    # regenerate the snapshots (commit them with the change)
# Needs forge (also looked up in ~/.foundry/bin). Run by ci-local and ci.yml.
set -u
export PATH="$HOME/.foundry/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
SNAP="$ROOT/contracts/storage-layout"
CONTRACTS="AgentVault AgentVaultFactory AgentRegistry ReceiptBoard SubscriptionRouter PythPriceSource LifiAdapter UniswapV3Adapter UniswapV4Adapter ZeroExAdapter"
mode="${1:-check}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/layout.XXXXXX")" || exit 1
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$SNAP"
fail=0
cd "$ROOT/contracts" || exit 1
for c in $CONTRACTS; do
  if ! forge inspect "$c" storageLayout --json > "$tmp/$c.raw" 2> "$tmp/$c.err"; then
    echo "layout $c: forge inspect failed"; cat "$tmp/$c.err"; fail=1; continue
  fi
  python3 -I "$ROOT/.github/scripts/layout_normalize.py" < "$tmp/$c.raw" > "$tmp/$c.json" || { echo "layout $c: normalise failed"; fail=1; continue; }
  if [ "$mode" = "--write" ]; then
    cp "$tmp/$c.json" "$SNAP/$c.json"; echo "wrote contracts/storage-layout/$c.json"
  elif [ ! -f "$SNAP/$c.json" ]; then
    echo "layout $c: no snapshot (run with --write and commit it)"; fail=1
  elif ! diff -u "$SNAP/$c.json" "$tmp/$c.json" > "$tmp/$c.diff"; then
    echo "layout $c: CHANGED against contracts/storage-layout/$c.json"; cat "$tmp/$c.diff"; fail=1
  fi
done
for f in "$SNAP"/*.json; do
  n="$(basename "$f" .json)"
  case " $CONTRACTS " in *" $n "*) ;; *) echo "layout: stale snapshot $n.json (not in the checked list)"; fail=1;; esac
done
[ "$mode" != "--write" ] && [ "$fail" = 0 ] && echo "storage layout: $(echo $CONTRACTS | wc -w | tr -d ' ') contracts match their snapshots"
exit "$fail"
