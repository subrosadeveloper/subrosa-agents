#!/bin/bash
# Builds the Safe batch that queues listings: queueAsset / queueAdapter / queueVenue on the registry, plus openBook
# on ReceiptBoard. It reads the chain first and leaves out anything already listed (same config) or already pending.
# A listed asset whose on-chain config differs from the file is REPORTED, never re-queued.
#   /bin/bash scripts/deploy/queue-listings.sh <chainId> <rpcUrl>
# Sends nothing: the Safe signers sign and execute the batch (docs/runbooks/deploy.md). Safe to re-run.
# Never queued by this script, whatever the listings file says: ArcusGateway (D29).
# Any chain read that fails or comes back empty stops the run (an RPC error never reads as "pending"). A pending asset
# whose queued config differs from the file is REFUSED (the run fails: cancel it through the Safe first, or
# apply-listings would apply it); an open receipt book whose reporter, attestation or rotation delay differ is reported.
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
[ -f "$DEPLOY_DIR/$CHAIN.json" ] || die "no deployments/$CHAIN.json: run deploy.sh first"
REG="$(deployed_addr "$CHAIN" AgentRegistry)"
BOARD="$(deployed_addr "$CHAIN" ReceiptBoard)"
[ -n "$REG" ] && [ "$("$CAST" codesize "$REG" --rpc-url "$RPC")" != "0" ] || die "AgentRegistry not live on chain $CHAIN"
SAFE="$("$CAST" call "$REG" "owner()(address)" --rpc-url "$RPC")"
[ "$(lower "$SAFE")" = "$(lower "$(jget "$CFG" .safe)")" ] || die "registry owner $SAFE is not config.safe"
say "registry $REG, owner (Safe) $SAFE"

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

# ── assets ──
na="$("$JQ" '.assets | length' "$L")"
i=0
while [ "$i" -lt "$na" ]; do
  A=".assets[$i]"
  sym="$(jget "$L" "$A.symbol")"
  tok="$(resolve "$CHAIN" "$(jget "$L" "$A.token")")"
  fixed="$(b "$("$JQ" -r "$A.fixedUsd" "$L")")"
  stock="$(b "$("$JQ" -r "$A.isStock" "$L")")"
  mult="$(b "$("$JQ" -r "$A.multiplierEmbedded" "$L")")"
  dec="$("$JQ" -r "$A.decimals" "$L")"
  stale="$("$JQ" -r "$A.maxStale" "$L")"
  guard="$("$JQ" -r "$A.actionGuard" "$L")"
  feed="$(resolve "$CHAIN" "$(jget "$L" "$A.feed")")"
  [ -n "$feed" ] || feed="$ZERO"
  vby="$(jget "$L" "$A.verifiedBy")"
  [ "$(lower "$tok")" != "$ZERO" ] || die "asset $sym: token is zero"
  if [ "$CHAIN" = "4663" ] && [ "$stock" = "true" ] && [ -z "$vby" ]; then
    die "asset $sym: verifiedBy is empty; confirm multiplierEmbedded on the token's Chainlink feed page first"
  fi
  got="$(cnum "$tok" "decimals()(uint8)" --rpc-url "$RPC")" || die "asset $sym: decimals() failed at $tok"
  [ "$got" = "$dec" ] || die "asset $sym: decimals on chain $got, file says $dec"
  if [ "$fixed" = "false" ]; then
    desc="$("$CAST" call "$feed" "description()(string)" --rpc-url "$RPC")" || die "asset $sym: feed $feed has no description()"
    fdec="$(cnum "$feed" "decimals()(uint8)" --rpc-url "$RPC")"
    case "$desc" in
      *"$sym / USD"*) ;;
      *) die "asset $sym: feed $feed describes $desc, not $sym / USD" ;;
    esac
    [ "$fdec" = "8" ] || die "asset $sym: feed decimals $fdec, not 8"
  fi
  want="(true,$fixed,$stock,$mult,$dec,$stale,$guard,$(lower "$feed"))"
  cur="$("$CAST" call "$REG" "asset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address))" "$tok" --rpc-url "$RPC" | norm)" || die "asset $sym: asset() read failed"
  need "asset $sym: asset()" "$cur"
  praw="$("$CAST" call "$REG" "pendingAsset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address),uint64)" "$tok" --rpc-url "$RPC")" || die "asset $sym: pendingAsset() read failed"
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
      else add "$REG" "$("$CAST" calldata "queueAsset(address,(bool,bool,bool,bool,uint8,uint32,uint32,address))" "$tok" "$want")" "queueAsset $sym $tok"; fi ;;
  esac
  i=$((i + 1))
