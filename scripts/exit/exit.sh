#!/bin/bash
# Take everything out of your Subrosa strategy accounts with nothing of ours running: only your wallet, a public RPC
# and (with --venues) the venues' own public APIs. Default is a DRY RUN that changes nothing.
#
#   /bin/bash scripts/exit/exit.sh --chain 4663 --rpc https://rpc.mainnet.chain.robinhood.com --to 0xYOUR_WALLET \
#       [--index 0 --index 1 | --count 3] [--sign-with ledger] [--venues] \
#       [--execute (--self-submit --wallet ledger | --relayer URL | --direct)] [--top-up-gas]
#
# Per strategy account (master): find its vaults (factory logs), revoke the agent, withdraw every token to --to,
# then with --venues: Hyperliquid (main and xyz dexes: a master-signed sendAsset xyz -> main, then withdraw3 to --to), Arcus and Lighter withdrawals (they pay only the master itself),
# and finally sweep whatever the master holds to --to. Every step reads chain or venue state first and skips what
# is already done, so it is safe to run again; a second run after a full exit prints "nothing left" (exit 0). A read
# that fails (RPC or venue error) prints "could not check ..., run again" and exits 2; a failed step exits 1.
# Tokens: every token the registry ever listed, USDG, the vault's own swap outputs and each --token ADDR are withdrawn.
# Any other token sent to a vault (anyone can send one) is only listed; --token ADDR or --include-unlisted withdraws
# it, after every listed token of every account. --vault ADDR limits the run to that vault (repeatable).
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

CHAIN=""; RPC=""; TO=""; INDEXES=""; COUNT=""; VAULTS=""; TOKENS=""; DEPLOYMENTS=""; FACTORY=""; FROM_BLOCK=""
CHUNK=5000000; MODE=""; WALLET=""; RELAYER=""; EXECUTE=0; VENUES=0; TOPUP=0; SIGN_WITH=""; OUT="${SUBROSA_EXIT_OUT:-$HOME/subrosa-exit}"
HL_API=""; HL_TESTNET=0; HL_DEXES="xyz"; ARCUS_API=""; ARCUS_BRIDGE=""; ARCUS_CHAIN=""; ARCUS_ACCOUNTS="0 1 2 3 4 5 6 7 8 9"
LIGHTER_API=""; LIGHTER_CONTRACT=""; USDG=""; UNLISTED=0
while [ $# -gt 0 ]; do
  case "$1" in
    --chain) CHAIN="${2:-}"; shift 2 ;;
    --rpc) RPC="${2:-}"; shift 2 ;;
    --to) TO="${2:-}"; shift 2 ;;
    --index) INDEXES="$INDEXES ${2:-}"; shift 2 ;;
    --count) COUNT="${2:-}"; shift 2 ;;
    --vault) VAULTS="$VAULTS ${2:-}"; shift 2 ;;
    --token) TOKENS="$TOKENS ${2:-}"; shift 2 ;;
    --deployments) DEPLOYMENTS="${2:-}"; shift 2 ;;
    --factory) FACTORY="${2:-}"; shift 2 ;;
    --from-block) FROM_BLOCK="${2:-}"; shift 2 ;;
    --chunk) CHUNK="${2:-}"; shift 2 ;;
    --self-submit) MODE="self"; shift ;;
    --wallet) WALLET="${2:-}"; shift 2 ;;
    --relayer) MODE="relayer"; RELAYER="${2:-}"; shift 2 ;;
    --direct) MODE="direct"; shift ;;
    --execute) EXECUTE=1; shift ;;
    --dry-run) EXECUTE=0; shift ;;
    --venues) VENUES=1; shift ;;
    --top-up-gas) TOPUP=1; shift ;;
    --include-unlisted) UNLISTED=1; shift ;;
    --sign-with) SIGN_WITH="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --hl-api) HL_API="${2:-}"; shift 2 ;;
    --hl-testnet) HL_TESTNET=1; shift ;;
    --arcus-api) ARCUS_API="${2:-}"; shift 2 ;;
    --arcus-bridge) ARCUS_BRIDGE="${2:-}"; shift 2 ;;
    --arcus-chain) ARCUS_CHAIN="${2:-}"; shift 2 ;;
    --arcus-accounts) ARCUS_ACCOUNTS="${2:-}"; shift 2 ;;
    --lighter-api) LIGHTER_API="${2:-}"; shift 2 ;;
    --lighter-contract) LIGHTER_CONTRACT="${2:-}"; shift 2 ;;
    --usdg) USDG="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

# ── inputs ──
is_uint "$CHAIN" || die "--chain is required (4663 mainnet, 46630 testnet)"
[ -n "$RPC" ] || die "--rpc is required (public RPC: https://rpc.mainnet.chain.robinhood.com)"
[ -n "$TO" ] || die "--to is required: the wallet address that receives everything (never defaulted)"
is_addr "$TO" || die "--to is not an address: $TO"
[ "$(lower "$TO")" != "$ZERO" ] || die "--to cannot be the zero address"
is_uint "$CHUNK" && [ "$CHUNK" -ge 1 ] || die "--chunk must be a whole number"
if [ -n "$COUNT" ]; then
  is_uint "$COUNT" && [ "$COUNT" -ge 1 ] && [ "$COUNT" -le 64 ] || die "--count must be 1 to 64"
  i=0; INDEXES=""; while [ "$i" -lt "$COUNT" ]; do INDEXES="$INDEXES $i"; i=$((i + 1)); done
fi
[ -n "$INDEXES" ] || INDEXES=" 0"
for i in $INDEXES; do is_uint "$i" || die "--index must be a whole number: $i"; done
need_tools
TO="$("$CAST" to-check-sum-address "$TO")"
got="$("$CAST" chain-id --rpc-url "$RPC" 2>/dev/null)" || die "the RPC at $RPC does not answer"
[ "$got" = "$CHAIN" ] || die "the RPC is chain $got, not $CHAIN"

