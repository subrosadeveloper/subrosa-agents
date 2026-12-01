#!/bin/bash
# Rehearsal 2026-12-01 finding 1: the committed 99901 and 99801 listings name the daily `book` (salt
# subrosa-receipts-v1, reporter and attestation empty until launch); on 99901 queue-listings needs both `book` and
# `weeklyBook`, refuses one reporter filled without the other, and refuses a rotationDelay outside 1 to 30 days. These
# file checks run before any chain read, so a plain local chain answering 99901 is enough (the fork rehearsal,
# fork_flow.sh, opens both books on a real fork).
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
for c in 99901 99801; do
  f="$CONTRACTS/script/listings/$c.json"
  [ "$(jget "$f" .book.salt)" = "subrosa-receipts-v1" ] || fail "listings/$c.json: book.salt"
  [ -z "$(jget "$f" .book.reporter)" ] && [ -z "$(jget "$f" .book.attestation)" ] || fail "listings/$c.json: book reporter/attestation must stay empty until launch"
  [ "$(jget "$f" .book.salt)" != "$(jget "$f" .weeklyBook.salt)" ] || fail "listings/$c.json: book and weeklyBook share a salt"
done
[ "$(jget "$CONTRACTS/script/listings/99901.json" .book.rotationDelay)" = "172800" ] || fail "99901 book.rotationDelay is not 2 days (spec)"
[ "$(jget "$CONTRACTS/script/listings/99901.json" .weeklyBook.salt)" = "subrosa-weekly-v1" ] || fail "99901 weeklyBook.salt"
ok "committed listings: 99901 and 99801 name the daily book (subrosa-receipts-v1, empty until launch); 99901 also weeklyBook"

start_anvil 99901
use_test_config
L="$LISTINGS_DIR/99901.json"
cp "$L" "$WORK/orig.json"
q() { /bin/bash "$D_DIR/queue-listings.sh" 99901 "$RPC" > "$WORK/q" 2>&1; }
# expect_stop <label> <text>
expect_stop() {
  if q; then fail "$1: accepted"; fi
  grep -q "$2" "$WORK/q" || fail "$1: wrong stop: $(grep STOP "$WORK/q")"
  [ ! -f "$OUT_DIR/99901/queue-batch.json" ] || fail "$1: a batch was written"
  ok "$1: $(grep STOP "$WORK/q" | cut -c1-120)"
  cp "$WORK/orig.json" "$L"
}
expect_stop "committed file passes the book checks (stops later, nothing deployed)" "no deployments/99901.json"
jedit "$L" 'del(.book)'; expect_stop "no book stanza" "has no book stanza"
jedit "$L" 'del(.weeklyBook)'; expect_stop "no weeklyBook stanza" "has no weeklyBook stanza"
jedit "$L" '.book.reporter = "0x000000000000000000000000000000000000bEEF"'; expect_stop "book reporter without weeklyBook" "fill book.reporter and weeklyBook.reporter together"
jedit "$L" '.weeklyBook.reporter = "0x000000000000000000000000000000000000bEEF"'; expect_stop "weeklyBook reporter without book" "fill book.reporter and weeklyBook.reporter together"
jedit "$L" '.book.rotationDelay = 3600'; expect_stop "rotationDelay under a day" "book.rotationDelay 3600 is outside"
jedit "$L" '.weeklyBook.rotationDelay = "2d"'; expect_stop "rotationDelay not a number" "weeklyBook.rotationDelay is not a whole number"
jedit "$L" '.book.salt = ""'; expect_stop "empty salt" "book.salt is empty"
jedit "$L" '.book.reporter = "0x000000000000000000000000000000000000bEEF" | .weeklyBook.reporter = .book.reporter'
expect_stop "both reporters filled passes the book checks" "no deployments/99901.json"
pass
