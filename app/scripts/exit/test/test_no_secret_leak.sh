#!/bin/bash
# R2: the account signature and the master keys never appear in stdout, stderr, `ps` during the run, the summary or
# state files, or any new file under $TMPDIR; the scripts never touch shell history.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
venue_world
SDK="$X_DIR/../../../sdk/src"
keys="$(printf '%s' "$TEST_SIG" | "$BUN" -e "import { rootFromSignature, deriveMaster } from '$SDK/derive'; const s = (await new Response(Bun.stdin.stream()).text()).trim(); const r = rootFromSignature(s as any); console.log([0,1,2].map(i => deriveMaster(r, i).privateKey.slice(2)).join(' '))")"
touch "$WORK/marker"
( while :; do ps -axww -o args= >> "$WORK/ps.snap" 2>/dev/null; sleep 0.05; done ) &
PS_PID=$!
# shellcheck disable=SC2086
SUBROSA_EXIT_SENDER="$USER" run_exit "$WORK/r1" "$(last6 "$DEST")" --to "$DEST" --count 3 $VFLAGS --execute --self-submit --top-up-gas || fail "run: $(cat "$WORK/r1")"
printf '%s\n' "$TEST_SIG" | /bin/bash "$DERIVE_SH" --count 3 > "$WORK/d1" 2>&1 || fail "derive.sh"
kill "$PS_PID" 2>/dev/null || true; wait "$PS_PID" 2>/dev/null || true
[ "$(grep -c . "$WORK/ps.snap")" -gt 100 ] || fail "ps sampler saw too little"
grep -q 'sent: hyperliquid accepted' "$WORK/r1" || fail "flow did not run: $(cat "$WORK/r1")"
files="$WORK/r1 $WORK/d1 $WORK/ps.snap $(find "$SUBROSA_EXIT_OUT" -type f) $(find "${TMPDIR:-/tmp}" -type f -newer "$WORK/marker" 2>/dev/null | grep -v "^$WORK/" || true)"
sigl="$(lower "${TEST_SIG#0x}")"
for f in $files; do
  [ -f "$f" ] || continue
  if tr 'A-F' 'a-f' < "$f" | grep -q "$sigl"; then fail "signature found in $f"; fi
  for k in $keys; do if tr 'A-F' 'a-f' < "$f" | grep -q "$k"; then fail "a master key found in $f"; fi; done
done
ok "signature and 3 master keys absent from stdout/stderr, $(grep -c . "$WORK/ps.snap") ps lines, summary/state files and new temp files"
! grep -n 'history\|HISTFILE\|set -x\|private-key' "$X_DIR"/*.sh || fail "scripts mention history, set -x or --private-key"
grep -q '^set +x' "$X_DIR/lib.sh" && grep -q 'read -rs DERIVE_SIG' "$X_DIR/lib.sh" || fail "set +x / hidden prompt missing"
ok "no history, no set -x, no --private-key in the scripts; the prompt is read -s"
pass
