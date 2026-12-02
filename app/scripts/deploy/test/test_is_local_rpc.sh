#!/bin/bash
# P-J-04: is_local_rpc parses the host. Only plain http to 127.0.0.1 or localhost (optional port and path) is local;
# a userinfo "@" (the real host comes after it) or any other host is remote, so the local-only relaxations (dirty
# tree, unlocked sender, Sourcify skip, Safe-check skip) never apply to a remote RPC. No chain needed.
set -u
. "$(cd "$(dirname "$0")/.." && pwd -P)/lib.sh"
TNAME=test_is_local_rpc; bad=0
local_ok() { if is_local_rpc "$1"; then printf 'ok   %s: local %s\n' "$TNAME" "$1"; else printf 'FAIL %s: %s should be local\n' "$TNAME" "$1"; bad=1; fi; }
remote_ok() { if is_local_rpc "$1"; then printf 'FAIL %s: %s counted as local\n' "$TNAME" "$1"; bad=1; else printf 'ok   %s: remote %s\n' "$TNAME" "$1"; fi; }
for u in http://127.0.0.1:8545 http://localhost:8545 http://127.0.0.1 http://localhost http://127.0.0.1:8545/ http://localhost:49100/rpc; do local_ok "$u"; done
for u in "http://127.0.0.1:1@rpc.elysium.kinetiq.xyz" "http://localhost@rpc.elysium.kinetiq.xyz" "http://127.0.0.1:8545/@evil.example" \
  "http://127.0.0.1.evil.example" "http://localhost.evil.example:8545" "http://127.0.0.1:85x45" "https://127.0.0.1:8545" \
  "https://rpc.elysium.kinetiq.xyz" "http://127.0.0.1:8545 http://evil.example" ""; do remote_ok "$u"; done
# a value with a newline: grep matched line by line, so a local first line made the whole value "local"
remote_ok "http://127.0.0.1:8545
https://rpc.elysium.kinetiq.xyz"
[ $bad = 0 ] || exit 1
printf 'PASS %s\n' "$TNAME"
