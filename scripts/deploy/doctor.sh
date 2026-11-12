#!/bin/bash
# doctor.sh [testnet|mainnet] [rpc-url]: read-only check of the project wallets. /bin/bash 3.2.
#   testnet (default; board line 39): the wallets in the private testnet runbook, ~/.subrosa/testnet-keystores, 46630.
#   mainnet (board line 50): the pack made by scripts/wallets/make-pack.sh, ~/.subrosa/mainnet-keystores, 4663.
# A lone rpc-url argument (the old form) means testnet.
# For each role it checks: keystore present with mode 600, keystore dir mode 700, the address the keystore opens to
# equals the listed address, and the balance on the chain. Password files are never opened by this script: cast opens
# the keystore with the password file itself and returns only the address (DOCTOR_NO_DECRYPT=1 skips that step).
# Testnet: every role needs a password file (mode 600). Mainnet: passwords are typed at a prompt, so only the roles the
# owner saved one for (--save-password, e.g. the relayer) are opened; the rest are listed as "opens at its prompt", and
# a missing safe-signer-2/3 keystore is a warning (moved to its holder), not a failure.
# It never signs, sends or prints a key or password. Addresses are not in this repo. Sources, first found wins:
#   SUBROSA_WALLETS_ENV   file of lines   <role>=0x<address>   (mainnet default: <keystore dir>/addresses.env)
#   SUBROSA_WALLETS_RUNBOOK  testnet default: <backend>/../docs/runbooks/testnet-wallets.md, table rows
#                            | role | 0x<address> | <keystore path> | ... |
# Other overrides: SUBROSA_KEYSTORE_DIR, SUBROSA_CHAIN_ID.
# Exit 0 when every check passes (an unfunded wallet is a warning, not a failure), 1 otherwise.
set -eu
CAST="$HOME/.foundry/bin/cast"
HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(cd "$HERE/../.." && pwd -P)"
NET=testnet
case "${1:-}" in testnet|mainnet) NET="$1"; shift ;; esac
if [ "$NET" = mainnet ]; then
  RPC="${1:-https://rpc.mainnet.chain.robinhood.com}"
  CHAIN="${SUBROSA_CHAIN_ID:-4663}"
  KSDIR="${SUBROSA_KEYSTORE_DIR:-$HOME/.subrosa/mainnet-keystores}"
  [ -n "${SUBROSA_WALLETS_ENV:-}" ] || SUBROSA_WALLETS_ENV="$KSDIR/addresses.env"
else
  RPC="${1:-https://rpc.testnet.chain.robinhood.com}"
  CHAIN="${SUBROSA_CHAIN_ID:-46630}"
  KSDIR="${SUBROSA_KEYSTORE_DIR:-$HOME/.subrosa/testnet-keystores}"
fi
RUNBOOK="${SUBROSA_WALLETS_RUNBOOK:-$ROOT/../docs/runbooks/testnet-wallets.md}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-doctor.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
LIST="$WORK/roles"
bad=0; warn=0

say() { printf '%s\n' "$*"; }
problem() { say "  FAIL $*"; bad=$((bad + 1)); }

# mode_of <path>: octal permission bits (macOS stat -f, Linux stat -c).
mode_of() { stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1" 2>/dev/null || echo '?'; }

if [ -n "${SUBROSA_WALLETS_ENV:-}" ]; then
  [ -f "$SUBROSA_WALLETS_ENV" ] || { say "STOP: wallet list $SUBROSA_WALLETS_ENV not found (mainnet: run scripts/wallets/make-pack.sh first)"; exit 1; }
  grep -E '^[a-z0-9-]+=0x[0-9a-fA-F]{40}[[:space:]]*$' "$SUBROSA_WALLETS_ENV" | tr '=' ' ' | awk '{print $1, $2}' > "$LIST" || true
  SRC="$SUBROSA_WALLETS_ENV"
else
  [ -f "$RUNBOOK" ] || { say "STOP: runbook not found: $RUNBOOK (set SUBROSA_WALLETS_RUNBOOK or SUBROSA_WALLETS_ENV)"; exit 1; }
  awk -F'|' '{ r=$2; a=$3; gsub(/[[:space:]]/, "", r); gsub(/[[:space:]]/, "", a);
    if (a ~ /^0x[0-9a-fA-F]+$/ && length(a) == 42) print r, a }' "$RUNBOOK" > "$LIST"
  SRC="$RUNBOOK"
