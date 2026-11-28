# Shared helpers for the exit scripts (sourced, never run). macOS /bin/bash 3.2: no mapfile, no declare -A,
# no negative indexes, no "${arr[@]}" on a possibly empty array under set -u.
# Secrets: the derive signature lives in one shell variable (DERIVE_SIG) and reaches the offline signer through a
# pipe from printf (a shell builtin, so it never appears in `ps`). It is never an argument, never written to a file,
# and is unset on exit. Master keys never exist in this shell at all: only inside signer.ts, one request at a time.
set +x
umask 077

CAST="$HOME/.foundry/bin/cast"
JQ="/usr/bin/jq"
CURL="/usr/bin/curl"
EXIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$EXIT_DIR/../../.." && pwd -P)"
ZERO="0x0000000000000000000000000000000000000000"
MAXUINT="115792089237316195423570985008687907853269984665640564039457584007913129639935"
DERIVE_SIG=""

say() { printf '%s\n' "$*"; }
warn() { printf 'NOTE: %s\n' "$*" >&2; }
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
forget_secrets() { DERIVE_SIG=""; unset DERIVE_SIG; }
trap forget_secrets EXIT INT TERM

find_bun() {
  local b
  for b in "${SUBROSA_BUN:-}" /opt/homebrew/bin/bun "$HOME/.bun/bin/bun" /usr/local/bin/bun; do
    if [ -n "$b" ] && [ -x "$b" ]; then BUN="$b"; return 0; fi
  done
  die "bun not found (install it from bun.sh, then run: cd $ROOT/sdk && bun install)"
}

need_tools() {
  [ -x "$CAST" ] || die "cast not found at $CAST (install Foundry: curl -L https://foundry.paradigm.xyz | bash, then foundryup)"
  [ -x "$JQ" ] || die "jq not found at $JQ"
  [ -x "$CURL" ] || die "curl not found at $CURL"
  find_bun
  [ -d "$ROOT/sdk/node_modules/viem" ] || die "sdk packages missing: run  cd $ROOT/sdk && $BUN install --frozen-lockfile"
}

is_addr() { case "$1" in 0x*) [ "${#1}" = 42 ] && [ -z "$(printf '%s' "${1#0x}" | tr -d '0-9a-fA-F')" ] ;; *) return 1 ;; esac; }
is_uint() { [ -n "$1" ] && [ -z "$(printf '%s' "$1" | tr -d '0-9')" ]; }
lower() { printf '%s' "$1" | tr 'A-F' 'a-f'; }

# is_local_rpc <url>: true only for plain http to 127.0.0.1 or localhost, an optional port, an optional path. Any "@"
# (userinfo: the real host comes after it, e.g. http://127.0.0.1:1@remote) or any other host is remote. Same rule as
# app/scripts/deploy/lib.sh (P-J-04); kept here so the exit scripts stay self-contained.
is_local_rpc() {
  case "$1" in *@*) return 1 ;; esac
  printf '%s' "$1" | grep -Eq '^http://(127\.0\.0\.1|localhost)(:[0-9]+)?(/[^@]*)?$'
}

# wallet_args <spec>: the user's OWN wallet for cast, as words in WALLET_ARGS. Never a private key argument.
#   ledger | trezor | interactive | account:NAME (Foundry keystore) | keystore:PATH
wallet_args() {
  case "$1" in
    ledger) WALLET_ARGS="--ledger" ;;
    trezor) WALLET_ARGS="--trezor" ;;
    interactive) WALLET_ARGS="--interactive" ;;
    account:?*) WALLET_ARGS="--account ${1#account:}" ;;
    keystore:?*) WALLET_ARGS="--keystore ${1#keystore:}" ;;
    *) die "--wallet must be ledger, trezor, interactive, account:NAME or keystore:PATH" ;;
  esac
}

