#!/bin/bash
# P-J-04, exit copy: --relayer takes https, or plain http only to 127.0.0.1/localhost (a local stand-in). A userinfo
# "@" (http://127.0.0.1:1@remote, the real host is after it) or a look-alike host is refused before anything is signed.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
DEST="$(new_actor)"
for u in "http://127.0.0.1:1@relayer.example" "http://localhost@relayer.example" "http://127.0.0.1.relayer.example:8080"; do
  rc=0; run_exit "$WORK/r" "" --to "$DEST" --execute --relayer "$u" || rc=$?
  [ "$rc" != 0 ] && grep -q 'relayer must be an https URL' "$WORK/r" || fail "$u accepted (exit $rc): $(tail -3 "$WORK/r")"
  ok "refused --relayer $u"
done
rc=0; run_exit "$WORK/l" "" --to "$DEST" --relayer "http://127.0.0.1:9/" || rc=$?
! grep -q 'relayer must be an https URL' "$WORK/l" || fail "a local stand-in relayer was refused"
ok "a local stand-in relayer (http://127.0.0.1:9/) passes the URL check"
pass
