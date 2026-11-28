#!/bin/bash
# gas_runway.sh [99801|99901] [rpc-url]: "how much HYPE (gas on Elysium) do the bots have, and how long does it last?" (board line 30).
# Read-only: cast chain-id, gas-price, balance and nonce. It never signs or sends; a low wallet gets the top-up command
# shape for the owner. macOS bash 3.2.
# Public RPCs keep no old state, so burn per day comes from this script's own earlier readings: every run appends one
# line per wallet to the readings file and measures against the newest reading at least USAGE_MIN_HOURS (default 1)
# old. With no such reading it uses the planned figure, if one is given, and says so.
# Wallets (addresses never live in this repo), first found wins:
#   USAGE_WALLETS_FILE       lines "<role> 0x<address> [planned HYPE per day]", '#' comments
#   SUBROSA_WALLETS_ENV      lines "<role>=0x<address>" (same file doctor.sh reads)
#   SUBROSA_WALLETS_RUNBOOK  default <backend>/../docs/runbooks/testnet-wallets.md, table rows | role | 0x.. |
# Other env: USAGE_PLAN "role=HYPEperday,..." (planned burn), USAGE_READINGS (default
# ~/.subrosa/usage/gas-readings-<chain>.tsv), USAGE_MIN_HOURS, USAGE_LOW_DAYS (default 10), USAGE_HYPE_USD,
# USAGE_NO_SAVE=1 (do not append), USAGE_CAST (tests only; default ~/.foundry/bin/cast).
set -eu
CAST="${USAGE_CAST:-$HOME/.foundry/bin/cast}"
HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(cd "$HERE/../../.." && pwd -P)"
CHAIN="${1:-99801}"
case "$CHAIN" in
  99801) RPC="${2:-https://testnet-rpc.elysium.kinetiq.xyz}" ;;
  99901) RPC="${2:-https://rpc.elysium.kinetiq.xyz}" ;;
  *) echo "STOP: usage: gas_runway.sh [99801|99901] [rpc-url]"; exit 2 ;;
esac
READINGS="${USAGE_READINGS:-$HOME/.subrosa/usage/gas-readings-$CHAIN.tsv}"
MINH="${USAGE_MIN_HOURS:-1}"; LOWD="${USAGE_LOW_DAYS:-10}"; PRICE="${USAGE_HYPE_USD:-}"; PLAN="${USAGE_PLAN:-}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-gas.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
LIST="$WORK/wallets"

if [ -n "${USAGE_WALLETS_FILE:-}" ]; then
  [ -f "$USAGE_WALLETS_FILE" ] || { echo "STOP: USAGE_WALLETS_FILE not found"; exit 2; }
  awk '$1 !~ /^#/ && $2 ~ /^0x[0-9a-fA-F]+$/ && length($2) == 42 { print $1, $2, ($3 == "" ? "-" : $3) }' "$USAGE_WALLETS_FILE" > "$LIST"
  SRC="USAGE_WALLETS_FILE"
elif [ -n "${SUBROSA_WALLETS_ENV:-}" ]; then
  [ -f "$SUBROSA_WALLETS_ENV" ] || { echo "STOP: SUBROSA_WALLETS_ENV not found"; exit 2; }
  grep -E '^[a-z0-9-]+=0x[0-9a-fA-F]{40}[[:space:]]*$' "$SUBROSA_WALLETS_ENV" | tr '=' ' ' | awk '{ print $1, $2, "-" }' > "$LIST" || true
  SRC="SUBROSA_WALLETS_ENV"
else
  RUNBOOK="${SUBROSA_WALLETS_RUNBOOK:-$ROOT/../docs/runbooks/testnet-wallets.md}"
  [ -f "$RUNBOOK" ] || { echo "STOP: no wallet list (set USAGE_WALLETS_FILE, SUBROSA_WALLETS_ENV or SUBROSA_WALLETS_RUNBOOK)"; exit 2; }
  awk -F'|' '{ r=$2; a=$3; gsub(/[[:space:]]/, "", r); gsub(/[[:space:]]/, "", a);
    if (a ~ /^0x[0-9a-fA-F]+$/ && length(a) == 42) print r, a, "-" }' "$RUNBOOK" > "$LIST"
  SRC="private runbook"
fi
[ -s "$LIST" ] || { echo "STOP: no '<role> 0x<address>' rows in $SRC"; exit 2; }

# planned figure: wallets file column wins, then USAGE_PLAN
plan_for() {
  local role="$1" col="$2" p
  if [ "$col" != "-" ]; then echo "$col"; return; fi
  p="$(printf '%s\n' "$PLAN" | tr ',' '\n' | awk -F= -v r="$role" '$1 == r { print $2 }' | head -1)"
  echo "${p:--}"
}

cid="$("$CAST" chain-id --rpc-url "$RPC" 2>/dev/null || echo '')"
[ -n "$cid" ] || { echo "STOP: rpc unreachable ($RPC): no reading taken"; exit 1; }
[ "$cid" = "$CHAIN" ] || { echo "STOP: rpc chain id $cid, want $CHAIN"; exit 1; }
gwei="$("$CAST" to-unit "$("$CAST" gas-price --rpc-url "$RPC")" gwei 2>/dev/null || echo '?')"
mkdir -p "$(dirname "$READINGS")"
[ -f "$READINGS" ] || : > "$READINGS"
NOW="${USAGE_NOW:-$(date -u +%s)}"
CUT="$(awk -v n="$NOW" -v h="$MINH" 'BEGIN { printf "%d", n - h * 3600 }')"