SEND_ARGS=""
if [ "$EXECUTE" = 1 ]; then
  [ -n "$MODE" ] || die "--execute needs one of --self-submit (your wallet pays gas), --relayer URL, or --direct (the master pays gas)"
fi
if [ "$MODE" = "self" ] || [ "$TOPUP" = 1 ]; then
  if [ -n "${SUBROSA_EXIT_SENDER:-}" ]; then
    is_local_rpc "$RPC" || die "SUBROSA_EXIT_SENDER is for local test chains only"
    SEND_ARGS="--unlocked --from $SUBROSA_EXIT_SENDER"
  else
    [ -n "$WALLET" ] || die "--self-submit and --top-up-gas need --wallet (ledger, trezor, interactive, account:NAME)"
    wallet_args "$WALLET"; SEND_ARGS="$WALLET_ARGS"
  fi
fi
case "$RELAYER" in ''|https://*|http://127.0.0.1:*|http://localhost:*) ;; *) die "--relayer must be an https URL" ;; esac

mkdir -p "$OUT/$CHAIN/state"
RUN_TS="$(date -u +%Y%m%dT%H%M%SZ)"
RPC_ERR_FILE="$OUT/$CHAIN/state/rpc-errors-$RUN_TS.txt"; : > "$RPC_ERR_FILE"; R3_TMP="$OUT/$CHAIN/state/read-err-$RUN_TS.txt"
SUMMARY="$OUT/$CHAIN/summary-$RUN_TS.txt"
: > "$SUMMARY"
note() { say "$*"; printf '%s\n' "$*" >> "$SUMMARY"; }
# UNKNOWN counts reads that ended unknown (lib.sh rd/api). Any at the end: "could not check X, run again", exit 2.
UNKNOWN=0; UNKNOWN_LIST=""
unknown() { # <what>
  note "  could not check $1 ($(tr '\n' ' ' < "$R3_TMP" | cut -c1-120)); run again"
  UNKNOWN=$((UNKNOWN + 1)); UNKNOWN_LIST="$UNKNOWN_LIST
$1"
}
early_unknown() { say "could not check $1 ($(tr '\n' ' ' < "$R3_TMP" | cut -c1-120)); run again"; exit 2; }

# ── where the contracts are (a file in this repo, or --factory; never a website) ──
[ -n "$DEPLOYMENTS" ] || DEPLOYMENTS="$ROOT/contracts/deployments/$CHAIN.json"
if [ -z "$FACTORY" ]; then
  [ -f "$DEPLOYMENTS" ] || die "no deployments file $DEPLOYMENTS: pass --factory 0x... (the AgentVaultFactory address on the explorer)"
  FACTORY="$("$JQ" -r '.addresses.AgentVaultFactory // .AgentVaultFactory // empty' "$DEPLOYMENTS")"
  [ -n "$USDG" ] || USDG="$("$JQ" -r '.addresses.USDG // .addresses.MockUSDG // empty' "$DEPLOYMENTS")"
fi
is_addr "$FACTORY" || die "factory address missing"
rc=0; rd_uint "$CAST" codesize "$FACTORY" --rpc-url "$RPC" || rc=$?
[ "$rc" = 0 ] || early_unknown "the factory $FACTORY"
[ "$RV" != 0 ] || die "no contract at factory $FACTORY on chain $CHAIN"
# Address-filtered log queries scan from block 0 by default (a few dozen queries on the public RPC). The block in the
# deployments file is not used: on Arbitrum-style chains a recorded block.number is the L1 number, not this chain's.
[ -n "$FROM_BLOCK" ] || FROM_BLOCK=0
is_uint "$FROM_BLOCK" || die "--from-block must be a block number"
[ -n "$USDG" ] || { [ "$CHAIN" != 4663 ] || USDG="0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"; }
if [ "$HL_TESTNET" = 1 ]; then : "${HL_API:=https://api.hyperliquid-testnet.xyz}"; else : "${HL_API:=https://api.hyperliquid.xyz}"; fi
: "${ARCUS_CHAIN:=$CHAIN}"
if [ "$ARCUS_CHAIN" = 46630 ]; then : "${ARCUS_API:=https://api.testnet.arcus.xyz}"; else : "${ARCUS_API:=https://api.arcus.xyz}"; fi
[ "$ARCUS_CHAIN" != 4663 ] || : "${ARCUS_BRIDGE:=0x14b107cf534239c59571b066cb6497a321da897c}"
: "${LIGHTER_API:=https://api.rh.lighter.xyz}"
: "${LIGHTER_CONTRACT:=0x94bAB9693Ba2f6358507eFfcbd372b0660AFfF9d}"

