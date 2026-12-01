#!/bin/bash
# Reads the receipt books the Safe opened (queue-listings.sh batch) and writes the statements service's book keys:
# STATEMENTS_BOOK_ID / STATEMENTS_BOOK_OPENED (the daily book, listings `book`) and STATEMENTS_WEEKLY_BOOK_ID /
# STATEMENTS_WEEKLY_BOOK_OPENED (the Plus weekly book, listings `weeklyBook`). The id is ReceiptBoard.bookId(Safe,
# keccak(salt)); the opened day is the UTC day of the block that holds its BookOpened event. A book that is not open
# yet is left out (the weekly job stays off until it is), so this is safe to run before and after the Safe executes.
#   /bin/bash app/scripts/deploy/book-env.sh <chainId> <rpcUrl>
# Writes app/deployments/<chainId>.books.env (no secret in it: two public ids and two dates). Sends nothing.
set -eu
set -o pipefail
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -eq 2 ] || die "usage: book-env.sh <chainId> <rpcUrl>"
CHAIN="$1"; RPC="$2"
need_tools
need() { [ -n "$2" ] || die "$1: the chain read failed or returned nothing (RPC $RPC); nothing written"; }
check_chain "$CHAIN" "$RPC"
L="$LISTINGS_DIR/$CHAIN.json"
[ -f "$L" ] || die "no listings file $L"
[ -f "$DEPLOY_DIR/$CHAIN.json" ] || die "no deployments/$CHAIN.json: run deploy.sh first"
BOARD="$(deployed_addr "$CHAIN" ReceiptBoard)"
REG="$(deployed_addr "$CHAIN" AgentRegistry)"
SAFE="$("$CAST" call "$REG" "owner()(address)" --rpc-url "$RPC")" || die "registry owner() read failed"
FROM="$("$JQ" -r '.blocks.ReceiptBoard // 0' "$DEPLOY_DIR/$CHAIN.json")"
OUT="$DEPLOY_DIR/$CHAIN.books.env"
mkdir -p "$DEPLOY_DIR"
TMP="$OUT.tmp.$$"
: > "$TMP"
TOPIC="$("$CAST" keccak "BookOpened(bytes32,address,address,bytes32,uint64)")"

book_env() { # $1 listings key, $2 env prefix
  s="$(jget "$L" ".$1.salt")"
  [ -n "$s" ] || { say "skip $1: no salt in listings/$CHAIN.json"; return 0; }
  id="$("$CAST" call "$BOARD" "bookId(address,bytes32)(bytes32)" "$SAFE" "$("$CAST" keccak "$s")" --rpc-url "$RPC")" || die "$1: bookId() read failed"
  admin="$("$CAST" call "$BOARD" "books(bytes32)(address,address,bytes32,uint64,uint64)" "$id" --rpc-url "$RPC" | sed -n 1p)" || die "$1: books() read failed"
  need "$1: books()" "$admin"
  if [ "$(lower "$admin")" = "$ZERO" ]; then say "skip $1: not open yet (the Safe batch opens it)"; return 0; fi
  bn="$("$CAST" logs --from-block "$FROM" --to-block latest --address "$BOARD" "$TOPIC" "$id" --rpc-url "$RPC" --json | "$JQ" -r '.[0].blockNumber // empty')" || die "$1: BookOpened log read failed"
  [ -n "$bn" ] || die "$1: open on chain but no BookOpened log from block $FROM"
  ts="$("$CAST" block "$(printf '%d' "$bn")" --field timestamp --rpc-url "$RPC")" || die "$1: block read failed"
  day="$(date -u -r "$ts" +%F 2>/dev/null || date -u -d "@$ts" +%F)"
  printf '%s_ID=%s\n%s_OPENED=%s\n' "$2" "$id" "$2" "$day" >> "$TMP"
  say "$1: id $id opened $day"
}
book_env book STATEMENTS_BOOK
book_env weeklyBook STATEMENTS_WEEKLY_BOOK
mv "$TMP" "$OUT"
say "wrote $OUT ($(wc -l < "$OUT" | tr -d ' ') lines)"