echo "== Gas runway, chain $cid, $(date -u -r "$NOW" '+%Y-%m-%d %H:%M UTC' 2>/dev/null || date -u -d "@$NOW" '+%Y-%m-%d %H:%M UTC'), gas $gwei gwei, $(wc -l < "$LIST" | tr -d ' ') wallets from $SRC"
printf '%-14s %-13s %12s %7s %13s %11s %s\n' wallet address HYPE nonce "burn HYPE/day" runway basis
total=0; NEW="$WORK/new"; : > "$NEW"; lows=""; worst=""; worstd=""; measured=0; planned=0; failed=0
while read -r role addr col; do
  a="$(echo "$addr" | tr 'A-F' 'a-f')"
  eth="$("$CAST" balance "$addr" --ether --rpc-url "$RPC" 2>/dev/null || echo '')"
  nonce="$("$CAST" nonce "$addr" --rpc-url "$RPC" 2>/dev/null || echo '')"
  short="$(printf '%s' "$addr" | cut -c1-6)...$(printf '%s' "$addr" | cut -c39-42)"
  if [ -z "$eth" ] || [ -z "$nonce" ]; then
    printf '%-14s %-13s %12s %7s %13s %11s %s\n' "$role" "$short" "?" "?" "-" "-" "read failed"; failed=$((failed + 1)); continue
  fi
  plan="$(plan_for "$role" "$col")"
  prev="$(awk -F'\t' -v a="$a" -v c="$CUT" '$2 == a && $1 <= c { e = $1; b = $3; n = $4 } END { if (e) print e, b, n }' "$READINGS")"
  out="$(awk -v eth="$eth" -v plan="$plan" -v prev="$prev" -v now="$NOW" -v nonce="$nonce" 'BEGIN {
    burn = "-"; run = "-"; basis = "no reading an hour old yet"; kind = "none"
    if (prev != "") {
      split(prev, p, " "); days = (now - p[1]) / 86400; tx = nonce - p[3]
      if (eth + 0 > p[2] + 0) basis = sprintf("topped up in the last %.1f h; next run measures", days * 24)
      else if (p[2] - eth <= 0) { burn = "0"; run = "no spend"; basis = sprintf("measured over %.1f h, %d tx", days * 24, tx); kind = "measured" }
      else { b = (p[2] - eth) / days; burn = sprintf("%.6f", b); run = sprintf("%.1f", eth / b); basis = sprintf("measured over %.1f h, %d tx", days * 24, tx); kind = "measured" }
    }
    if (kind != "measured" && plan != "-" && plan + 0 > 0) { burn = sprintf("%.6f", plan); run = sprintf("%.1f", eth / plan); basis = "planned (" basis ")"; kind = "planned" }
    printf "%s|%s|%s|%s", burn, run, basis, kind }')"
  burn="$(echo "$out" | cut -d'|' -f1)"; run="$(echo "$out" | cut -d'|' -f2)"
  basis="$(echo "$out" | cut -d'|' -f3)"; kind="$(echo "$out" | cut -d'|' -f4)"
  [ "$kind" = measured ] && measured=$((measured + 1))
  [ "$kind" = planned ] && planned=$((planned + 1))
  shown="$run"; case "$run" in [0-9]*) shown="$run days" ;; esac
  printf '%-14s %-13s %12.6f %7s %13s %11s %s\n' "$role" "$short" "$eth" "$nonce" "$burn" "$shown" "$basis"
  case "$run" in
    [0-9]*)
      if awk -v r="$run" -v l="$LOWD" 'BEGIN { exit !(r + 0 < l + 0) }'; then
        lows="$lows $role"
        echo "   LOW (under $LOWD days): the owner tops it up, e.g. ~/.foundry/bin/cast send $addr --value <HYPE>ether --keystore <ops keystore> --password-file <ops password file> --rpc-url $RPC"
      fi
      if [ -z "$worstd" ] || awk -v r="$run" -v w="$worstd" 'BEGIN { exit !(r + 0 < w + 0) }'; then worst="$role"; worstd="$run"; worstk="$kind"; fi ;;
  esac
  total="$(awk -v t="$total" -v e="$eth" 'BEGIN { printf "%.18f", t + e }')"
  printf '%s\t%s\t%s\t%s\n' "$NOW" "$a" "$eth" "$nonce" >> "$NEW"
done < "$LIST"

unread=""; [ "$failed" = 0 ] || unread=", $failed unread"
usd=""; [ -n "$PRICE" ] && usd="$(awk -v t="$total" -v p="$PRICE" 'BEGIN { printf " (about $%.2f)", t * p }')"
if [ -n "$worst" ]; then run_txt="lowest runway $worst $worstd days ($worstk)"; else run_txt="no burn rate yet (needs a reading at least $MINH h old, or a planned figure)"; fi
echo
echo "Gas: $(printf '%.6f' "$total") HYPE$usd over $(wc -l < "$LIST" | tr -d ' ') wallets; $run_txt; low:${lows:- none}; $measured measured, $planned planned$unread."
if [ "${USAGE_NO_SAVE:-0}" != 1 ]; then cat "$NEW" >> "$READINGS"; echo "Reading saved to $READINGS."; fi
[ "$failed" = 0 ] || exit 1