PLANNED=0; DONE=0; STUCK=0; WAITING=0
# FAILED counts steps that went wrong on chain or at the relayer. Each one used to stop the whole run; now the other
# tokens, vaults, masters and venues still run, and the script exits 1 at the end so a caller still sees the failure.
FAILED=0
plan() { PLANNED=$((PLANNED + 1)); if [ "$EXECUTE" = 1 ]; then note "  do:   $*"; else note "  would: $*"; fi; }
# ER-3: signed <jq field> <request>: SV = that field of the offline signer's answer, or status 1. A signer failure in a
# step is never "nothing to do": sign_fail counts it, the run says "could not sign ..., run again" and exits 2.
SIGNFAIL=0; SIGNFAIL_LIST=""
signed() {
  local ans
  SV=""; ans="$(signer "$2")" || return 1
  SV="$(printf '%s' "$ans" | "$JQ" -cr "$1 // empty" 2>/dev/null)" || { SV=""; return 1; }
  [ -n "$SV" ]
}
sign_fail() { note "  could not sign $1, run again"; SIGNFAIL=$((SIGNFAIL + 1)); SIGNFAIL_LIST="$SIGNFAIL_LIST
$1"; }

# ── the one signature, then the destination ──
read_derive_sig "$SIGN_WITH"
list=""; for i in $INDEXES; do list="$list${list:+,}$i"; done
# ER-3: signer() runs in a subshell here, so its die stops only the subshell. Check the answer and its count: a signer
# that failed or answered short must never read as "no masters, nothing left".
MASTERS="$(derive_masters "$list")" || { say "could not sign, run again (the offline signer did not derive the account addresses)"; exit 2; }
note "Exit on chain $CHAIN at $(date -u '+%Y-%m-%d %H:%M UTC'), $([ "$EXECUTE" = 1 ] && echo "EXECUTE ($MODE)" || echo "DRY RUN: nothing will be sent")"
note "Destination (everything goes here): $TO"
if [ "$EXECUTE" = 1 ]; then
  want="$(lower "$(printf '%s' "$TO" | cut -c37-42)")"
  if [ -t 0 ]; then printf 'Type the last 6 characters of the destination to confirm: ' > /dev/tty; IFS= read -r typed < /dev/tty || typed=""
  else IFS= read -r typed || typed=""; fi
  [ "$(lower "$typed")" = "$want" ] || die "confirmation did not match the destination; nothing was sent"
fi

rc=0; rd_uint "$CAST" block-number --rpc-url "$RPC" || rc=$?
[ "$rc" = 0 ] || early_unknown "the latest block"
LATEST="$RV"
T_OPENED="$("$CAST" keccak 'VaultOpened(address,address,bytes32)')"
T_TRANSFER="$("$CAST" keccak 'Transfer(address,address,uint256)')"

T_SWAPPED="$("$CAST" keccak 'Swapped(address,address,uint256,uint256)')"
T_ASSETSET="$("$CAST" keccak 'AssetSet(address)')"
REGISTRY=""
rc=0; rd_addr "$CAST" call "$FACTORY" 'registry()(address)' --rpc-url "$RPC" || rc=$?
case "$rc" in
  0) REGISTRY="$RV" ;;
  1) note "  ok:   this factory has no token registry" ;;
  *) unknown "the token registry (the tokens it listed may be missing from this run)" ;;
esac
# every token the registry EVER listed (from past logs, so a later delisting changes nothing), read once
EVER_LISTED=""
if is_addr "$REGISTRY"; then
  EVER_LISTED="$(rpc_logs "$FROM_BLOCK" "$LATEST" "[\"$T_ASSETSET\"]" "$REGISTRY" | "$JQ" -r '.topics[1]' | sed 's/^0x000000000000000000000000/0x/')"
fi

# received_tokens <holder> [since block]: every token that can be at the holder: ever-listed tokens, the vault's own
# Swapped outputs, --token, USDG, and (when the window since its vault opened is short enough for the public RPC's
# 30,000-block limit on unfiltered queries) any token sent to it. Each candidate's balance is then read directly.
# Listed and named tokens come first; Transfer-log-only candidates (anyone can emit such a log) come after them, so a
# stranger's junk contract at a low address never runs before the real tokens. Those are printed as "u:<addr>"
# (r2-r2_web_exit-03): listed only, withdrawn only with --include-unlisted, and then after everything else.
TRANSFER_WINDOW=1500000
received_tokens() {
  local since="${2:-}" trusted c
  trusted="$({ rpc_logs "$FROM_BLOCK" "$LATEST" "[\"$T_SWAPPED\"]" "$1" | "$JQ" -r '.topics[2]' | sed 's/^0x000000000000000000000000/0x/'
    for t in $EVER_LISTED $TOKENS $USDG; do printf '%s\n' "$t"; done; } | tr 'A-F' 'a-f' | sort -u)"
  printf '%s\n' "$trusted"
  if [ -n "$since" ] && [ $((LATEST - since)) -le "$TRANSFER_WINDOW" ]; then
    for c in $(rpc_logs "$since" "$LATEST" "[\"$T_TRANSFER\",null,\"$(pad32 "$1")\"]" | "$JQ" -r 'select((.topics|length)==3) | .address' | tr 'A-F' 'a-f' | sort -u); do
      case " $(printf '%s ' $trusted)" in *" $c "*) ;; *) printf 'u:%s\n' "$c" ;; esac
    done
  fi
}

# held <token> <holder> [unlisted]: sets HELD to the holder's balance. "cannot read" is never "not a token": only a
# definite answer (no code, decimals() reverts) skips a token. An unknown read leaves HELD=0 and HELD_ERR=1 and is
# counted as unknown (exit 2, "could not check ..., run again"). A Transfer-log-only candidate ([unlisted]) is read
# once with a short timeout; when it cannot be read it is listed, and counted only with --include-unlisted (anyone
# can create one, and it is never withdrawn by default).
held() {
  local t="$1" h="$2" kind="${3:-}" rc READ_TRIES="${READ_TRIES:-3}" RA=""
  if [ "$kind" = unlisted ]; then READ_TRIES=1; RA="--rpc-timeout 5"; fi
  HELD=0; HELD_ERR=0
  # shellcheck disable=SC2086
  rc=0; rd_uint "$CAST" codesize "$t" --rpc-url "$RPC" $RA || rc=$?
  [ "$rc" = 0 ] || { held_unknown "$t" "$h" codesize "$kind"; return 0; }
  if [ "$RV" = 0 ]; then note "  skip: $t has no contract code, so it is not a token"; return 0; fi
  # shellcheck disable=SC2086
  rc=0; rd "$CAST" call "$t" 'decimals()(uint8)' --rpc-url "$RPC" $RA || rc=$?
  if [ "$rc" = 1 ]; then note "  skip: $t reverts on decimals(), so it is not a token"; return 0; fi
  [ "$rc" = 0 ] || { held_unknown "$t" "$h" "decimals()" "$kind"; return 0; }
  # shellcheck disable=SC2086
  rc=0; rd_uint "$CAST" call "$t" 'balanceOf(address)(uint256)' "$h" --rpc-url "$RPC" $RA || rc=$?
  [ "$rc" = 0 ] || { held_unknown "$t" "$h" balanceOf "$kind"; return 0; }
  HELD="$RV"
}
held_unknown() { # <token> <holder> <what> [unlisted]
  HELD=0; HELD_ERR=1
  if [ "${4:-}" = unlisted ] && [ "$UNLISTED" = 0 ]; then
    note "  unlisted: could not read $3 of $1 for $2; it is not withdrawn by default"; return 0
  fi
  unknown "token $1 in $2 ($3 failed at the RPC)"
}

