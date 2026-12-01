#!/bin/bash
# Builds the Safe batch that queues listings: queueAsset / queueAdapter on the registry, plus openBook
# on ReceiptBoard. It reads the chain first and leaves out anything already listed (same config) or already pending.
# A listed asset whose on-chain config differs from the file is REPORTED, never re-queued.
#   /bin/bash app/scripts/deploy/queue-listings.sh <chainId> <rpcUrl>
# Sends nothing: the Safe signers sign and execute the batch (docs/runbooks/deploy.md). Safe to re-run.
# Any chain read that fails or comes back empty stops the run (an RPC error never reads as "pending"). A pending asset
# whose queued config differs from the file is REFUSED (the run fails: cancel it through the Safe first, or
# apply-listings would apply it); an open receipt book whose reporter, attestation or rotation delay differ is reported.
# Gates that are checked, not taken on trust:
#   - the token's symbol() and decimals() equal the listing's symbol and decimals; on 99901/99801 the W1 USDC is the
#     configured address (config usdc, or the deployed MockUSDC stand-in on 99801), never just a token named USDC;
#   - a fixed-price asset (USDC) names no price source; any other asset names a source that has code and prices the
#     token now (priceUsd18(token) answers a positive number), so a dead or wrong source is never queued;
#   - on 99901 a priced asset's verifiedBy reads "<who> <YYYY-MM-DD> <https link to the price feed page checked>" (the
#     date not in the future), and an adapter's forkProof names a forge test, "<file under contracts/test>:<test name>",
#     that exists and is run here against the chain; it must pass (a skipped test is not a pass). Against a local
#     anvil the run happens only with SUBROSA_FORK_PROOF=run (a plain local chain has no pools to trade on).
# W1 on Elysium lists USDC only (D45: no oracle on the chain yet), so the price-source gates matter from W2 on, and no
# adapter is queued on 99901/99801 (refused after its forkProof gate, so both rules stay tested). The registry has no venue list (D48: the vault routes no margin), so a listings
# file that still names venues is refused.
set -eu
set -o pipefail
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -eq 2 ] || die "usage: queue-listings.sh <chainId> <rpcUrl>"
CHAIN="$1"; RPC="$2"
need_tools
check_chain "$CHAIN" "$RPC"
L="$LISTINGS_DIR/$CHAIN.json"
CFG="$CONFIG_DIR/$CHAIN.json"
[ -f "$L" ] || die "no listings file $L"
[ "$("$JQ" 'has("venues")' "$L")" = "false" ] || die "listings/$CHAIN.json names venues: the registry has no venue list (D48), remove the key"
# Receipt books (rehearsal 2026-12-01): on 99901 the file names both books, the daily `book` and the Plus weekly
# `weeklyBook`, each with salt, reporter, attestation and rotationDelay. Their reporters are filled together at launch
# (one Safe batch opens both), so a file with one filled and one empty is refused: one book never opens alone. On every
# chain a book's rotationDelay is whole seconds within ReceiptBoard's 1 to 30 day range (else the Safe call reverts).
if [ "$CHAIN" = "99901" ]; then
  for k in book weeklyBook; do
    [ "$("$JQ" --arg k "$k" 'has($k)' "$L")" = "true" ] || die "listings/$CHAIN.json has no $k stanza (salt, reporter, attestation, rotationDelay; reporter and attestation empty until launch)"
  done
  e1=0; e2=0
  [ -n "$(jget "$L" .book.reporter)" ] || e1=1
  [ -n "$(jget "$L" .weeklyBook.reporter)" ] || e2=1
  [ "$e1" = "$e2" ] || die "listings/$CHAIN.json: fill book.reporter and weeklyBook.reporter together (one is empty), so the Safe batch opens both books"
