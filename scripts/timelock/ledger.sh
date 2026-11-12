#!/bin/bash
# The pause ledger (PAUSE-LEDGER.md at the repo root): append-only, one row per pause, queued unpause, unpause or cancel.
#   /bin/bash scripts/timelock/ledger.sh append chain=4663 contract=AgentRegistry lever=adapter target=0x... \
#        action=pause tx=<hash> by=safe why="..." [ready=YYYY-MM-DDTHH:MMZ] [when=YYYY-MM-DDTHH:MMZ]
#   /bin/bash scripts/timelock/ledger.sh check      verify every row and the hash chain (exit 1 on any fault)
#   /bin/bash scripts/timelock/ledger.sh open       list what is paused right now, by the ledger
# Every row carries "prev" = the first 12 hex of sha256(previous row) ("genesis" for the first), so an edited or
# deleted row breaks the chain and `check` (and every later append) refuses. A malformed entry is refused with the
# reason and the file is left byte for byte as it was. Tx hashes are stored without 0x (the public guard flags 0x+64 hex).
# Fields: contract/lever: AgentRegistry adapter|venue|asset, SubscriptionRouter plan, enclave kill-switch.
#   action: pause | unpause-queued (needs ready) | unpause | unpause-cancelled   by: safe | operator | anyone
# withdraw, withdrawBySig, revoke, revokeBySig and position closes are never paused; the script refuses them.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
LEDGER="${SUBROSA_PAUSE_LEDGER:-$ROOT/PAUSE-LEDGER.md}"
SHASUM=/usr/bin/shasum
HEADER='| When (UTC) | Chain | Contract | Lever | Target | Action | Tx (no 0x) | Ready (UTC) | By | Why | Prev |'

refuse() { printf 'REFUSED: %s\n' "$*" >&2; exit 1; }
rows() { grep -E '^\| [0-9]{4}-' "$LEDGER" || true; }
h12() { printf '%s' "$1" | "$SHASUM" -a 256 | cut -c1-12; }
field() { printf '%s\n' "$1" | awk -F' \\| ' -v n="$2" '{ s=$n; sub(/^\| /, "", s); sub(/ \|$/, "", s); print s }'; }

# validate <when> <chain> <contract> <lever> <target> <action> <tx> <ready> <by> <why>: "" if ok, else the reason
validate() {
  local when="$1" chain="$2" con="$3" lev="$4" tgt="$5" act="$6" tx="$7" rdy="$8" by="$9" why="${10}"
  local ts='^[0-9]{4}-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]Z$'
  printf '%s' "$when" | grep -qE "$ts" || { echo "when '$when' is not YYYY-MM-DDTHH:MMZ"; return; }
  case "$chain" in 4663|46630|31337) ;; *) echo "chain '$chain' is not 4663, 46630 or 31337"; return ;; esac
  case "$(printf '%s' "$lev" | tr 'A-Z' 'a-z')" in
    withdraw*|revoke*|close*|exit*|reduce-only)
      echo "'$lev' can never be paused: withdraw, revoke and closes stay open always (INVARIANTS.md 1)"; return ;;
  esac
  case "$con/$lev" in
    AgentRegistry/adapter|AgentRegistry/venue|AgentRegistry/asset)
      printf '%s' "$tgt" | grep -qE '^0x[0-9a-fA-F]{40}$' || { echo "target '$tgt' is not an address"; return; } ;;
    SubscriptionRouter/plan)
      printf '%s' "$tgt" | grep -qE '^[0-9]{1,3}$' && [ "$tgt" -le 255 ] || { echo "plan id '$tgt' is not 0..255"; return; } ;;
    enclave/kill-switch)
      [ "$tgt" = "global" ] || printf '%s' "$tgt" | grep -qE '^0x[0-9a-fA-F]{40}$' || { echo "kill-switch target is 'global' or a master address"; return; } ;;
    *) echo "contract/lever '$con/$lev' is not a pause lever (AgentRegistry adapter|venue|asset, SubscriptionRouter plan, enclave kill-switch)"; return ;;
  esac
  case "$act" in pause|unpause-queued|unpause|unpause-cancelled) ;; *) echo "action '$act' is not pause|unpause-queued|unpause|unpause-cancelled"; return ;; esac
  if [ "$lev" = "kill-switch" ]; then
    case "$act" in pause|unpause) ;; *) echo "the kill switch is instant both ways: pause or unpause only"; return ;; esac
    [ "$tx" = "-" ] || { echo "the kill switch is off chain: tx must be -"; return; }
    [ "$by" = "operator" ] || { echo "the kill switch is flipped by: operator"; return; }
  else
    printf '%s' "$tx" | grep -qE '^[0-9a-f]{64}$' || { echo "tx must be a 32-byte transaction hash"; return; }
    case "$act" in
      unpause) [ "$by" = "anyone" ] || [ "$by" = "safe" ] || { echo "an apply is sent by: anyone (or safe)"; return; } ;;
      *) [ "$by" = "safe" ] || { echo "$act is a Safe transaction: by=safe"; return; } ;;
    esac
  fi
  if [ "$act" = "unpause-queued" ]; then
    printf '%s' "$rdy" | grep -qE "$ts" || { echo "unpause-queued needs ready=YYYY-MM-DDTHH:MMZ (the eta from status.sh)"; return; }
    [ "$rdy" \> "$when" ] || { echo "ready $rdy is not after when $when"; return; }
  else
    [ "$rdy" = "-" ] || { echo "ready is only for unpause-queued"; return; }
  fi
  [ "${#why}" -ge 3 ] && [ "${#why}" -le 200 ] || { echo "why must be 3..200 characters"; return; }
  case "$why" in *"|"*) echo "why must not contain |"; return ;; esac
  case "$why$tgt$by" in *"