done

# ── weekly closed window for Stock Tokens (optional: .stockSession in the listings file) ──
cs="$("$JQ" -r '.stockSession.closeStart // empty' "$L")"; ce="$("$JQ" -r '.stockSession.closeEnd // empty' "$L")"
if [ -n "$cs" ] && [ -n "$ce" ]; then
  curS="$(cnum "$REG" "stockCloseStart()(uint32)" --rpc-url "$RPC")"; curE="$(cnum "$REG" "stockCloseEnd()(uint32)" --rpc-url "$RPC")"
  pendS="$(cnum "$REG" "pendingStockSessionEta()(uint64)" --rpc-url "$RPC")"
  if [ "$curS" = "$cs" ] && [ "$curE" = "$ce" ]; then say "skip stock session: set, same window"; skipped=$((skipped + 1))
  elif [ "$pendS" != "0" ]; then say "skip stock session: pending, eta $(utc "$pendS")"; skipped=$((skipped + 1))
  else add "$REG" "$("$CAST" calldata "queueStockSession(uint32,uint32)" "$cs" "$ce")" "queueStockSession $cs $ce"; fi
fi

# ── adapters and venues ──
queue_role() { # <kind adapters|venues> <isFn> <pendingFn> <queueFn>
  local kind="$1" isfn="$2" pfn="$3" qfn="$4" cnt j name addr proof on eta
  cnt="$("$JQ" ".$kind | length" "$L")"
  j=0
  while [ "$j" -lt "$cnt" ]; do
    name="$(jget "$L" ".$kind[$j].name")"
    [ "$name" != "ArcusGateway" ] || die "ArcusGateway is never queued by a script (D29: crediting unproven); remove it from listings/$CHAIN.json"
    addr="$(deployed_addr "$CHAIN" "$name")"
    [ -n "$addr" ] || die "$name is not in deployments/$CHAIN.json"
    if [ "$kind" = "adapters" ] && [ "$CHAIN" = "4663" ]; then
      proof="$(jget "$L" ".$kind[$j].forkProof")"
      [ -n "$proof" ] || die "adapter $name refused: forkProof is empty (no fork test on a real quote yet)"
    fi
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
queue_role venues isVenue pendingVenue queueVenue

# ── receipt book (opened by the Safe; its admin is the Safe) ──
rep="$(jget "$L" .book.reporter)"
if [ -z "$rep" ]; then
  say "skip book: reporter not set in listings/$CHAIN.json (owner item)"
else
  salt="$("$CAST" keccak "$(jget "$L" .book.salt)")"
  att="$(jget "$L" .book.attestation)"
  [ -n "$att" ] || die "book: attestation is empty"
  case "$att" in 0x*) ;; *) att="0x$att" ;; esac # stored without 0x: the public guard flags 0x + 64 hex
  rot="$(jget "$L" .book.rotationDelay)"
  id="$("$CAST" call "$BOARD" "bookId(address,bytes32)(bytes32)" "$SAFE" "$salt" --rpc-url "$RPC")" || die "book: bookId() read failed"
  braw="$("$CAST" call "$BOARD" "books(bytes32)(address,address,bytes32,uint64,uint64)" "$id" --rpc-url "$RPC")" || die "book: books() read failed"
  admin="$(printf '%s\n' "$braw" | sed -n 1p)"; brep="$(printf '%s\n' "$braw" | sed -n 2p)"
  batt="$(printf '%s\n' "$braw" | sed -n 3p)"; brot="$(printf '%s\n' "$braw" | sed -n 5p | awk '{print $1}')"
  need "book: books()" "$admin"
  if [ "$(lower "$admin")" != "$ZERO" ]; then
    bd=""
    [ "$(lower "$brep")" = "$(lower "$rep")" ] || bd="$bd reporter $brep (file $rep);"
    [ "$(lower "$batt")" = "$(lower "$att")" ] || bd="$bd attestation $batt (file $att);"
    [ "$brot" = "$rot" ] || bd="$bd rotationDelay $brot (file $rot);"
    if [ -z "$bd" ]; then say "skip book: open, same reporter, attestation and rotation delay"; skipped=$((skipped + 1))
    else say "DIFFERS book:$bd change it with queueRotation through the Safe"; differs=$((differs + 1)); fi
  else add "$BOARD" "$("$CAST" calldata "openBook(bytes32,address,bytes32,uint64)" "$salt" "$rep" "$att" "$rot")" "openBook $(jget "$L" .book.salt)"; fi
fi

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
