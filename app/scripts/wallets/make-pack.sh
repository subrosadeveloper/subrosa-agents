#!/bin/bash
# make-pack.sh: makes a set of Subrosa Elysium MAINNET (99901) wallets on the owner's machine (board line 50). bash 3.2.
#
# The live Elysium mainnet wallets already exist (made 2026-11-27 in ~/.subrosa/elysium-mainnet-keystores). This script
# is kept for a future rotation: it refuses to run while that set exists unless --rotation is given, and it never
# overwrites an existing keystore anywhere (an existing one is kept, or the run stops).
#
#   /bin/bash app/scripts/wallets/make-pack.sh --gas-gwei <price> [--margin 3] [--floor 0.002]
#        [--save-password relayer[,ops,...]] [--out DIR] [--fork-run FILE] [--rotation] [--relayer-days 1]
#
# For each role below it makes one encrypted Foundry keystore, ~/.subrosa/mainnet-keystores/subrosa-mainnet-<role>
# (dir 700, file 600). The password is typed at a hidden prompt (twice) and handed to cast through its CAST_PASSWORD
# environment variable for that one call, so it is never echoed, never on a command line, and never written to disk,
# except for the roles named in --save-password (services that start unattended, like the relayer): those get
# subrosa-mainnet-<role>.password, mode 600, beside the keystore. Safe signers cannot be saved that way.
# A keystore that already exists is never touched; re-running only makes the missing ones.
#
# stdout carries only "<role> <address>" lines and the paths written. Nothing signs, sends or reads a chain.
# Writes (no secrets in any of them):
#   <out>/wallets.md      role, address, what it pays for, HYPE to fund on Elysium (gas table below)
#   <out>/wallets.pdf     the same, if Google Chrome or cupsfilter is on this machine
#   <out>/safe-owners.txt the three Safe signer addresses for the 2-of-3 Safe
#   <out>/addresses.env   <role>=<address>, also copied to the keystore dir for doctor.sh mainnet
# <out> defaults to ~/Subrosa-Wallet-Pack-<date>.
#
# Gas table: app/scripts/wallets/gas-plan.txt lists each cost as a count times a step of the fork run report
# (../docs/fork-run/fork-run-<date>.md, newest, or --fork-run FILE). HYPE = gas x --gas-gwei x --margin, rounded up to
# 0.0001, and at least --floor for any wallet that sends. The margin is headroom for gas price moves (Elysium charges
# no L1 data fee today, but a local fork could not show one). Read today's price with:
#   ~/.foundry/bin/cast gas-price --rpc-url https://rpc.elysium.kinetiq.xyz
#
# The statement reporter key is made inside the enclave (reporter/v1); the pack lists only its funding line.
set -eu
umask 077
CAST="$HOME/.foundry/bin/cast"
HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(cd "$HERE/../../.." && pwd -P)"
PLAN="$HERE/gas-plan.txt"
KSDIR="$HOME/.subrosa/mainnet-keystores"
PREFIX="subrosa-mainnet"
CHAIN=99901
LIVE_DIR="$HOME/.subrosa/elysium-mainnet-keystores" # the live set (made 2026-11-27); never written by this script
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
CUPS="/usr/sbin/cupsfilter"
TODAY="$(date +%Y-%m-%d)"

stop() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
usage() { stop "usage: make-pack.sh --gas-gwei <price> [--margin 3] [--floor 0.002] [--save-password role[,role]] [--out DIR] [--fork-run FILE] [--rotation] [--relayer-days 1]"; }

GWEI=""; MARGIN=3; FLOOR=0.002; SAVE=""; OUT="$HOME/Subrosa-Wallet-Pack-$TODAY"; FORK=""; ROTATION=0; RDAYS=1
RENV="$ROOT/app/env/relayer.env.example"
while [ $# -gt 0 ]; do
  case "$1" in
    --gas-gwei) [ $# -ge 2 ] || usage; GWEI="$2"; shift 2 ;;
    --margin) [ $# -ge 2 ] || usage; MARGIN="$2"; shift 2 ;;
    --floor) [ $# -ge 2 ] || usage; FLOOR="$2"; shift 2 ;;
    --save-password) [ $# -ge 2 ] || usage; SAVE="$(printf '%s' "$2" | tr ',' ' ')"; shift 2 ;;
    --out) [ $# -ge 2 ] || usage; OUT="$2"; shift 2 ;;
    --fork-run) [ $# -ge 2 ] || usage; FORK="$2"; shift 2 ;;
    --rotation) ROTATION=1; shift ;;
    --relayer-days) [ $# -ge 2 ] || usage; RDAYS="$2"; shift 2 ;;
    *) usage ;;
  esac
