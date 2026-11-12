#!/bin/bash
# r3-r3_web_exit-02: Transfer-log-only candidates (anyone can create them) are read last, once each, with a short
# timeout, and at most 20 per holder. 25 junk emitters target the vault that is processed first; the second vault's
# USDG is planned before any junk is read, and with every junk read failing at the RPC the run reads each at most once,
# does not count them as unknown (they are never withdrawn by default), and still exits 0.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"
VA="$(open_vault "$M0" ul0)"; VB="$(open_vault "$M0" ul1)"
FIRST="$(printf '%s\n%s\n' "$(lower "$VA")" "$(lower "$VB")" | sort | sed -n 1p)"
if [ "$FIRST" = "$(lower "$VA")" ]; then JV="$VA"; RV2="$VB"; else JV="$VB"; RV2="$VA"; fi
fund_local "$USDG" "$RV2" 25000000
DEST="$(new_actor)"; STRANGER="$(new_actor)"

T="$("$CAST" keccak 'Transfer(address,address,uint256)' | cut -c3-)"
VP="$(printf '%064s' "$(lower "$JV" | cut -c3-)" | tr ' ' 0)"
EMIT="0x7f${VP}60007f${T}60006000a300"
JUNK=""
k=0; while [ $k -lt 25 ]; do
  j="0x00000000000000000000000000000000000$(printf '%05x' $((0x10000 + k)))"
  "$CAST" rpc anvil_setCode "$j" "$EMIT" --rpc-url "$RPC" >/dev/null
  send_as "$STRANGER" "$j" 'poke()' || fail "junk emit"
  "$CAST" rpc anvil_setCode "$j" 0x600160005260206000f3 --rpc-url "$RPC" >/dev/null
  JUNK="$JUNK${JUNK:+,}$(lower "$j")"; k=$((k + 1))
done

rc=0; run_exit "$WORK/dry" "" --to "$DEST" --index 0 || rc=$?
[ "$rc" = 0 ] || fail "dry run exit $rc: $(cat "$WORK/dry")"
pl="$(grep -n "would: withdraw all 25000000 of token $(lower "$USDG") from $RV2" "$WORK/dry" | cut -d: -f1 | sed -n 1p)"
ju="$(grep -n "unlisted: token" "$WORK/dry" | cut -d: -f1 | sed -n 1p)"
[ -n "$pl" ] && [ -n "$ju" ] && [ "$pl" -lt "$ju" ] || fail "the second vault's USDG was not planned before the first junk read (line $pl vs $ju): $(cat "$WORK/dry")"
n="$(grep -c "unlisted: token .* holds 1 in" "$WORK/dry")"
[ "$n" = 20 ] || fail "expected 20 unlisted candidates read for the junk vault, got $n"
grep -q "more than 20 unlisted candidates" "$WORK/dry" || fail "no cap note: $(cat "$WORK/dry")"
ok "the second vault is planned first; junk is read after everything, capped at 20 per holder"

FLAKY_PID=""
f_cleanup() { if [ -n "$FLAKY_PID" ]; then kill "$FLAKY_PID" 2>/dev/null || true; wait "$FLAKY_PID" 2>/dev/null || true; fi; x_cleanup; }
trap f_cleanup EXIT
FP="$(free_port)"
UPSTREAM="$RPC" FAIL_TO="$JUNK" "$BUN" "$X_TEST/rpc-flaky.ts" "$FP" > "$WORK/flaky.log" 2>&1 &
FLAKY_PID=$!; FLAKY="http://127.0.0.1:$FP"
i=0; while ! curl -s "$FLAKY/failed" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || fail "rpc proxy did not start"; sleep 0.25; done
rc=0; RPC="$FLAKY" run_exit "$WORK/flaky" "" --to "$DEST" --index 0 || rc=$?
failed="$(curl -s "$FLAKY/failed" | "$JQ" -r .failed)"
[ "$failed" -le 20 ] || fail "junk reads were retried: $failed failed reads for 20 candidates"
[ "$rc" = 0 ] || fail "unreadable junk changed the exit code to $rc: $(cat "$WORK/flaky")"
grep -q "would: withdraw all 25000000 of token $(lower "$USDG") from $RV2" "$WORK/flaky" || fail "the real USDG was not planned: $(cat "$WORK/flaky")"
ok "unreadable junk: $failed failed reads for 20 candidates (one try each), exit 0, the real USDG still planned"
pass