ok_receipt() { # <hash>: success only when the receipt is read and its status is 0x1
  local rc=0
  [ -n "$1" ] || return 1
  rd "$CAST" receipt "$1" --json --rpc-url "$RPC" || rc=$?
  [ "$rc" = 0 ] || { unknown "the receipt of $1"; return 1; }
  [ "$(jget "$RV" .status)" = 0x1 ]
}
bc_ge() { [ "$(printf '%s >= %s\n' "$1" "$2" | /usr/bin/bc)" = 1 ]; }

# master_tx <index> <master> <to> <calldata> [value]: a transaction signed offline by the master, sent raw.
master_tx() {
  local i="$1" m="$2" to="$3" data="$4" value="${5:-0}" nonce gp gas need bal raw h out
  local rc=0
  rd_uint "$CAST" nonce "$m" --rpc-url "$RPC" || rc=$?
  [ "$rc" = 0 ] || { unknown "the nonce of master $m"; return 1; }
  nonce="$RV"
  rd_uint "$CAST" gas-price --rpc-url "$RPC" || rc=$?
  [ "$rc" = 0 ] || { unknown "the gas price"; return 1; }
  gp="$RV"; gp=$((gp + gp / 5))
  rd_uint "$CAST" estimate --from "$m" --value "$value" "$to" "$data" --rpc-url "$RPC" || rc=$?
  if [ "$rc" = 1 ]; then note "  STUCK: the chain refuses this call from $m to $to"; STUCK=$((STUCK + 1)); return 1; fi
  [ "$rc" = 0 ] || { unknown "the gas for a call from $m to $to"; return 1; }
  gas="$RV"
  gas=$((gas + gas / 4 + 10000)); need="$(printf '%s*%s+%s\n' "$gas" "$gp" "$value" | /usr/bin/bc)"
  rd_uint "$CAST" balance "$m" --rpc-url "$RPC" || rc=$?
  [ "$rc" = 0 ] || { unknown "the gas balance of master $m"; return 1; }
  bal="$RV"
  if ! bc_ge "$bal" "$need"; then
    if [ "$TOPUP" = 1 ] && [ -n "$SEND_ARGS" ]; then
      note "  top-up: sending $(printf '%s-%s\n' "$need" "$bal" | /usr/bin/bc) wei of gas money from your wallet to master $m"
      # shellcheck disable=SC2086
      "$CAST" send "$m" --value "$(printf '%s-%s\n' "$need" "$bal" | /usr/bin/bc)" $SEND_ARGS --rpc-url "$RPC" > /dev/null || {
        note "  STUCK: the gas top-up to master $m failed; the next steps still run"; STUCK=$((STUCK + 1)); FAILED=$((FAILED + 1)); return 1; }
    else
      note "  STUCK: master $m needs about $need wei of ETH for gas (has $bal). Send it from your wallet, or add --top-up-gas --wallet ..."
      STUCK=$((STUCK + 1)); return 1
    fi
  fi
  signed .raw "{\"op\":\"tx\",\"index\":$i,\"expect\":\"$m\",\"tx\":{\"chainId\":$CHAIN,\"to\":\"$to\",\"data\":\"$data\",\"value\":\"$value\",\"nonce\":\"$nonce\",\"gas\":\"$gas\",\"gasPrice\":\"$gp\"}}" \
    || { sign_fail "the transaction from master $m to $to"; return 1; }
  raw="$SV"
  h=""
  if out="$("$CAST" publish "$raw" --rpc-url "$RPC" 2>/dev/null)"; then h="$(jget "$out" '.transactionHash // empty')"; fi
  [ -n "$h" ] || h="$("$CAST" keccak "$raw")"
  "$CAST" receipt "$h" --rpc-url "$RPC" > /dev/null 2>&1 || true
  ok_receipt "$h" || { note "  STUCK: transaction $h failed on chain (to $to); the next steps still run"; STUCK=$((STUCK + 1)); FAILED=$((FAILED + 1)); return 1; }
  note "  sent: $h"; DONE=$((DONE + 1)); LAST_TX="$h"
}