# read_derive_sig [wallet spec]: with a wallet spec, cast asks that wallet to sign the fixed message and the result
# goes straight into memory. Without one, the signature is pasted at a hidden prompt (read -s).
read_derive_sig() {
  local msg
  if [ -n "${1:-}" ]; then
    msg="$("$BUN" -e 'import { DERIVE_MESSAGE } from "'"$ROOT"'/sdk/src/derive"; import { brand } from "'"$ROOT"'/sdk/src/brands/active"; process.stdout.write(DERIVE_MESSAGE(brand.name))')"
    wallet_args "$1"
    say "Your wallet will now be asked to sign the account message (no transaction, no cost)."
    # shellcheck disable=SC2086
    DERIVE_SIG="$("$CAST" wallet sign $WALLET_ARGS "$msg")" || die "the wallet did not sign"
  elif [ -t 0 ]; then
    printf 'Paste the account signature (it stays hidden): ' > /dev/tty
    IFS= read -rs DERIVE_SIG < /dev/tty || true
    printf '\n' > /dev/tty
  else
    IFS= read -r DERIVE_SIG || true
  fi
  DERIVE_SIG="$(printf '%s' "$DERIVE_SIG" | tr -d ' \r\n\t')"
  case "$DERIVE_SIG" in 0x*) ;; *) DERIVE_SIG="0x$DERIVE_SIG" ;; esac
  [ "${#DERIVE_SIG}" = 132 ] && [ -z "$(printf '%s' "${DERIVE_SIG#0x}" | tr -d '0-9a-fA-F')" ] \
    || die "that is not a 65-byte signature (expected 0x followed by 130 hex characters)"
}

# signer <json request>: one offline request; the signature goes in through the pipe only.
signer() {
  local out
  out="$(printf '%s\n%s\n' "$DERIVE_SIG" "$1" | "$BUN" "$EXIT_DIR/signer.ts" 2>/dev/null)" || true
  case "$out" in '{"error"'*|'') die "offline signer refused: $(printf '%s' "$out" | "$JQ" -r '.error // "no answer"' 2>/dev/null)" ;; esac
  printf '%s' "$out"
}

# derive_masters <comma list of indexes>: one master address per index, in order, or status 1 (nothing printed).
derive_masters() {
  local ans addrs want got
  ans="$(signer "{\"op\":\"addr\",\"indexes\":[$1]}")" || return 1
  addrs="$(printf '%s' "$ans" | "$JQ" -r '.addresses[]' 2>/dev/null)" || return 1
  want="$(printf '%s' "$1" | tr ',' '\n' | grep -c .)"; got="$(printf '%s\n' "$addrs" | grep -c '^0x[0-9a-fA-F]\{40\}$' || true)"
  [ -n "$addrs" ] && [ "$got" = "$want" ] || return 1
  printf '%s\n' "$addrs"
}

# dec_units <decimal string> <decimals>: "12.5" 6 -> 12500000 (string maths, no floats; extra digits are dropped)
dec_units() {
  local v="$1" d="$2" int frac
  case "$v" in -*|'') echo 0; return ;; esac
  int="${v%%.*}"; frac=""
  case "$v" in *.*) frac="${v#*.}" ;; esac
  frac="$(printf '%s000000000000000000' "$frac" | cut -c1-"$d")"
  int="$(printf '%s%s' "$int" "$frac" | sed 's/^0*//')"
  echo "${int:-0}"
}

# rpc_logs <from> <to> <json topics> [address]: eth_getLogs in chunks, one JSON log per line. Elysium makes about 6
# to 7 blocks a second, so a scan always starts at the factory's deploy block (exit.sh) and walks forward in windows of
# CHUNK blocks with an address filter (30,000 without). A refused query halves the window (down to 1,000 blocks), then
# backs off and retries the same window; only after that does the run stop. Nothing is ever read as "no logs".
rpc_logs() {
  local from="$1" to="$2" topics="$3" addr="${4:-}" a b w filter out tries
  if [ -n "$addr" ]; then w="$CHUNK"; else w=30000; fi
  a="$from"; tries=0
  while [ "$a" -le "$to" ]; do
    b=$((a + w - 1)); [ "$b" -le "$to" ] || b="$to"
    if [ -n "$addr" ]; then
      filter="{\"fromBlock\":\"$("$CAST" to-hex "$a")\",\"toBlock\":\"$("$CAST" to-hex "$b")\",\"address\":\"$addr\",\"topics\":$topics}"
    else
      filter="{\"fromBlock\":\"$("$CAST" to-hex "$a")\",\"toBlock\":\"$("$CAST" to-hex "$b")\",\"topics\":$topics}"
    fi
    # r2-r2_web_exit-01: a failed query must never read as "no logs". rpc_logs runs in a $(...) subshell, so the
    # failure is also written to RPC_ERR_FILE, which the caller reads at the end of the run.
    if out="$("$CAST" rpc eth_getLogs "$filter" --rpc-url "$RPC" 2>/dev/null)" && printf '%s\n' "$out" | "$JQ" -c '.[]' 2>/dev/null; then
      a=$((b + 1)); tries=0; continue
    fi
    if [ "$((b - a + 1))" -gt 1000 ]; then w=$(((b - a + 1) / 2)); continue; fi
    tries=$((tries + 1))
    if [ "$tries" -lt "${LOG_TRIES:-4}" ]; then sleep "$tries"; continue; fi
    [ -z "${RPC_ERR_FILE:-}" ] || printf 'log query %s..%s %s %s\n' "$a" "$b" "$addr" "$topics" >> "$RPC_ERR_FILE"
    die "the RPC refused a log query for blocks $a..$b after smaller windows and retries; run again later"
  done
}

