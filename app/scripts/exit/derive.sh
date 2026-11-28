#!/bin/bash
# Print the strategy account (master) ADDRESSES your wallet controls. Read-only: no network call at all.
#   /bin/bash app/scripts/exit/derive.sh --index 0 [--count 3] [--sign-with ledger|trezor|interactive|account:NAME]
# Without --sign-with, paste the account signature at the hidden prompt. Prints addresses only, never a key.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

INDEX=0; COUNT=1; SIGN_WITH=""
while [ $# -gt 0 ]; do
  case "$1" in
    --index) INDEX="${2:-}"; shift 2 ;;
    --count) COUNT="${2:-}"; shift 2 ;;
    --sign-with) SIGN_WITH="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
is_uint "$INDEX" || die "--index must be a whole number"
is_uint "$COUNT" && [ "$COUNT" -ge 1 ] && [ "$COUNT" -le 64 ] || die "--count must be 1 to 64"
need_tools
read_derive_sig "$SIGN_WITH"
list=""; i="$INDEX"; last=$((INDEX + COUNT - 1))
while [ "$i" -le "$last" ]; do list="$list${list:+,}$i"; i=$((i + 1)); done
ans="$(derive_masters "$list")" || { say "could not sign, run again (the offline signer did not derive the account addresses)"; exit 2; }
i="$INDEX"
for a in $ans; do say "master $i: $a"; i=$((i + 1)); done