done
num() { printf '%s' "$1" | grep -Eq '^[0-9]+(\.[0-9]+)?$'; }
[ -n "$GWEI" ] || usage
num "$GWEI" || stop "--gas-gwei must be a number (gwei), got $GWEI"
num "$MARGIN" || stop "--margin must be a number"
num "$FLOOR" || stop "--floor must be a number (HYPE)"
printf '%s' "$RDAYS" | grep -Eq '^[1-9][0-9]?$' || stop "--relayer-days must be a whole number of days, 1 to 99"
[ -f "$RENV" ] || stop "relayer env example not found: $RENV (its pool ceilings size the relayer funding)"
[ -x "$CAST" ] || stop "Foundry's cast not found at $CAST (install Foundry first)"
[ -f "$PLAN" ] || stop "gas plan not found: $PLAN"
if [ "$ROTATION" != 1 ] && ls "$LIVE_DIR" 2>/dev/null | grep -q '^subrosa-elysium-'; then
  stop "the Elysium mainnet wallets already exist in $LIVE_DIR; nothing was made or changed. This script is for a future rotation: run it again with --rotation (it writes $KSDIR, never $LIVE_DIR)"
fi
case "$KSDIR" in "$LIVE_DIR"|"$LIVE_DIR/") stop "refusing to write keystores into the live set $LIVE_DIR" ;; esac

# role|what it pays for. Keystore roles; the reporter is added to the table only.
ROLES="deployer|Deploy.s.sol stages and the permissionless apply* calls; owns nothing after deploy
safe-signer-1|Creates the 2-of-3 Safe and executes its transactions (queue batch, delists, rotations)
safe-signer-2|Signs Safe transactions off-chain; gas only if it executes instead of signer 1
safe-signer-3|Spare Safe signer, signs off-chain; keep it off this machine
relayer|Relayer hot wallet: openBySig, withdrawBySig, revokeBySig, bindHyperCoreAccountBySig
ops|payees.ops; the funding hub that tops up the relayer and the reporter
treasury|payees.treasury; receives fees only
perks|payees.perks; receives fees only"
REPORTER_LINE="reporter|Statement reporter: posts the daily receipt root. Its key is made inside the enclave; fund the address it prints"

for r in $SAVE; do
  case "$r" in
    safe-signer-*) stop "--save-password $r: Safe signer passwords are never written to disk" ;;
  esac
  printf '%s\n' "$ROLES" | cut -d'|' -f1 | grep -qx -- "$r" || stop "--save-password: unknown role $r"
done

# --- fork run gas lookup ---------------------------------------------------------------------------------------------
if [ -z "$FORK" ]; then
  FDIR="$ROOT/../docs/fork-run"
  if [ -d "$FDIR" ]; then
    FORK="$(ls "$FDIR" 2>/dev/null | grep -E '^fork-run-[0-9-]+\.md$' | sort | tail -1 || true)"
    [ -n "$FORK" ] && FORK="$FDIR/$FORK"
  fi
else
  [ -f "$FORK" ] || stop "--fork-run file not found: $FORK"
fi
# gas_of <label>: the fork run's gas for the row whose Step starts with label (label* sums every match); empty if none.
gas_of() {
  [ -n "$FORK" ] && [ -f "$FORK" ] || return 0
  awk -F'|' -v want="$1" '
    BEGIN { all = 0; if (substr(want, length(want)) == "*") { all = 1; want = substr(want, 1, length(want) - 1) } }
    NF >= 5 { s = $2; g = $4; sub(/^[ \t]+/, "", s); gsub(/[ \t]/, "", g)
      if (index(s, want) == 1 && g ~ /^[0-9]+$/) { t += g; n++; if (!all) exit } }
    END { if (n) print t }' "$FORK"
}

WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-pack.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
COSTS="$WORK/costs"   # role|gas|basis|what
: > "$COSTS"
while IFS='|' read -r role count label fallback what; do
  case "$role" in ''|'#'*) continue ;; esac
  case "$label" in
    est:*) g="$fallback"; basis="estimate: ${label#est: }" ;;
    *) g="$(gas_of "$label")"
       if [ -n "$g" ]; then basis="fork run: $label"; else g="$fallback"; basis="fork run (recorded 2026-11-27, report not found): $label"; fi ;;
  esac
  printf '%s|%s|%s x %s gas (%s)|%s\n' "$role" "$((count * g))" "$count" "$g" "$basis" "$what" >> "$COSTS"
done < "$PLAN"

# P-F-03: the relayer is funded for at least --relayer-days full days at its own daily ceilings (the shared pool plus
# the allowance ceiling, app/env/relayer.env.example), so traffic inside the designed ceilings cannot empty it within
# a day; the ops wallet tops it up after that (runway alert). The planned-use rows above stay as the floor.
env_m() { grep -E "^$1=[0-9]+\$" "$RENV" | head -1 | cut -d= -f2; }
POOL_M="$(env_m RELAYER_GAS_PER_DAY_M)"; ALLOW_M="$(env_m RELAYER_ALLOWANCE_GAS_PER_DAY_M)"
[ -n "$POOL_M" ] && [ -n "$ALLOW_M" ] || stop "RELAYER_GAS_PER_DAY_M or RELAYER_ALLOWANCE_GAS_PER_DAY_M missing from $RENV"
CEIL=$(( (POOL_M + ALLOW_M) * 1000000 * RDAYS ))
PLANNED="$(awk -F'|' '$1 == "relayer" { g += $2 } END { print g + 0 }' "$COSTS")"
if [ "$CEIL" -gt "$PLANNED" ]; then
  printf 'relayer|%s|%s day(s) x (%s + %s) Mgas, the daily pool and allowance ceilings in relayer.env.example, less the planned rows|ceiling cover: what the relayer may spend in %s day(s) inside its designed limits\n' \
    "$((CEIL - PLANNED))" "$RDAYS" "$POOL_M" "$ALLOW_M" "$RDAYS" >> "$COSTS"
fi

hype_for() { # hype_for <role>: HYPE to fund, rounded up to 0.0001, floor for any role that sends
  awk -F'|' -v r="$1" -v gw="$GWEI" -v m="$MARGIN" -v fl="$FLOOR" '
    $1 == r { g += $2 }
    END { if (g == 0) { print "0"; exit }
      e = g * gw * m / 1e9; c = int(e * 10000); if (c < e * 10000) c++; e = c / 10000; if (e < fl) e = fl
      printf "%.4f\n", e }' "$COSTS"
}
gas_for() { awk -F'|' -v r="$1" '$1 == r { g += $2 } END { print g + 0 }' "$COSTS"; }

# --- keystores ---------------------------------------------------------------------------------------------------------
mkdir -p "$KSDIR" "$OUT"
chmod 700 "$KSDIR" "$OUT"
ADDR="$WORK/addresses.env"; : > "$ADDR"
OLD="$KSDIR/addresses.env"

ask_password() { # ask_password <role>: sets PW; hidden prompt, typed twice
  local tries=0 a b
  while [ $tries -lt 3 ]; do
    tries=$((tries + 1))
    if [ -t 0 ]; then
      read -r -s -p "Password for $1 (hidden, 12+ characters): " a || stop "no password given for $1"; printf '\n' >&2
      read -r -s -p "Same password again: " b || stop "no password given for $1"; printf '\n' >&2
    else
      read -r a || stop "no password given for $1"
      read -r b || stop "no password given for $1"
    fi
    if [ "${#a}" -lt 12 ]; then printf 'Too short (12+ characters). Try again.\n' >&2; continue; fi
    if [ "$a" != "$b" ]; then printf 'The two did not match. Try again.\n' >&2; continue; fi
    PW="$a"; a=""; b=""; return 0
  done
  stop "no password set for $1 after 3 tries; nothing made for it"
}