fi
n=$(wc -l < "$LIST" | tr -d ' ')
[ "$n" -gt 0 ] || { say "STOP: no '<role> 0x<address>' rows in $SRC"; exit 1; }
say "== $NET wallets (chain $CHAIN): $n roles from $SRC"

say "== Keystore dir $KSDIR"
if [ -d "$KSDIR" ]; then
  m="$(mode_of "$KSDIR")"; [ "$m" = "700" ] && say "  ok   dir mode 700" || problem "dir mode $m (want 700)"
else
  problem "missing directory"
fi

say "== Chain"
online=1
cid="$("$CAST" chain-id --rpc-url "$RPC" 2>/dev/null || echo '')"
if [ -z "$cid" ]; then
  say "  WARN rpc unreachable ($RPC): balances skipped"; warn=$((warn + 1)); online=0
elif [ "$cid" != "$CHAIN" ]; then
  problem "rpc chain id $cid, want $CHAIN: balances skipped"; online=0
else
  say "  ok   chain id $cid"
fi

say "== Roles"
while read -r role want; do
  ks="$KSDIR/subrosa-$NET-$role"; pw="$ks.password"; line="$role $want"; fail_here=0
  if [ ! -f "$ks" ]; then
    case "$NET:$role" in
      mainnet:safe-signer-2|mainnet:safe-signer-3) say "  WARN $role: no keystore here (moved to its holder?)"; warn=$((warn + 1)) ;;
      *) problem "$role: no keystore $ks" ;;
    esac
    continue
  fi
  m="$(mode_of "$ks")"; [ "$m" = "600" ] || { problem "$role: keystore mode $m (want 600)"; fail_here=1; }
  if [ ! -f "$pw" ]; then
    if [ "$NET" = mainnet ]; then line="$line  opens at its prompt (no password file)"; else problem "$role: no password file"; fail_here=1; fi
  else m="$(mode_of "$pw")"; [ "$m" = "600" ] || { problem "$role: password file mode $m (want 600)"; fail_here=1; }; fi
  if [ "${DOCTOR_NO_DECRYPT:-0}" != "1" ] && [ -f "$pw" ]; then
    got="$("$CAST" wallet address --keystore "$ks" --password-file "$pw" 2>/dev/null | grep -Eo '0x[0-9a-fA-F]{40}' | head -1 || true)"
    lw="$(printf '%s' "$want" | tr 'A-F' 'a-f')"; lg="$(printf '%s' "$got" | tr 'A-F' 'a-f')"
    if [ -z "$got" ]; then problem "$role: keystore did not open with its password file"; fail_here=1
    elif [ "$lg" != "$lw" ]; then problem "$role: keystore opens to $got, runbook says $want"; fail_here=1
    else line="$line  address matches"; fi
  fi
  if [ "$online" = "1" ]; then
    b="$("$CAST" balance "$want" --ether --rpc-url "$RPC" 2>/dev/null || echo '?')"
    line="$line  balance $b ETH"
    case "$b" in 0|0.0|0.000000000000000000|'?') warn=$((warn + 1)); line="$line (unfunded)" ;; esac
  fi
  [ "$fail_here" = "0" ] && say "  ok   $line"
done < "$LIST"

if [ "$bad" -gt 0 ]; then say "doctor: $bad problem(s), $warn warning(s)"; exit 1; fi
say "doctor: all $n $NET wallets in place, $warn warning(s). Read-only: nothing signed or sent."
