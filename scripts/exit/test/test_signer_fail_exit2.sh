#!/bin/bash
# ER-3 regression (from the audit PoC test_poc_signer_fail_nothing_left.sh): when the offline signer fails while the
# masters are derived, exit.sh and derive.sh say "could not sign, run again" and exit 2, never "nothing left".
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"; V0="$(open_vault "$M0" w0)"; fund_local "$USDG" "$V0" 25000000
DEST="$(new_actor)"
run_exit "$WORK/ctl" "" --to "$DEST" || true
grep -q "would: withdraw all 25000000" "$WORK/ctl" || fail "control: $(cat "$WORK/ctl")"
ok "control (working signer): the 25 USDG in the vault is planned"
FAKE="$WORK/fakebun"; printf '#!/bin/sh\nexit 1\n' > "$FAKE"; chmod +x "$FAKE"   # a bun that cannot run signer.ts
rc=0; SUBROSA_BUN="$FAKE" run_exit "$WORK/bad" "" --to "$DEST" || rc=$?
[ "$rc" = 2 ] && ! grep -q 'nothing left' "$WORK/bad" && grep -q '^could not sign, run again' "$WORK/bad" \
  && [ "$(bal "$USDG" "$V0")" = 25000000 ] || fail "exit.sh with a broken signer (exit $rc): $(cat "$WORK/bad")"
ok "exit.sh, signer fails: could not sign, run again, exit 2 (vault untouched)"
# a signer that answers fewer addresses than indexes asked is a failure too
SHORT="$WORK/shortbun"; printf '#!/bin/sh\ncat >/dev/null; echo "{\\"addresses\\":[\\"%s\\"]}"\n' "$M0" > "$SHORT"; chmod +x "$SHORT"
rc=0; SUBROSA_BUN="$SHORT" run_exit "$WORK/short" "" --to "$DEST" --count 2 || rc=$?
[ "$rc" = 2 ] && grep -q '^could not sign, run again' "$WORK/short" || fail "exit.sh, short answer (exit $rc): $(cat "$WORK/short")"
ok "exit.sh, signer answers 1 address for 2 indexes: could not sign, exit 2"
rc=0; printf '%s\n' "$TEST_SIG" | SUBROSA_BUN="$FAKE" /bin/bash "$DERIVE_SH" --index 0 > "$WORK/der" 2>&1 || rc=$?
[ "$rc" = 2 ] && grep -q '^could not sign, run again' "$WORK/der" || fail "derive.sh (exit $rc): $(cat "$WORK/der")"
rc=0; printf '%s\n' "$TEST_SIG" | SUBROSA_BUN="$SHORT" /bin/bash "$DERIVE_SH" --index 0 --count 3 > "$WORK/der2" 2>&1 || rc=$?
[ "$rc" = 2 ] && grep -q '^could not sign, run again' "$WORK/der2" || fail "derive.sh short (exit $rc): $(cat "$WORK/der2")"
ok "derive.sh, signer fails or answers short: could not sign, exit 2"
pass
