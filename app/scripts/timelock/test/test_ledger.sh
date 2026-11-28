#!/bin/bash
# Pause ledger: a good sequence appends; every malformed or out-of-order entry is refused and leaves the file byte for
# byte unchanged; an edited or deleted row breaks the hash chain, and check and append then refuse. Offline, no anvil.
set -eu
TL="$(cd "$(dirname "$0")/.." && pwd -P)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-ledger-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
export SUBROSA_PAUSE_LEDGER="$WORK/PAUSE-LEDGER.md"
L="$SUBROSA_PAUSE_LEDGER"
fail() { printf 'FAIL test_ledger: %s\n' "$*"; exit 1; }
ok() { printf 'ok   test_ledger: %s\n' "$*"; }
ap() { /bin/bash "$TL/ledger.sh" append "$@" > "$WORK/o" 2>&1; }
A=0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6
TX1=0x5934b7326e3022d6108dc2d2e4a57de322c4fa9d4bc4b630c4778f6a0595ba86 # not-a-key: test tx hash
TX2=578aa29e2b532b27814e58d041553d2f66411e0a5d9048b6ff4ee2a161c3cbb4
TX3=2004f87df5f77722e72c395f4419d3ba13f79338b3592101f43939be43c6fcc8
base="chain=99901 contract=AgentRegistry lever=adapter target=$A"

# shellcheck disable=SC2086
ap when=2026-11-12T10:00Z $base action=pause tx=$TX1 by=safe why="price feed stale, adapter off" || fail "good pause refused: $(cat "$WORK/o")"
grep -q "| 2026-11-12T10:00Z | 99901 | AgentRegistry | adapter | $A | pause | ${TX1#0x} | - | safe | price feed stale, adapter off | genesis |" "$L" || fail "row format: $(tail -1 "$L")"
grep -qE '0x[0-9a-fA-F]{64}' "$L" && fail "a 0x+64 hex value was written (public guard would flag it)"
ok "pause appended, tx stored without 0x, prev = genesis"

refused() { # refused <reason substring> <args...>: append must fail with that reason and leave the file unchanged
  local want="$1"; shift
  cp "$L" "$WORK/before"
  if ap "$@"; then fail "accepted a bad entry ($want): $*"; fi
  grep -q "REFUSED: .*$want" "$WORK/o" || fail "wrong reason for ($want): $(cat "$WORK/o")"
  cmp -s "$L" "$WORK/before" || fail "file changed on a refused entry ($want)"
}
# shellcheck disable=SC2086
{
refused "already paused" when=2026-11-12T10:05Z $base action=pause tx=$TX2 by=safe why="again"
refused "can never be paused" when=2026-11-12T10:05Z chain=99901 contract=AgentRegistry lever=withdraw target=$A action=pause tx=$TX2 by=safe why="no"
refused "can never be paused" when=2026-11-12T10:05Z chain=99901 contract=AgentRegistry lever=revokeBySig target=$A action=pause tx=$TX2 by=safe why="no"
refused "can never be paused" when=2026-11-12T10:05Z chain=99901 contract=enclave lever=close target=global action=pause tx=- by=operator why="no"
refused "not a pause lever" when=2026-11-12T10:05Z chain=99901 contract=AgentVaultFactory lever=open target=$A action=pause tx=$TX2 by=safe why="no"
refused "is not 99901" when=2026-11-12T10:05Z chain=1 contract=AgentRegistry lever=asset target=$A action=pause tx=$TX2 by=safe why="wrong chain"
refused "not YYYY" when=2026-11-12 $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=safe why="bad time"
refused "not an address" when=2026-11-12T10:05Z chain=99901 contract=AgentRegistry lever=asset target=0x1234 action=pause tx=$TX2 by=safe why="short"
refused "transaction hash" when=2026-11-12T10:05Z $base action=unpause-queued tx=0xabc ready=2026-11-14T10:05Z by=safe why="bad tx"
refused "needs ready" when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 by=safe why="no ready"
refused "not after when" when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 ready=2026-11-12T09:00Z by=safe why="ready in the past"
refused "by=safe" when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=anyone why="wrong signer"
refused "must not contain" when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=safe "why=a | b"
refused "3..200" when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=safe why=x
refused "missing field" when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=safe
refused "unknown field" when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=safe why=ok-ok color=red
refused "before the last row" when=2026-11-12T09:59Z $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=safe why="time travel"
refused "needs a queued unpause" when=2026-11-12T10:05Z $base action=unpause tx=$TX2 by=anyone why="skip the wait"
refused "no queued unpause" when=2026-11-12T10:05Z $base action=unpause-cancelled tx=$TX2 by=safe why="nothing queued"
refused "instant both ways" when=2026-11-12T10:05Z chain=99901 contract=enclave lever=kill-switch target=global action=unpause-queued tx=- ready=2026-11-14T10:05Z by=operator why="x-x"
refused "off chain" when=2026-11-12T10:05Z chain=99901 contract=enclave lever=kill-switch target=global action=pause tx=$TX2 by=operator why="kill"
}
ok "21 malformed or out-of-order entries refused with a reason; file unchanged each time"