# bysig <index> <master> <withdraw|revoke> <vault> [token]: owner-signed action, submitted by your wallet or a relayer
bysig() {
  local i="$1" m="$2" kind="$3" v="$4" t="${5:-}" n now dl sig body id st tries h res
  local rc=0
  rd_uint "$CAST" call "$FACTORY" 'nonces(address)(uint256)' "$m" --rpc-url "$RPC" || rc=$?
  [ "$rc" = 0 ] || { unknown "the signing nonce of master $m"; return 1; }
  n="$RV"
  rd_uint "$CAST" block latest -f timestamp --rpc-url "$RPC" || rc=$?
  [ "$rc" = 0 ] || { unknown "the latest block time"; return 1; }
  now="$RV"; dl=$((now + 3600))
  if [ "$kind" = withdraw ]; then
    signed .signature "{\"op\":\"withdraw\",\"index\":$i,\"expect\":\"$m\",\"params\":{\"factory\":\"$FACTORY\",\"chainId\":$CHAIN,\"vault\":\"$v\",\"token\":\"$t\",\"to\":\"$TO\",\"amount\":\"$MAXUINT\",\"nonce\":\"$n\",\"deadline\":\"$dl\"}}" \
      || { sign_fail "the withdraw of $t from $v"; return 1; }
    sig="$SV"
    body="{\"kind\":\"withdraw\",\"args\":{\"vault\":\"$v\",\"token\":\"$t\",\"to\":\"$TO\",\"amount\":\"$MAXUINT\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}"
  else
    signed .signature "{\"op\":\"revoke\",\"index\":$i,\"expect\":\"$m\",\"params\":{\"factory\":\"$FACTORY\",\"chainId\":$CHAIN,\"vault\":\"$v\",\"nonce\":\"$n\",\"deadline\":\"$dl\"}}" \
      || { sign_fail "the agent revoke on $v"; return 1; }
    sig="$SV"
    body="{\"kind\":\"revoke\",\"args\":{\"vault\":\"$v\",\"deadline\":\"$dl\"},\"sig\":\"$sig\"}"
  fi
  if [ "$MODE" = self ]; then
    if [ "$kind" = withdraw ]; then
      # shellcheck disable=SC2086
      h="$("$CAST" send "$FACTORY" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$v" "$t" "$TO" "$MAXUINT" "$dl" "$sig" $SEND_ARGS --rpc-url "$RPC" --json | "$JQ" -r .transactionHash)"
    else
      # shellcheck disable=SC2086
      h="$("$CAST" send "$FACTORY" 'revokeBySig(address,uint256,bytes)' "$v" "$dl" "$sig" $SEND_ARGS --rpc-url "$RPC" --json | "$JQ" -r .transactionHash)"
    fi
    ok_receipt "$h" || { note "  STUCK: the $kind on $v${t:+ of $t} failed on chain (${h:-not sent}); the next steps still run"; STUCK=$((STUCK + 1)); FAILED=$((FAILED + 1)); return 1; }
  else
    id=""
    if res="$("$CURL" -sS --max-time 30 -X POST -H 'content-type: application/json' -d "$body" "$RELAYER/v1/relay" 2>/dev/null)"; then id="$(jget "$res" '.id // empty')"; fi
    [ -n "$id" ] || { note "  STUCK: the relayer did not accept it. Re-run with --self-submit --wallet ... (your wallet pays the gas). Step: $kind on $v${t:+ of $t}"; STUCK=$((STUCK + 1)); FAILED=$((FAILED + 1)); return 1; }
    tries=0; st=""; h=""
    while [ $tries -lt 90 ]; do
      st=""; rc=0; READ_TRIES=1 READ_TIMEOUT=10 api "$RELAYER/v1/relay/$id" || rc=$?
      [ "$rc" != 0 ] || st="$(jget "$AV" '.state + " " + (.txHash // "")')"
      case "$st" in mined*) h="${st#mined }"; break ;; failed*) note "  STUCK: the relayer reports failed for $id ($kind on $v${t:+ of $t}); re-run with --self-submit"; STUCK=$((STUCK + 1)); FAILED=$((FAILED + 1)); return 1 ;; esac
      tries=$((tries + 1)); sleep 2
    done
    [ -n "$h" ] || { note "  STUCK: the relayer did not mine $id in 3 minutes; re-run later or with --self-submit"; STUCK=$((STUCK + 1)); FAILED=$((FAILED + 1)); return 1; }
  fi
  note "  sent: $h"; DONE=$((DONE + 1))
}

vault_step() { # <index> <master> <vault> [since block]
  local i="$1" m="$2" v="$3" agent t bal rc=0
  note "  vault $v"
  rd_addr "$CAST" call "$v" 'policy()(address,uint64,uint64,uint64,uint16)' --rpc-url "$RPC" || rc=$?
  agent="$RV"
  if [ "$rc" != 0 ]; then unknown "the agent of vault $v (policy() failed at the RPC)"
  elif [ "$(lower "$agent")" != "$ZERO" ]; then
    plan "revoke agent $agent on $v"
    if [ "$EXECUTE" = 1 ]; then
      if [ "$MODE" = direct ]; then master_tx "$i" "$m" "$v" "$("$CAST" calldata 'revoke()')" || true; else bysig "$i" "$m" revoke "$v" || true; fi
    fi
  else note "  ok:   agent already revoked"; fi
  for t in $(received_tokens "$v" "${4:-}"); do
    case "$t" in u:*) candidate "$i" "$m" "$v" "${t#u:}"; continue ;; esac
    withdraw_token "$i" "$m" "$v" "$t"
  done
}

# candidate <index> <master> <holder> <token>: a Transfer-log-only candidate (anyone can emit such a log). Nothing is
# read here (r3-r3_web_exit-02): it is queued and read only after every vault, venue and master is done, once, with a
# short timeout, and at most UNLISTED_CAP per holder.
CANDS=""; CAND_HOLDER=""; CAND_N=0; UNLISTED_CAP=20
candidate() {
  if [ "$CAND_HOLDER" != "$3" ]; then CAND_HOLDER="$3"; CAND_N=0; fi
  CAND_N=$((CAND_N + 1))
  if [ "$CAND_N" -gt "$UNLISTED_CAP" ]; then
    [ "$CAND_N" != $((UNLISTED_CAP + 1)) ] || note "  unlisted: more than $UNLISTED_CAP unlisted candidates were sent to $3; the rest are not checked (name one with --token ADDR)"
    return 0
  fi
  CANDS="$CANDS $1,$2,$3,$4"
}

# unlisted_token <index> <master> <holder> <token>: listed with its balance; withdrawn only with --include-unlisted
unlisted_token() {
  held "$4" "$3" unlisted
  [ "$HELD" != 0 ] || return 0
  if [ "$UNLISTED" = 0 ]; then
    note "  unlisted: token $4 holds $HELD in $3; not withdrawn by default (anyone can send a token). Add --token $4 or --include-unlisted to withdraw it"
    return 0
  fi
  note "  unlisted: token $4 holds $HELD in $3; withdrawn now (--include-unlisted)"
  if [ "$3" = "$2" ]; then
    plan "move $HELD of unlisted token $4 from the master $2 to $TO"
    [ "$EXECUTE" = 1 ] || return 0
    master_tx "$1" "$2" "$4" "$("$CAST" calldata 'transfer(address,uint256)' "$TO" "$HELD")" < /dev/null || return 0
  else
    withdraw_token "$1" "$2" "$3" "$4" < /dev/null
  fi
}