fi
for k in book weeklyBook; do
  [ "$("$JQ" --arg k "$k" 'has($k)' "$L")" = "true" ] || continue
  [ -n "$(jget "$L" ".$k.salt")" ] || die "listings/$CHAIN.json: $k.salt is empty"
  r="$(jget "$L" ".$k.rotationDelay")"
  case "$r" in ''|*[!0-9]*) die "listings/$CHAIN.json: $k.rotationDelay is not a whole number of seconds" ;; esac
  [ "$r" -ge 86400 ] && [ "$r" -le 2592000 ] || die "listings/$CHAIN.json: $k.rotationDelay $r is outside ReceiptBoard's 86400 to 2592000 s"
done
[ -f "$DEPLOY_DIR/$CHAIN.json" ] || die "no deployments/$CHAIN.json: run deploy.sh first"
REG="$(deployed_addr "$CHAIN" AgentRegistry)"
BOARD="$(deployed_addr "$CHAIN" ReceiptBoard)"
[ -n "$REG" ] && [ "$("$CAST" codesize "$REG" --rpc-url "$RPC")" != "0" ] || die "AgentRegistry not live on chain $CHAIN"
SAFE="$("$CAST" call "$REG" "owner()(address)" --rpc-url "$RPC")"
[ "$(lower "$SAFE")" = "$(lower "$(jget "$CFG" .safe)")" ] || die "registry owner $SAFE is not config.safe"
say "registry $REG, owner (Safe) $SAFE"
# W1 USDC on Elysium: config.usdc (the bridged token), or the deployed MockUSDC stand-in on 99801 (testnetUsdc)
W1_USDC=""
case "$CHAIN" in 99901|99801)
  W1_USDC="$(jget "$CFG" .usdc)"
  if [ -z "$W1_USDC" ] || [ "$(lower "$W1_USDC")" = "$ZERO" ]; then W1_USDC="$(deployed_addr "$CHAIN" MockUSDC)"; fi
  [ -n "$W1_USDC" ] || die "config/$CHAIN.json names no usdc and no MockUSDC is deployed: nothing to list in W1" ;;
esac

NOW="$("$CAST" block latest -f timestamp --rpc-url "$RPC")"
OUTD="$OUT_DIR/$CHAIN"
mkdir -p "$OUTD"
CALLS="$OUTD/queue-calls.txt"
TMP="$OUTD/.queue-calls.$$"
: > "$TMP"
rm -f "$OUTD/queue-batch.json" "$CALLS" # a run that stops never leaves an older batch behind to be signed
n=0; differs=0; skipped=0
add() { printf '%s %s %s\n' "$1" "$2" "$3" >> "$TMP"; n=$((n + 1)); say "queue $3"; }
b() { [ "$1" = "true" ] && echo true || echo false; }
refused=0
# need <what> <value>: stop when a chain read came back empty
need() { [ -n "$2" ] || die "$1: the chain read failed or returned nothing (RPC $RPC); nothing written"; }
norm() { sed 's/ \[[^]]*\]//g' | tr -d ' ' | tr 'A-F' 'a-f'; }