# shellcheck disable=SC2086
{
ap when=2026-11-12T10:05Z $base action=unpause-queued tx=$TX2 ready=2026-11-14T10:05Z by=safe why="reopen queued" || fail "queued: $(cat "$WORK/o")"
ap when=2026-11-12T10:06Z chain=99901 contract=enclave lever=kill-switch target=global action=pause tx=- by=operator why="venue outage, reduce-only for all" || fail "kill: $(cat "$WORK/o")"
ap when=2026-11-12T10:07Z chain=99901 contract=SubscriptionRouter lever=plan target=3 action=pause tx=$TX3 by=safe why="plan off sale" || fail "plan: $(cat "$WORK/o")"
}
/bin/bash "$TL/ledger.sh" open > "$WORK/open"
[ "$(grep -c '^paused: ' "$WORK/open")" = "3" ] || fail "open: $(cat "$WORK/open")"
# shellcheck disable=SC2086
{
ap when=2026-11-14T10:05Z $base action=unpause tx=$TX3 by=anyone why="applied after the delay" || fail "unpause: $(cat "$WORK/o")"
ap when=2026-11-14T10:06Z chain=99901 contract=enclave lever=kill-switch target=global action=unpause tx=- by=operator why="venue back" || fail "kill off: $(cat "$WORK/o")"
}
/bin/bash "$TL/ledger.sh" open > "$WORK/open"
grep -q 'SubscriptionRouter/plan/3=pause' "$WORK/open" && [ "$(grep -c '^paused: ' "$WORK/open")" = "1" ] || fail "open after: $(cat "$WORK/open")"
/bin/bash "$TL/ledger.sh" check > "$WORK/c" || fail "check: $(cat "$WORK/c")"
grep -q 'ledger ok: 6 rows, chain intact' "$WORK/c" || fail "$(cat "$WORK/c")"
ok "pause, queued, kill switch on/off, plan pause, apply: 6 rows chained; 'open' lists only the plan"

# tamper: edit one word in row 2, then delete row 3: check fails and append refuses, file untouched by the refusal
cp "$L" "$WORK/good"
sed 's/reopen queued/reopen QUEUED/' "$WORK/good" > "$L"
/bin/bash "$TL/ledger.sh" check > "$WORK/c" 2>&1 && fail "edited row passed check"
grep -q 'LEDGER BROKEN: row 3: prev' "$WORK/c" || fail "edit not located: $(cat "$WORK/c")"
cp "$L" "$WORK/before"
# shellcheck disable=SC2086
ap when=2026-11-15T00:00Z chain=99901 contract=AgentRegistry lever=asset target=$A action=pause tx=$TX2 by=safe why="after tamper" && fail "append on a broken ledger"
grep -q 'fails its own check' "$WORK/o" && cmp -s "$L" "$WORK/before" || fail "append on a broken ledger: $(cat "$WORK/o")"
awk 'NR!=9' "$WORK/good" > "$L"
/bin/bash "$TL/ledger.sh" check > "$WORK/c" 2>&1 && fail "deleted row passed check"
ok "an edited row or a deleted row breaks the chain: check fails, append refuses"
SUBROSA_PAUSE_LEDGER="$TL/../../../contracts/PAUSE-LEDGER.md" /bin/bash "$TL/ledger.sh" check > "$WORK/c" 2>&1 || fail "committed PAUSE-LEDGER.md: $(cat "$WORK/c")"
ok "the committed PAUSE-LEDGER.md passes check"
printf 'PASS test_ledger\n'