# withdraw_token <index> <master> <vault> <token>: withdraw all of one token from a vault, then check it emptied
withdraw_token() {
  local i="$1" m="$2" v="$3" t="$4" bal
  held "$t" "$v"; bal="$HELD"
  [ "$bal" != 0 ] || return 0
  plan "withdraw all $bal of token $t from $v to $TO"
  [ "$EXECUTE" = 1 ] || return 0
  if [ "$MODE" = direct ]; then
    master_tx "$i" "$m" "$v" "$("$CAST" calldata 'withdraw(address,address,uint256)' "$t" "$TO" "$MAXUINT")" || return 0
  else bysig "$i" "$m" withdraw "$v" "$t" || return 0; fi
  # one token that will not empty (a junk contract, a fee-on-transfer token) is reported, and the exit goes on
  held "$t" "$v"
  [ "$HELD_ERR" = 1 ] || [ "$HELD" = 0 ] || { note "  STUCK: vault $v still holds $HELD of $t after the withdrawal; it may not be a real token. The other tokens are not held up"; STUCK=$((STUCK + 1)); FAILED=$((FAILED + 1)); }
}

recent() { # <state file> <max age s>: a venue withdrawal we already sent and that may still be processing
  [ -f "$1" ] || return 1
  [ $(( $(date +%s) - $(sed -n 1p "$1") )) -lt "$2" ]
}

# hl_read <master> <dex, "" = main>: HW = withdrawable, HAV = account value (both plain decimals) or status 1 (unknown).
# HIP-3 dexes keep their own margin, so each dex the product uses is read on its own (ER-1).
hl_read() {
  local m="$1" dex="$2" q rc=0
  q="{\"type\":\"clearinghouseState\",\"user\":\"$m\"${dex:+,\"dex\":\"$dex\"}}"
  HW=""; HAV=""; HL_WHY=""
  api "$HL_API/info" -X POST -H 'content-type: application/json' -d "$q" || rc=$?
  [ "$rc" = 0 ] || { HL_WHY="HTTP $API_CODE"; return 1; }
  HW="$(jget "$AV" '.withdrawable // empty')"; HAV="$(jget "$AV" '.marginSummary.accountValue // empty')"
  is_dec "$HW" && is_dec "$HAV" || { HL_WHY="no withdrawable or accountValue in the answer"; return 1; }
}
is_dec() { case "$1" in ''|*[!0-9.]*|*.*.*|.*) return 1 ;; *) return 0 ;; esac; }
# hl_margin_held <dex label> <withdrawable> <account value>: open positions hold margin that no withdrawal can move
hl_margin_held() {
  if [ "$(printf '%s > %s\n' "$3" "$2" | /usr/bin/bc)" = 1 ]; then
    note "  STUCK: hyperliquid $1 holds $(printf '%s - %s\n' "$3" "$2" | /usr/bin/bc) USDC in open positions (account value $3, withdrawable $2). Close them on Hyperliquid (the agent is revoked), then run again"
    STUCK=$((STUCK + 1))
  fi
}
hl_post() { # <signed body>: HL_RES = the answer; status 0 when it says ok
  HL_RES="(no answer)"
  if HL_RES="$("$CURL" -sS --max-time 30 -X POST -H 'content-type: application/json' -d "$1" "$HL_API/exchange" 2>&1)"; then :; fi
  [ "$(jget "$HL_RES" '.status // empty')" = ok ]
}
hl_step() { # Hyperliquid: every dex. xyz -> main by sendAsset (master-signed, to the master itself), then withdraw3 to --to
  local i="$1" m="$2" w units chain dex xw moved=0 pend=0
  chain=true; [ "$HL_TESTNET" = 0 ] || chain=false
  for dex in $HL_DEXES; do
    hl_read "$m" "$dex" || { unknown "the hyperliquid dex $dex of $m ($HL_WHY)"; continue; }
    xw="$HW"; hl_margin_held "dex $dex" "$HW" "$HAV"
    [ "$(dec_units "$xw" 6)" -gt 0 ] || { note "  ok:   hyperliquid dex $dex withdrawable $xw USDC"; continue; }
    plan "hyperliquid sendAsset of $xw USDC from dex $dex to the main dex (signed by master $m, to itself), for the withdraw3 below"
    if [ "$EXECUTE" = 1 ]; then
      signed .body "{\"op\":\"hlsend\",\"index\":$i,\"expect\":\"$m\",\"params\":{\"sourceDex\":\"$dex\",\"destinationDex\":\"\",\"amount\":\"$xw\",\"time\":\"$(date +%s)000\",\"mainnet\":$chain}}" \
        || { sign_fail "the hyperliquid move from dex $dex of $m"; continue; }
      if hl_post "$SV"; then note "  sent: hyperliquid moved $xw USDC from dex $dex to the main dex"; DONE=$((DONE + 1)); moved=1
      else note "  STUCK: hyperliquid refused the move from dex $dex: $HL_RES"; STUCK=$((STUCK + 1)); fi
    else pend="$(printf '%s + %s\n' "$pend" "$xw" | /usr/bin/bc)"; fi
  done
  hl_read "$m" "" || { unknown "the hyperliquid account of $m ($HL_WHY)"; return 0; }
  w="$HW"; [ "$moved" = 1 ] || hl_margin_held "main dex" "$HW" "$HAV"
  # dry run: what the planned moves will add to the main dex
  [ "$pend" = 0 ] || w="$(printf '%s + %s\n' "$w" "$pend" | /usr/bin/bc)"
  case "$w" in .*) w="0$w" ;; esac
  units="$(dec_units "$w" 6)"
  if [ "$units" -le 1000000 ]; then note "  ok:   hyperliquid withdrawable $w USDC (nothing above the 1 USDC fee)"; return 0; fi
  plan "hyperliquid withdraw3 of $w USDC to $TO (arrives on Arbitrum, minus the 1 USDC fee)"
  [ "$EXECUTE" = 1 ] || return 0
  signed .body "{\"op\":\"hl\",\"index\":$i,\"expect\":\"$m\",\"params\":{\"destination\":\"$TO\",\"amount\":\"$w\",\"time\":\"$(date +%s)000\",\"mainnet\":$chain}}" \
    || { sign_fail "the hyperliquid withdraw3 of $m"; return 0; }
  if hl_post "$SV"; then note "  sent: hyperliquid accepted the withdrawal"; DONE=$((DONE + 1))
  else note "  STUCK: hyperliquid answered: $HL_RES"; STUCK=$((STUCK + 1)); fi
}