unq() { sed 's/^"//; s/"$//'; }
TODAY="$(date -u +%Y-%m-%d)"
# verified_by_ok <value>: "<who> <YYYY-MM-DD> <https url>", date not after today (UTC)
verified_by_ok() {
  local d
  printf '%s\n' "$1" | grep -Eq '^[A-Za-z0-9._-]+ 20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]) https://[^ ]+$' || return 1
  d="$(printf '%s' "$1" | awk '{print $2}')"
  [ ! "$d" \> "$TODAY" ]
}
# fork_proof <adapter> <proof>: the proof names an existing forge test; when run, it must pass against this chain
fork_proof() {
  local name="$1" proof="$2" path fn log
  case "$proof" in
    contracts/test/*.t.sol:test*) ;;
    *) die "adapter $name refused: forkProof '$proof' is not <file under contracts/test>:<test name>" ;;
  esac
  path="${proof%%:*}"; fn="${proof#*:}"
  case "$path$fn" in *..*|*[!A-Za-z0-9_./-]*) die "adapter $name refused: forkProof '$proof' has characters outside a path and a test name" ;; esac
  [ -f "$ROOT/$path" ] || die "adapter $name refused: forkProof file $path does not exist"
  grep -Eq "function $fn\(" "$ROOT/$path" || die "adapter $name refused: $path has no test named $fn"
  if is_local_rpc "$RPC" && [ "${SUBROSA_FORK_PROOF:-}" != "run" ]; then say "fork proof $name: $fn exists (not run against a local chain)"; return 0; fi
  log="$OUTD/fork-proof-$name.log"
  ( cd "$CONTRACTS" && ELYSIUM_RPC_URL="$RPC" "$FORGE" test --match-path "${path#contracts/}" --match-test "^$fn\\(" ) > "$log" 2>&1 || true
  grep -q "^\[PASS\] $fn(" "$log" || die "adapter $name refused: fork proof $fn did not pass against this chain (log: $log)"
  say "fork proof $name: $fn passed against this chain"
}

# ── assets ──
na="$("$JQ" '.assets | length' "$L")"
i=0
while [ "$i" -lt "$na" ]; do
  A=".assets[$i]"
  sym="$(jget "$L" "$A.symbol")"
  tok="$(resolve "$CHAIN" "$(jget "$L" "$A.token")")"
  fixed="$(b "$("$JQ" -r "$A.fixedUsd" "$L")")"
  dec="$("$JQ" -r "$A.decimals" "$L")"
  src="$(resolve "$CHAIN" "$(jget "$L" "$A.source")")"
  [ -n "$src" ] || src="$ZERO"
  vby="$(jget "$L" "$A.verifiedBy")"
  [ "$(lower "$tok")" != "$ZERO" ] || die "asset $sym: token is zero"
  if [ "$CHAIN" = "99901" ] && [ "$fixed" = "false" ]; then
    [ -n "$vby" ] || die "asset $sym: verifiedBy is empty; check the price feed behind the source first"
    verified_by_ok "$vby" || die "asset $sym: verifiedBy must read '<who> <YYYY-MM-DD> <https link to the feed page>' with a date up to today, not '$vby'"
  fi
  tsym="$("$CAST" call "$tok" "symbol()(string)" --rpc-url "$RPC" | unq)" || die "asset $sym: symbol() failed at $tok"
  [ "$tsym" = "$sym" ] || die "asset $sym: the token at $tok calls itself '$tsym'"
  # W1 (D45): on Elysium only USDC at 6 decimals and a fixed 1 USD may be listed; fixed 1 USD is for USDC alone
  case "$CHAIN" in 99901|99801)
    [ "$sym" = "USDC" ] && [ "$fixed" = "true" ] && [ "$dec" = "6" ] || die "asset $sym: W1 on Elysium lists only USDC, fixedUsd, 6 decimals"
    # the address, not the symbol: any token can call itself USDC
    [ "$(lower "$tok")" = "$(lower "$W1_USDC")" ] || die "asset $sym: token $tok is not the configured USDC $W1_USDC (config/$CHAIN.json usdc)" ;;
  esac
  if [ "$fixed" = "true" ] && [ "$CHAIN" != "31337" ]; then
    [ "$sym" = "USDC" ] || die "asset $sym: fixedUsd is only for USDC"
  fi
  if [ "$fixed" = "true" ]; then
    [ "$(lower "$src")" = "$ZERO" ] || die "asset $sym: a fixed-price asset names no price source"
  else
    [ "$(lower "$src")" != "$ZERO" ] || die "asset $sym: a priced asset needs a price source"
    [ "$("$CAST" codesize "$src" --rpc-url "$RPC")" != "0" ] || die "asset $sym: price source $src has no code"
    px="$(cnum "$src" "priceUsd18(address)(uint256)" "$tok" --rpc-url "$RPC")" || die "asset $sym: source $src does not price $tok now"
    case "$px" in ""|0|*[!0-9]*) die "asset $sym: source $src answered '$px'" ;; esac
  fi
  got="$(cnum "$tok" "decimals()(uint8)" --rpc-url "$RPC")" || die "asset $sym: decimals() failed at $tok"
  [ "$got" = "$dec" ] || die "asset $sym: decimals on chain $got, file says $dec"
  want="(true,$fixed,$dec,$(lower "$src"))"
  cur="$("$CAST" call "$REG" "asset(address)((bool,bool,uint8,address))" "$tok" --rpc-url "$RPC" | norm)" || die "asset $sym: asset() read failed"
  need "asset $sym: asset()" "$cur"
  praw="$("$CAST" call "$REG" "pendingAsset(address)((bool,bool,uint8,address),uint64)" "$tok" --rpc-url "$RPC")" || die "asset $sym: pendingAsset() read failed"
  pend="$(printf '%s\n' "$praw" | tail -1 | awk '{print $1}')"; pcfg="$(printf '%s\n' "$praw" | head -1 | norm)"
  need "asset $sym: pendingAsset()" "$pend"
  case "$pend" in *[!0-9]*) die "asset $sym: pendingAsset() eta is not a number: $pend" ;; esac
  case "$cur" in
    "(true,"*)
      if [ "$cur" = "$want" ]; then say "skip asset $sym: listed, same config"; skipped=$((skipped + 1))
      else say "DIFFERS asset $sym: listed as $cur, file says $want; not queued (change it through the Safe by hand if intended)"; differs=$((differs + 1)); fi ;;
    *)
      if [ "$pend" != "0" ] && [ "$pcfg" != "$want" ]; then
        say "REFUSED asset $sym: pending as $pcfg, file says $want; cancel it through the Safe before it applies"; refused=$((refused + 1))
      elif [ "$pend" != "0" ]; then say "skip asset $sym: pending, eta $(utc "$pend") (same config as the file)"; skipped=$((skipped + 1))
      else add "$REG" "$("$CAST" calldata "queueAsset(address,(bool,bool,uint8,address))" "$tok" "$want")" "queueAsset $sym $tok"; fi ;;
  esac
  i=$((i + 1))
done

# ── adapters ──
queue_role() { # <kind adapters> <isFn> <pendingFn> <queueFn>
  local kind="$1" isfn="$2" pfn="$3" qfn="$4" cnt j name addr proof on eta
  cnt="$("$JQ" ".$kind | length" "$L")"
  j=0
  while [ "$j" -lt "$cnt" ]; do
    name="$(jget "$L" ".$kind[$j].name")"
    addr="$(deployed_addr "$CHAIN" "$name")"
    [ -n "$addr" ] || die "$name is not in deployments/$CHAIN.json"
    if [ "$kind" = "adapters" ] && [ "$CHAIN" = "99901" ]; then
      proof="$(jget "$L" ".$kind[$j].forkProof")"
      [ -n "$proof" ] || die "adapter $name refused: forkProof is empty (no fork test on a real quote yet)"
      fork_proof "$name" "$proof"
    fi
    case "$CHAIN" in 99901|99801) die "adapter $name refused: W1 on Elysium lists no adapter (D45: no oracle to bound a swap)" ;; esac
    on="$("$CAST" call "$REG" "$isfn(address)(bool)" "$addr" --rpc-url "$RPC")" || die "$name: $isfn() read failed"
    eta="$(cnum "$REG" "$pfn(address)(uint64)" "$addr" --rpc-url "$RPC")" || die "$name: $pfn() read failed"
    case "$on" in true|false) ;; *) die "$name: $isfn() returned '$on'" ;; esac
    case "$eta" in ""|*[!0-9]*) die "$name: $pfn() returned '$eta'" ;; esac
    if [ "$on" = "true" ]; then say "skip $name: listed"; skipped=$((skipped + 1))
    elif [ "$eta" != "0" ]; then say "skip $name: pending, eta $(utc "$eta")"; skipped=$((skipped + 1))
    else add "$REG" "$("$CAST" calldata "$qfn(address)" "$addr")" "$qfn $name $addr"; fi
    j=$((j + 1))
  done
}
queue_role adapters isAdapter pendingAdapter queueAdapter

# ── receipt books (opened by the Safe; its admin is the Safe): the daily statements book, then the Plus weekly
#    attestation book (D79: its own salt, same reporter; the statements service starts the weekly job from it) ──
queue_book() { # $1 = listings key (book | weeklyBook)
  k="$1"
  rep="$(jget "$L" ".$k.reporter")"
  if [ -z "$rep" ]; then say "skip $k: reporter not set in listings/$CHAIN.json (owner item)"; return 0; fi
  salt="$("$CAST" keccak "$(jget "$L" ".$k.salt")")"
  att="$(jget "$L" ".$k.attestation")"
  [ -n "$att" ] || die "$k: attestation is empty"
  case "$att" in 0x*) ;; *) att="0x$att" ;; esac # stored without 0x: the public guard flags 0x + 64 hex
  rot="$(jget "$L" ".$k.rotationDelay")"
  id="$("$CAST" call "$BOARD" "bookId(address,bytes32)(bytes32)" "$SAFE" "$salt" --rpc-url "$RPC")" || die "$k: bookId() read failed"
  braw="$("$CAST" call "$BOARD" "books(bytes32)(address,address,bytes32,uint64,uint64)" "$id" --rpc-url "$RPC")" || die "$k: books() read failed"
  admin="$(printf '%s\n' "$braw" | sed -n 1p)"; brep="$(printf '%s\n' "$braw" | sed -n 2p)"
  batt="$(printf '%s\n' "$braw" | sed -n 3p)"; brot="$(printf '%s\n' "$braw" | sed -n 5p | awk '{print $1}')"
  need "$k: books()" "$admin"
  if [ "$(lower "$admin")" != "$ZERO" ]; then
    bd=""
    [ "$(lower "$brep")" = "$(lower "$rep")" ] || bd="$bd reporter $brep (file $rep);"
    [ "$(lower "$batt")" = "$(lower "$att")" ] || bd="$bd attestation $batt (file $att);"
    [ "$brot" = "$rot" ] || bd="$bd rotationDelay $brot (file $rot);"
    if [ -z "$bd" ]; then say "skip $k: open, same reporter, attestation and rotation delay"; skipped=$((skipped + 1))
    else say "DIFFERS $k:$bd change it with queueRotation through the Safe"; differs=$((differs + 1)); fi
  else add "$BOARD" "$("$CAST" calldata "openBook(bytes32,address,bytes32,uint64)" "$salt" "$rep" "$att" "$rot")" "openBook $(jget "$L" ".$k.salt")"; fi
}
if [ -n "$(jget "$L" .weeklyBook.salt)" ] && [ "$(jget "$L" .weeklyBook.salt)" = "$(jget "$L" .book.salt)" ]; then die "weeklyBook: salt must differ from book.salt (its own book)"; fi
queue_book book
queue_book weeklyBook

if [ "$refused" -gt 0 ]; then
  rm -f "$TMP" "$OUTD/queue-batch.json" "$CALLS" # an older batch must not be signed by mistake
  die "$refused pending item(s) differ from listings/$CHAIN.json; no batch written (cancel them through the Safe first)"
fi

# ── write the batch: Safe Transaction Builder JSON + one "to data # what" line per call ──
BATCH="$OUTD/queue-batch.json"
if [ "$n" -eq 0 ]; then
  rm -f "$TMP" "$BATCH" "$CALLS"
  say "summary: $skipped skipped, $differs differ, 0 to queue"
  say "batch: nothing to queue"
  exit 0
fi
mv "$TMP" "$CALLS"
"$JQ" -Rn --arg chain "$CHAIN" --arg safe "$SAFE" --arg now "$NOW" '
  { version: "1.0", chainId: $chain, createdAt: (($now | tonumber) * 1000),
    meta: { name: "Subrosa listings queue", description: "queue*/openBook only; apply after the registry delay",
            createdFromSafeAddress: $safe },
    transactions: [ inputs | split(" ") | { to: .[0], value: "0", data: .[1], contractMethod: null, contractInputsValues: null } ] }
' < "$CALLS" > "$BATCH"
say "summary: $skipped skipped, $differs differ, $n to queue"
say "batch: $n calls -> $BATCH (calls also in $CALLS)"