"*) echo "no line breaks in a field"; return ;; esac
  printf '%s' "$why" | grep -qE '[0-9a-fA-F]{64}' && { echo "why must not carry a 64-hex value"; return; }
  return 0
}

# check_file: every row valid, chain intact, times in order, each action legal from the lever's last state
check_file() {
  local prev="genesis" last="" r n=0 why key st
  STATE=""
  [ -f "$LEDGER" ] || { CHECK_ERR="no ledger at $LEDGER"; return 1; }
  grep -qF "$HEADER" "$LEDGER" || { CHECK_ERR="ledger header missing or changed"; return 1; }
  while IFS= read -r r; do
    [ -n "$r" ] || continue
    n=$((n + 1))
    set -- "$(field "$r" 1)" "$(field "$r" 2)" "$(field "$r" 3)" "$(field "$r" 4)" "$(field "$r" 5)" "$(field "$r" 6)" \
      "$(field "$r" 7)" "$(field "$r" 8)" "$(field "$r" 9)" "$(field "$r" 10)" "$(field "$r" 11)"
    [ "${11}" = "$prev" ] || { CHECK_ERR="row $n: prev ${11} != $prev (a row above was edited, moved or deleted)"; return 1; }
    why="$(validate "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9" "${10}")"
    [ -z "$why" ] || { CHECK_ERR="row $n: $why"; return 1; }
    [ -z "$last" ] || [ ! "$1" \< "$last" ] || { CHECK_ERR="row $n: time $1 is before the row above ($last)"; return 1; }
    key="$2/$3/$4/$(lower "$5")"
    st="$(state_of "$key")"
    why="$(transition "$st" "$6" "$4")"
    [ -z "$why" ] || { CHECK_ERR="row $n: $why"; return 1; }
    STATE="$(printf '%s\n' "$STATE" | grep -vF "$key=" || true)
$key=$6"
    last="$1"; prev="$(h12 "$r")"
  done <<EOF
$(rows)
EOF
  PREV="$prev"; LAST="$last"
  return 0
}
state_of() { printf '%s\n' "$STATE" | grep -F "$1=" | tail -1 | sed 's/.*=//'; }
# transition <state> <action> <lever>: "" if legal
transition() {
  case "$2" in
    pause) case "$1" in ""|unpause) ;; *) echo "already paused (last: $1)";; esac ;;
    unpause-queued) case "$1" in pause|unpause-cancelled) ;; *) echo "nothing paused to reopen (last: ${1:-none})";; esac ;;
    unpause-cancelled) [ "$1" = "unpause-queued" ] || echo "no queued unpause to cancel (last: ${1:-none})" ;;
    unpause)
      if [ "$3" = "kill-switch" ]; then [ "$1" = "pause" ] || echo "kill switch is not on (last: ${1:-none})"
      else [ "$1" = "unpause-queued" ] || echo "an on-chain unpause needs a queued unpause first (last: ${1:-none})"; fi ;;
  esac
}

