#!/bin/bash
# Stand-in for cast in tests: answers read calls from FAKE_CAST_STATE ("<lower address> <HYPE> <nonce>" lines) and
# logs every call to FAKE_CAST_LOG. Anything that could sign or send exits 99. No network.
set -eu
echo "$*" >> "${FAKE_CAST_LOG:-/dev/null}"
case "$1" in
  chain-id) [ "${FAKE_CAST_DOWN:-0}" = 1 ] && exit 1; echo "${FAKE_CAST_CHAIN:-99801}" ;;
  gas-price) echo 10000000 ;;
  to-unit) echo 0.01 ;;
  balance|nonce)
    a="$(echo "$2" | tr 'A-F' 'a-f')"
    line="$(awk -v a="$a" '$1 == a' "$FAKE_CAST_STATE")"
    [ -n "$line" ] || exit 1
    if [ "$1" = balance ]; then echo "$line" | awk '{ print $2 }'; else echo "$line" | awk '{ print $3 }'; fi ;;
  *) echo "fake cast refuses: $1" >&2; exit 99 ;;
esac