# ── reads (r3-r3_web_exit-01): every on-chain or API read ends in exactly one of three states ──
#   0  value     RV (chain) or AV (API body) holds the answer
#   1  none      a definite negative from the chain: the call reverted
#   3  answered  the API answered 4xx (not 429): the caller decides whether it is the venue's documented not-found
#   2  unknown   RPC or transport error, timeout, 429, 5xx, or an answer that does not parse
# Callers write `rc=0; rd ... || rc=$?` and branch on rc. Nothing here turns an error into a zero or an empty value,
# and no read runs inside [ ]. READ_TRIES (default 3) and READ_ARGS (extra cast flags, e.g. --rpc-timeout 5) bound
# a read; the untrusted unlisted candidates are read once with a short timeout.
rd() { # <cmd...>: RV = the command's stdout
  local n=0 tries="${READ_TRIES:-3}"
  RV=""
  while [ "$n" -lt "$tries" ]; do
    if RV="$("$@" 2>"$R3_TMP")"; then return 0; fi
    RV=""
    if grep -qi "revert" "$R3_TMP"; then return 1; fi
    n=$((n + 1)); [ "$n" -ge "$tries" ] || sleep "$n"
  done
  return 2
}
rd_word() { # <check> <cmd...>: rd, then RV = the first word of the first line, which must pass <check>
  local check="$1" rc=0; shift
  rd "$@" || rc=$?
  [ "$rc" = 0 ] || return "$rc"
  RV="$(printf '%s\n' "$RV" | awk 'NR==1{print $1}')"
  if "$check" "$RV"; then return 0; fi
  printf 'unexpected answer: %s\n' "$RV" > "$R3_TMP"; RV=""
  return 2
}
rd_uint() { rd_word is_uint "$@"; }
rd_addr() { rd_word is_addr "$@"; }
API_CODE=""
api() { # <url> [curl args...]: AV = the body; API_CODE = the HTTP status (000 = no answer)
  local url="$1" n=0 tries="${READ_TRIES:-3}"; shift
  while [ "$n" -lt "$tries" ]; do
    AV=""; API_CODE=000
    if API_CODE="$("$CURL" -sS --max-time "${READ_TIMEOUT:-20}" -o "$R3_TMP.body" -w '%{http_code}' "$@" "$url" 2>"$R3_TMP")"; then
      AV="$(cat "$R3_TMP.body")"
      case "$API_CODE" in 2??) return 0 ;; 429) ;; 4??) return 3 ;; esac
    else API_CODE=000; fi
    printf 'HTTP %s from %s\n' "$API_CODE" "${url%%\?*}" >> "$R3_TMP"
    n=$((n + 1)); [ "$n" -ge "$tries" ] || sleep "$n"
  done
  return 2
}
jget() { # <json> <jq filter>: the value, or nothing when the JSON does not parse (callers treat nothing as unknown)
  local out
  if out="$(printf '%s' "$1" | "$JQ" -r "$2" 2>/dev/null)"; then printf '%s' "$out"; fi
}

pad32() { printf '0x000000000000000000000000%s' "$(lower "${1#0x}")"; }
# cnum: for the test helpers only (an error reads as empty here); exit.sh reads through rd_uint.
cnum() { "$CAST" call "$@" | awk '{print $1}'; }