arcus_step() { # Arcus: wallet-signed withdraw; Arcus pays only the master's own address, the sweep then moves it
  local i="$1" m="$2" a res fc units st body rc
  [ -n "$ARCUS_BRIDGE" ] || { note "  arcus: pass --arcus-bridge (BridgeVault from docs.arcus.xyz submit-withdrawal page)"; return 0; }
  for a in $ARCUS_ACCOUNTS; do
    rc=0; api "$ARCUS_API/v1/account?address=$m&accountIndex=$a" || rc=$?
    # the documented "never deposited" answer is HTTP 404 {"error":"no activity"}; anything else is unknown
    if [ "$rc" = 3 ] && [ "$API_CODE" = 404 ] && [ "$(jget "$AV" '.error // empty')" = "no activity" ]; then
      [ "$a" != 0 ] || note "  ok:   no arcus sub-account 0 for $m"; continue
    fi
    [ "$rc" = 0 ] || { unknown "arcus sub-account $a of $m (HTTP $API_CODE)"; continue; }
    fc="$(jget "$AV" '.freeCollateral // empty')"
    [ -n "$fc" ] || { unknown "arcus sub-account $a of $m (no freeCollateral in the answer)"; continue; }
    units="$(dec_units "$fc" 9)"
    [ "${#units}" -ge 10 ] || { [ "$a" != 0 ] || note "  ok:   arcus sub-account $a free collateral $fc (below the 1 USDG minimum)"; continue; }
    st="$OUT/$CHAIN/state/arcus-$(lower "$m")-$a"
    if recent "$st" 21600; then note "  wait: arcus sub-account $a withdrawal sent $(sed -n 2p "$st"), still processing"; WAITING=$((WAITING + 1)); continue; fi
    plan "arcus withdraw $fc USDG from sub-account $a to the master $m (close open positions first to free all of it)"
    [ "$EXECUTE" = 1 ] || continue
    signed .body "{\"op\":\"arcus\",\"index\":$i,\"expect\":\"$m\",\"params\":{\"chainId\":$ARCUS_CHAIN,\"bridgeVault\":\"$ARCUS_BRIDGE\",\"accountIndex\":$a,\"amount\":\"$units\",\"nonce\":\"$(date +%s)000000000\"}}" \
      || { sign_fail "the arcus withdrawal of sub-account $a"; continue; }
    body="$SV"
    res="(no answer)"
    if res="$("$CURL" -sS --max-time 30 -X POST -H 'content-type: application/json' -d "$body" "$ARCUS_API/v1/withdraw" 2>&1)"; then :; fi
    if [ -n "$(jget "$res" '.withdrawalId // empty')" ]; then
      printf '%s\n%s\n' "$(date +%s)" "$(date -u '+%Y-%m-%d %H:%M UTC') id $(printf '%s' "$res" | "$JQ" -r .withdrawalId)" > "$st"
      note "  sent: arcus withdrawal $(printf '%s' "$res" | "$JQ" -r .withdrawalId)"; DONE=$((DONE + 1))
    else note "  STUCK: arcus answered: $res"; STUCK=$((STUCK + 1)); fi
  done
}

lighter_step() { # Lighter RH: L1 withdraw request from the master (pays only the owner), then claim the pending balance
  local i="$1" m="$2" acct col units st rc=0 code
  api "$LIGHTER_API/api/v1/account?by=l1_address&value=$m" || rc=$?
  acct=""; code=""
  if [ "$rc" = 0 ] || [ "$rc" = 3 ]; then code="$(jget "$AV" '.code // empty')"; fi
  if [ "$code" = 21100 ]; then note "  ok:   no lighter account for $m" # the documented "account not found"
  elif [ "$rc" != 0 ]; then unknown "the lighter account of $m (HTTP $API_CODE)"
  else
    acct="$(jget "$AV" '.accounts[0].index // .accounts[0].account_index // empty')"
    col="$(jget "$AV" '.accounts[0].collateral // empty')"
    if [ -z "$acct" ] || [ -z "$col" ]; then unknown "the lighter account of $m (no account or collateral in the answer)"
    else
      units="$(dec_units "$col" 6)"
      st="$OUT/$CHAIN/state/lighter-$(lower "$m")"
      if [ "${#units}" -lt 7 ]; then note "  ok:   lighter account $acct collateral $col (below the 1 USDG minimum)"
      elif recent "$st" 86400 && ok_receipt "$(sed -n 3p "$st")"; then note "  wait: lighter withdrawal requested $(sed -n 2p "$st"), Lighter is processing it"; WAITING=$((WAITING + 1))
      else
        plan "lighter withdraw $col USDG from account $acct to the master $m (close open positions first)"
        if [ "$EXECUTE" = 1 ] && master_tx "$i" "$m" "$LIGHTER_CONTRACT" "$("$CAST" calldata 'withdraw(uint48,uint16,uint8,uint64)' "$acct" 3 0 "$units")"; then
          printf '%s\n%s\n%s\n' "$(date +%s)" "$(date -u '+%Y-%m-%d %H:%M UTC')" "$LAST_TX" > "$st"
        fi
      fi
    fi
  fi
  rc=0; rd_uint "$CAST" codesize "$LIGHTER_CONTRACT" --rpc-url "$RPC" || rc=$?
  if [ "$rc" != 0 ]; then unknown "the Lighter contract $LIGHTER_CONTRACT"; return 0; fi
  if [ "$RV" = 0 ]; then note "  ok:   no Lighter contract on chain $CHAIN, so no pending balance"; return 0; fi
  rc=0; rd_uint "$CAST" call "$LIGHTER_CONTRACT" 'getPendingBalance(address,uint16)(uint128)' "$m" 3 --rpc-url "$RPC" || rc=$?
  if [ "$rc" != 0 ]; then unknown "the Lighter pending balance of $m (getPendingBalance failed at the RPC)"; return 0; fi
  if [ "$RV" != 0 ]; then
    plan "claim $RV USDG units Lighter has ready for $m"
    [ "$EXECUTE" = 1 ] && master_tx "$i" "$m" "$LIGHTER_CONTRACT" "$("$CAST" calldata 'withdrawPendingBalance(address,uint16,uint128)' "$m" 3 "$RV")" || true
  fi
}