printf 'Subrosa mainnet wallets (chain %s). Keystores: %s\n' "$CHAIN" "$KSDIR"
# The role list comes in on fd 4 so that stdin stays the owner's keyboard (or the test's pipe).
while IFS='|' read -r role what <&4; do
  ks="$KSDIR/$PREFIX-$role"
  if [ -f "$ks" ]; then
    a="$(grep -E "^$role=0x[0-9a-fA-F]{40}\$" "$OLD" 2>/dev/null | head -1 | cut -d= -f2 || true)"
    [ -n "$a" ] || stop "$ks exists but its address is not in $OLD; read it with: $CAST wallet address --keystore $ks"
    printf '%s %s (kept, already made)\n' "$role" "$a"
  else
    [ ! -e "$ks" ] || stop "$ks exists: never overwritten"
    PW=""
    ask_password "$role"
    out="$(CAST_PASSWORD="$PW" "$CAST" wallet new "$KSDIR" "$PREFIX-$role" 2>&1)" || { PW=""; stop "cast could not make the $role keystore"; }
    a="$(printf '%s\n' "$out" | grep -Eo '0x[0-9a-fA-F]{40}' | head -1 || true)"
    out=""
    [ -f "$ks" ] && [ -n "$a" ] || { PW=""; stop "cast did not write $ks"; }
    chmod 600 "$ks"
    for r in $SAVE; do
      if [ "$r" = "$role" ]; then printf '%s' "$PW" > "$ks.password"; chmod 600 "$ks.password"; fi
    done
    PW=""
    printf '%s %s\n' "$role" "$a"
  fi
  printf '%s=%s\n' "$role" "$a" >> "$ADDR"
done 4<<EOF
$ROLES
EOF

addr_of() { grep -E "^$1=" "$ADDR" | head -1 | cut -d= -f2; }
cp "$ADDR" "$OUT/addresses.env"; cp "$ADDR" "$OLD"; chmod 600 "$OUT/addresses.env" "$OLD"

# --- Safe owners ---------------------------------------------------------------------------------------------------------
cat > "$OUT/safe-owners.txt" <<EOF
Subrosa Safe on Elysium mainnet (chain $CHAIN): Safe 1.4.1, threshold 2 of 3.
Owners:
$(addr_of safe-signer-1)
$(addr_of safe-signer-2)
$(addr_of safe-signer-3)
Created by safe-signer-1 through SafeProxyFactory 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 (SafeL2 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762).
setup: to 0x0000000000000000000000000000000000000000 and data 0x (no module), fallbackHandler 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99
(CompatibilityFallbackHandler 1.4.1: needed for signed vault actions by the Safe), no payment. deploy.sh refuses a Safe
with a module, a guard or another fallback handler.
Put the new Safe address into contracts/script/config/99901.json "safe" (and safeOwners, safeThreshold 2).
EOF

# --- summary -------------------------------------------------------------------------------------------------------------
MD="$OUT/wallets.md"
total=0
{
  printf '# Subrosa mainnet wallets\n\n'
  printf 'Elysium mainnet, chain id %s. Gas is paid in HYPE. Made %s. This file holds public addresses only: no keys, no passwords.\n\n' "$CHAIN" "$TODAY"
  printf 'Gas price %s gwei, margin x%s, at least %s HYPE for any wallet that sends.\n\n' "$GWEI" "$MARGIN" "$FLOOR"
  printf 'The relayer is funded for %s full day(s) at its daily ceilings (pool %s Mgas + allowance %s Mgas, from app/env/relayer.env.example), so it cannot run dry inside a day of traffic within its limits; top it up from ops when the runway alert fires. Exits never wait on it: anyone can send their own exit.\n\n' "$RDAYS" "$POOL_M" "$ALLOW_M"
  printf '| Role | Address | Pays for | Gas (units) | Fund with (HYPE) |\n|---|---|---|---|---|\n'
  printf '%s\n%s\n' "$ROLES" "$REPORTER_LINE" | while IFS='|' read -r role what; do
    a="$(addr_of "$role")"; [ -n "$a" ] || a="printed by the enclave at first start"
    printf '| %s | %s | %s | %s | %s |\n' "$role" "$a" "$what" "$(gas_for "$role")" "$(hype_for "$role")"
  done
  printf '| **total** | | | %s | **%s** |\n\n' \
    "$(awk -F'|' '{ g += $2 } END { print g + 0 }' "$COSTS")" \
    "$(printf '%s\n%s\n' "$ROLES" "$REPORTER_LINE" | cut -d'|' -f1 | while read -r r; do hype_for "$r"; done | awk '{ t += $1 } END { printf "%.4f", t }')"
  printf '## Safe (2 of 3)\n\n'
  printf 'Owners: %s, %s, %s. Threshold 2. See safe-owners.txt.\n\n' "$(addr_of safe-signer-1)" "$(addr_of safe-signer-2)" "$(addr_of safe-signer-3)"
  printf '## Where the gas numbers come from\n\n'
  if [ -n "$FORK" ] && [ -f "$FORK" ]; then printf 'Fork run report: %s.\n\n' "$(basename "$FORK")"; else printf 'Fork run report not found: the numbers recorded from the 2026-11-27 Elysium fork run are used.\n\n'; fi
  while IFS='|' read -r role g basis what; do printf -- '- %s: %s, %s\n' "$role" "$what" "$basis"; done < "$COSTS"
  printf '\n## Keep safe\n\n'
  printf -- '- Each keystore is encrypted; whoever has a keystore and its password controls that wallet.\n'
  printf -- '- Move safe-signer-2 and safe-signer-3 to their holders (MetaMask: Import account, JSON file) and off this machine.\n'
  printf -- '- treasury and perks only receive fees: they need no HYPE.\n'
} > "$MD"
chmod 600 "$MD"