init_file() {
  [ -f "$LEDGER" ] && return 0
  mkdir -p "$(dirname "$LEDGER")"
  { echo "# Pause ledger"; echo
    echo "Append-only. Rows are added by \`scripts/timelock/ledger.sh append\` and never edited; see RUNBOOK-TIMELOCK.md."
    echo; echo "$HEADER"; echo '|---|---|---|---|---|---|---|---|---|---|---|'; } > "$LEDGER"
}

CMD="${1:-}"; [ $# -eq 0 ] || shift
case "$CMD" in
  check)
    CHECK_ERR=""; if check_file; then say "ledger ok: $(rows | grep -c . || true) rows, chain intact ($LEDGER)"; else say "LEDGER BROKEN: $CHECK_ERR"; exit 1; fi ;;
  open)
    check_file >/dev/null || die "ledger fails check: run ledger.sh check"
    o="$(printf '%s\n' "$STATE" | grep -vE '=unpause$|^$' || true)"
    if [ -z "$o" ]; then say "nothing paused"; else printf '%s\n' "$o" | sed 's/^/paused: /'; fi ;;
  append)
    W="$(date -u +%Y-%m-%dT%H:%MZ)"; C=""; K=""; LV=""; TG=""; AC=""; TX=""; RD="-"; BY=""; WHY=""
    for kv in "$@"; do
      case "$kv" in
        when=*) W="${kv#when=}" ;; chain=*) C="${kv#chain=}" ;; contract=*) K="${kv#contract=}" ;;
        lever=*) LV="${kv#lever=}" ;; target=*) TG="${kv#target=}" ;; action=*) AC="${kv#action=}" ;;
        tx=*) TX="${kv#tx=}" ;; ready=*) RD="${kv#ready=}" ;; by=*) BY="${kv#by=}" ;; why=*) WHY="${kv#why=}" ;;
        *) refuse "unknown field '$kv'" ;;
      esac
    done
    for f in C K LV TG AC TX BY WHY; do eval "[ -n \"\$$f\" ]" || refuse "missing field (need chain contract lever target action tx by why)"; done
    case "$TX" in 0x*) TX="${TX#0x}" ;; esac
    TX="$(lower "$TX")"; [ -n "$RD" ] || RD="-"
    r="$(validate "$W" "$C" "$K" "$LV" "$TG" "$AC" "$TX" "$RD" "$BY" "$WHY")"
    [ -z "$r" ] || refuse "$r"
    init_file
    CHECK_ERR=""; check_file || refuse "the ledger fails its own check, fix that first: $CHECK_ERR"
    [ -z "$LAST" ] || [ ! "$W" \< "$LAST" ] || refuse "when $W is before the last row ($LAST)"
    key="$C/$K/$LV/$(lower "$TG")"
    r="$(transition "$(state_of "$key")" "$AC" "$LV")"
    [ -z "$r" ] || refuse "$r"
    printf '| %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s |\n' "$W" "$C" "$K" "$LV" "$TG" "$AC" "$TX" "$RD" "$BY" "$WHY" "$PREV" >> "$LEDGER"
    say "ledger: appended $AC $K $LV $TG ($LEDGER)" ;;
  *) die "usage: ledger.sh append k=v... | check | open" ;;
esac