sweep_step() { # <index> <master> [since]: whatever the master itself holds (venue payouts land here) goes to --to
  local i="$1" m="$2" t bal
  for t in $(received_tokens "$m" "${3:-}"); do
    case "$t" in u:*) candidate "$i" "$m" "$m" "${t#u:}"; continue ;; esac
    held "$t" "$m"; bal="$HELD"
    [ "$bal" != 0 ] || continue
    plan "move $bal of token $t from the master $m to $TO"
    [ "$EXECUTE" = 1 ] || continue
    master_tx "$i" "$m" "$t" "$("$CAST" calldata 'transfer(address,uint256)' "$TO" "$bal")" || continue
  done
}

LAST_TX=""
set -- $INDEXES
for m in $MASTERS; do
  i="$1"; shift
  note ""
  note "master $i: $m"
  if [ -n "$VAULTS" ]; then
    vs=""; vu=0; for v in $VAULTS; do
      rc=0; rd_addr "$CAST" call "$FACTORY" 'ownerOf(address)(address)' "$v" --rpc-url "$RPC" || rc=$?
      if [ "$rc" != 0 ]; then unknown "whether $v is a vault of master $m (ownerOf failed at the RPC)"; vu=1
      elif [ "$(lower "$RV")" = "$(lower "$m")" ]; then vs="$vs $v"
      else note "  skip: $v is not a vault of this master"; fi
    done
  else
    vu=0; vs="$(rpc_logs "$FROM_BLOCK" "$LATEST" "[\"$T_OPENED\",null,\"$(pad32 "$m")\"]" "$FACTORY" | "$JQ" -r '.topics[1] + " " + (.blockNumber)' | sed 's/^0x000000000000000000000000/0x/' | sort -u)"
  fi
  [ -n "$vs" ] || [ "$vu" = 1 ] || note "  ok:   no vaults"
  # vs holds "vault [openedAtBlockHex]" lines; tokens sent to a vault are looked for from ~1 day before it opened
  first=""
  while read -r v ob; do
    [ -n "$v" ] || continue
    since=""
    if [ -n "${ob:-}" ]; then
      since=$(( $("$CAST" to-dec "$ob") - 200000 )); [ "$since" -ge 0 ] || since=0
      if [ -z "$first" ] || [ "$since" -lt "$first" ]; then first="$since"; fi
    fi
    vault_step "$i" "$m" "$("$CAST" to-check-sum-address "$v")" "$since" < /dev/null
  done <<EOF
$(if [ -n "$VAULTS" ]; then printf '%s\n' $vs; else printf '%s\n' "$vs"; fi)
EOF
  if [ "$VENUES" = 1 ]; then hl_step "$i" "$m"; arcus_step "$i" "$m"; lighter_step "$i" "$m"; fi
  sweep_step "$i" "$m" "$first"
done

# the unlisted candidates, only now that every vault, venue and master is done (r3-r3_web_exit-02)
for d in $CANDS; do
  di="${d%%,*}"; d="${d#*,}"; dm="${d%%,*}"; d="${d#*,}"; dh="${d%%,*}"; dt="${d#*,}"
  unlisted_token "$di" "$dm" "$dh" "$dt"
done

note ""
# r2-r2_web_exit-01: a read that failed anywhere in the run (a token, or a log query in a subshell) means this run
# cannot know it is complete: say what could not be checked, never "nothing left", and exit non-zero.
LOGERR=0; [ ! -s "$RPC_ERR_FILE" ] || LOGERR="$(wc -l < "$RPC_ERR_FILE" | tr -d ' ')"
if [ "$LOGERR" != 0 ]; then UNKNOWN=$((UNKNOWN + 1)); UNKNOWN_LIST="$UNKNOWN_LIST
$LOGERR log queries (vaults or tokens may be missing from this run)"; fi
if [ "$UNKNOWN" != 0 ]; then
  printf '%s\n' "$UNKNOWN_LIST" | while IFS= read -r x; do if [ -n "$x" ]; then note "could not check $x, run again"; fi; done
fi
if [ "$SIGNFAIL" != 0 ]; then
  printf '%s\n' "$SIGNFAIL_LIST" | while IFS= read -r x; do if [ -n "$x" ]; then note "could not sign $x, run again"; fi; done
fi
# "nothing left" only when every read was a definite answer, every signature was made, and nothing is planned,
# waiting or stuck
if [ "$PLANNED" = 0 ] && [ "$WAITING" = 0 ] && [ "$STUCK" = 0 ] && [ "$UNKNOWN" = 0 ] && [ "$SIGNFAIL" = 0 ]; then
  note "nothing left$([ "$VENUES" = 1 ] || echo " on chain $CHAIN (add --venues to check Hyperliquid, Arcus and Lighter)")"
elif [ "$EXECUTE" = 1 ]; then
  note "done: $DONE sent, $WAITING still processing at a venue, $STUCK need you (see STUCK lines). Run again to check."
else
  note "dry run: $PLANNED to do, $WAITING processing, $STUCK need you. Add --execute and a way to send (see --help) to do it."
fi
note "summary saved: $SUMMARY"
[ "$UNKNOWN" = 0 ] && [ "$SIGNFAIL" = 0 ] || exit 2
[ "$FAILED" = 0 ] || exit 1
