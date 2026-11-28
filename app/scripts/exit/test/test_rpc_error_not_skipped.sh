#!/bin/bash
# r2-r2_web_exit-01: an RPC error while reading a token is "could not check, run again", never "not a token". The
# vault holds only USDC and every read of USDC fails at the RPC. The run must name USDC as unchecked, exit non-zero,
# and never print "nothing left" (dry run and --execute alike). Since r3-r3_web_exit-01 an unknown read exits 2.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"
V0="$(open_vault "$M0" rpcerr0)"
fund_local "$USDC" "$V0" 25000000
DEST="$(new_actor)"; USER="$(new_actor)"

FLAKY_PID=""
f_cleanup() { if [ -n "$FLAKY_PID" ]; then kill "$FLAKY_PID" 2>/dev/null || true; wait "$FLAKY_PID" 2>/dev/null || true; fi; x_cleanup; }
trap f_cleanup EXIT
FP="$(free_port)"
UPSTREAM="$RPC" FAIL_TO="$(lower "$USDC")" "$BUN" "$X_TEST/rpc-flaky.ts" "$FP" > "$WORK/flaky.log" 2>&1 &
FLAKY_PID=$!; FLAKY="http://127.0.0.1:$FP"
i=0; while ! curl -s "$FLAKY/failed" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || fail "rpc proxy did not start"; sleep 0.25; done

rc=0; RPC="$FLAKY" run_exit "$WORK/dry" "" --to "$DEST" --index 0 || rc=$?
[ "$rc" = 2 ] || fail "dry run exited $rc, not 2, although USDC could not be read: $(cat "$WORK/dry")"
grep -q "nothing left" "$WORK/dry" && fail "dry run claims nothing left although USDC could not be read: $(cat "$WORK/dry")"
grep -qi "could not check.*$(lower "$USDC").*run again" "$WORK/dry" || fail "no 'could not check <USDC>, run again' line: $(cat "$WORK/dry")"
grep -qi "not a token" "$WORK/dry" && fail "an RPC error was reported as 'not a token': $(cat "$WORK/dry")"
ok "dry run: an unreadable USDC is 'could not check, run again', exit $rc, never 'nothing left'"

rc=0; SUBROSA_EXIT_SENDER="$USER" RPC="$FLAKY" run_exit "$WORK/self" "$(last6 "$DEST")" --to "$DEST" --index 0 --execute --self-submit || rc=$?
[ "$rc" = 2 ] || fail "execute exited $rc, not 2, although USDC could not be read: $(cat "$WORK/self")"
grep -q "nothing left" "$WORK/self" && fail "execute claims nothing left: $(cat "$WORK/self")"
grep -qi "could not check.*$(lower "$USDC").*run again" "$WORK/self" || fail "execute: no 'could not check' line: $(cat "$WORK/self")"
ok "execute: an unreadable USDC ends the run with 'could not check', exit $rc"
pass