# --- PDF (optional) ------------------------------------------------------------------------------------------------------
PDF="$OUT/wallets.pdf"; made=""
mode="${SUBROSA_PDF:-auto}"
if [ "$mode" != "none" ] && { [ "$mode" = "auto" ] || [ "$mode" = "chrome" ]; } && [ -x "$CHROME" ]; then
  awk 'BEGIN { print "<!doctype html><html><head><meta charset=\"utf-8\"><title>Subrosa mainnet wallets</title><style>body{font:12px/1.45 Helvetica,Arial,sans-serif;margin:28px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:4px;text-align:left;vertical-align:top}td:nth-child(2){font-family:Menlo,monospace;font-size:10px;word-break:break-all}</style></head><body>" }
    function esc(s) { gsub(/&/, "\\&amp;", s); gsub(/</, "\\&lt;", s); gsub(/>/, "\\&gt;", s); gsub(/\*\*/, "", s); return s }
    /^# / { print "<h1>" esc(substr($0, 3)) "</h1>"; next }
    /^## / { if (t) { print "</table>"; t = 0 } if (l) { print "</ul>"; l = 0 } print "<h2>" esc(substr($0, 4)) "</h2>"; next }
    /^\|---/ { next }
    /^\| / { n = split($0, c, "|"); if (!t) { print "<table>"; t = 1; tag = "th" } else tag = "td"
      r = "<tr>"; for (i = 2; i < n; i++) r = r "<" tag ">" esc(c[i]) "</" tag ">"; print r "</tr>"; next }
    /^- / { if (!l) { print "<ul>"; l = 1 } print "<li>" esc(substr($0, 3)) "</li>"; next }
    /^$/ { if (t) { print "</table>"; t = 0 } if (l) { print "</ul>"; l = 0 } next }
    { print "<p>" esc($0) "</p>" }
    END { if (t) print "</table>"; if (l) print "</ul>"; print "</body></html>" }' "$MD" > "$WORK/wallets.html"
  mkdir -p "$WORK/chrome"
  "$CHROME" --headless=new --disable-gpu --no-first-run --user-data-dir="$WORK/chrome" --no-pdf-header-footer \
    --print-to-pdf="$PDF" "file://$WORK/wallets.html" > /dev/null 2>&1 &
  cpid=$!; waited=0
  while kill -0 "$cpid" 2>/dev/null && [ $waited -lt 60 ]; do sleep 1; waited=$((waited + 1)); done
  if kill -0 "$cpid" 2>/dev/null; then kill "$cpid" 2>/dev/null || true; fi
  wait "$cpid" 2>/dev/null || true
  [ -s "$PDF" ] && made=chrome
fi
if [ -z "$made" ] && [ "$mode" != "none" ] && [ "$mode" != "chrome" ] && [ -x "$CUPS" ]; then
  "$CUPS" -i text/plain -m application/pdf "$MD" > "$PDF" 2>/dev/null && [ -s "$PDF" ] && made=cupsfilter || rm -f "$PDF"
fi
[ -n "$made" ] && chmod 600 "$PDF"

printf '\nWrote (public addresses only):\n  %s\n' "$MD"
[ -n "$made" ] && printf '  %s\n' "$PDF" || printf '  (no PDF: no converter found; print wallets.md instead)\n'
printf '  %s\n  %s\n' "$OUT/safe-owners.txt" "$OUT/addresses.env"
printf 'Next: fund the wallets from the table, then: /bin/bash app/scripts/deploy/doctor.sh mainnet\n'
