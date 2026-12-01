# Shared Elysium mainnet fork rehearsal (sourced by test_fork_rehearsal.sh and test_fork_exit_after_delist_all.sh).
# deploy.sh x2 (the second all skip, 0 tx; each ends with check-deploy and its W1 rule) -> queue-listings.sh x2 on the
# committed W1 listings (USDC fixed only: one queueAsset) -> the Safe (impersonated) executes the batch -> queue again
# (nothing) -> apply waits -> +2 days -> apply x2 -> openBySig vault -> the vault gets real bridged USDC (minted by
# the token's own L2 gateway, impersonated) -> the agent cannot swap (no adapter is listed in W1, D45). Every sender
# is a fresh random address.
USDC=0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65 # docs/research/elysium-facts.md 3.1
arm() { echo 99901 | SUBROSA_ARM=99901 SUBROSA_SENDER="$DEP" /bin/bash "$D_DIR/$1" 99901 "$RPC"; }

fork_rehearse() {
  start_anvil fork
  [ "$("$CAST" chain-id --rpc-url "$RPC")" = "99901" ] || fail "fork is not 99901"
  use_test_config
  SAFE="$(new_actor)"; DEP="$(new_actor)"
  fill_owner_fields 99901 "$SAFE"

  arm deploy.sh > "$WORK/d1" 2>&1 || fail "deploy 1: $(tail -3 "$WORK/d1")"
  grep -q '^final check: all [0-9]* items match' "$WORK/d1" || fail "deploy 1: no final check line"
  n1="$(nonce "$DEP")"; d1="$(grep -c ': deploy' "$WORK/d1")"
  arm deploy.sh > "$WORK/d2" 2>&1 || fail "deploy 2: $(tail -3 "$WORK/d2")"
  [ "$(nonce "$DEP")" = "$n1" ] && [ "$(grep -c ': skip' "$WORK/d2")" = "$d1" ] && ! grep -q ': deploy' "$WORK/d2" \
    || fail "deploy run 2 was not all skip / 0 tx"
  ok "fork deploy.sh twice: run 1 deployed $d1, run 2 skipped $d1 with 0 transactions; check-deploy (W1) passed"

  # the committed listings: both receipt books are there with no reporter yet (owner items at launch), so 1 call
  /bin/bash "$D_DIR/queue-listings.sh" 99901 "$RPC" > "$WORK/q0" 2>&1 || fail "queue 0: $(cat "$WORK/q0")"
  grep -q 'summary: 0 skipped, 0 differ, 1 to queue' "$WORK/q0" || fail "$(cat "$WORK/q0")"
  grep -q '^skip book: reporter not set' "$WORK/q0" && grep -q '^skip weeklyBook: reporter not set' "$WORK/q0" \
    || fail "committed listings: both books should wait for the reporter: $(cat "$WORK/q0")"
  ok "fork queue-listings, committed listings: queueAsset USDC; book and weeklyBook wait for the reporter (owner item)"
  # launch: reporter and attestation filled in both books (stand-ins here) -> one batch opens both
  jedit "$LISTINGS_DIR/99901.json" '.book.reporter = "0x000000000000000000000000000000000000bEEF" | .weeklyBook.reporter = .book.reporter
    | .book.attestation = "abababababababababababababababababababababababababababababababab" | .weeklyBook.attestation = .book.attestation'
  /bin/bash "$D_DIR/queue-listings.sh" 99901 "$RPC" > "$WORK/q1" 2>&1 || fail "queue 1: $(cat "$WORK/q1")"
  cp "$OUT_DIR/99901/queue-calls.txt" "$WORK/calls1"
  /bin/bash "$D_DIR/queue-listings.sh" 99901 "$RPC" > "$WORK/q2" 2>&1 || fail "queue 2"
  cmp -s "$WORK/calls1" "$OUT_DIR/99901/queue-calls.txt" || fail "queue re-run changed the batch"
  grep -q 'summary: 0 skipped, 0 differ, 3 to queue' "$WORK/q1" || fail "$(cat "$WORK/q1")"
  grep -q "queueAsset USDC $USDC" "$WORK/calls1" || fail "the batch does not queue the bridged USDC"
  grep -q ' openBook subrosa-receipts-v1$' "$WORK/calls1" && grep -q ' openBook subrosa-weekly-v1$' "$WORK/calls1" \
    || fail "the batch does not open both books: $(cat "$WORK/calls1")"
  ok "fork queue-listings twice: same 3-call batch (queueAsset USDC fixed 1 USD; openBook daily and weekly)"
  exec_batch 99901 "$SAFE"
  /bin/bash "$D_DIR/queue-listings.sh" 99901 "$RPC" > "$WORK/q3" 2>&1 || fail "queue 3"
  grep -q 'batch: nothing to queue' "$WORK/q3" || fail "after execution: $(cat "$WORK/q3")"
  grep -q '^skip book: open, same' "$WORK/q3" && grep -q '^skip weeklyBook: open, same' "$WORK/q3" || fail "books not open: $(cat "$WORK/q3")"
  /bin/bash "$D_DIR/book-env.sh" 99901 "$RPC" > "$WORK/be" 2>&1 || fail "book-env: $(cat "$WORK/be")"
  grep -q '^STATEMENTS_BOOK_ID=0x' "$DEPLOY_DIR/99901.books.env" && grep -q '^STATEMENTS_WEEKLY_BOOK_ID=0x' "$DEPLOY_DIR/99901.books.env" \
    || fail "book-env did not write both books"
  ok "both books open on the fork; book-env wrote STATEMENTS_BOOK_ID and STATEMENTS_WEEKLY_BOOK_ID"
  /bin/bash "$D_DIR/apply-listings.sh" 99901 "$RPC" > "$WORK/a0" 2>&1 || fail "apply early"
  grep -q 'done: nothing due (1 waiting)' "$WORK/a0" || fail "$(cat "$WORK/a0")"
  ok "Safe executed the batch; queue re-run: nothing; apply before eta: 1 waiting"

  warp 172800
  arm apply-listings.sh > "$WORK/a1" 2>&1 || fail "apply: $(cat "$WORK/a1")"
  grep -q 'done: 1 applied, 0 waiting' "$WORK/a1" || fail "$(cat "$WORK/a1")"
  arm apply-listings.sh > "$WORK/a2" 2>&1 || fail "apply 2"
  grep -q 'done: nothing due (0 waiting)' "$WORK/a2" || fail "apply re-run: $(cat "$WORK/a2")"
  ok "+2 days: apply-listings applied 1; re-run: nothing due"
  /bin/bash "$D_DIR/check-deploy.sh" 99901 "$RPC" > "$WORK/c1" 2>&1 || fail "check after listing: $(grep MISMATCH "$WORK/c1" | head -2)"
  ok "check-deploy with USDC listed: $(tail -1 "$WORK/c1")"

  REG="$(deployed_addr 99901 AgentRegistry)"; FAC="$(deployed_addr 99901 AgentVaultFactory)"; V3="$(deployed_addr 99901 UniswapV3Adapter)"
  OWNER_PK="0x$(openssl rand -hex 32)"
  OWNER="$("$CAST" wallet address --private-key "$OWNER_PK")"
  AGENT="$(new_actor)"; RELAYER="$(new_actor)"
  now="$("$CAST" block latest -f timestamp --rpc-url "$RPC")"
  POL="($AGENT,$((now + 2592000)),10000000000,5000000000,500)"
  SALT="$("$CAST" keccak subrosa-rehearsal)"
  ph="$("$CAST" call "$FAC" 'policyHash((address,uint64,uint64,uint64,uint16))(bytes32)' "$POL" --rpc-url "$RPC")"
  th="$("$CAST" call "$FAC" 'OPEN_TYPEHASH()(bytes32)' --rpc-url "$RPC")"
  nn="$(cnum "$FAC" 'nonces(address)(uint256)' "$OWNER" --rpc-url "$RPC")"
  dl=$((now + 3600))
  sh="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,address,bytes32,bytes32,uint256,uint256)' "$th" "$OWNER" "$SALT" "$ph" "$nn" "$dl")")"
  dg="$("$CAST" call "$FAC" 'digest(bytes32)(bytes32)' "$sh" --rpc-url "$RPC")"
  sig="$("$CAST" wallet sign --no-hash --private-key "$OWNER_PK" "$dg")"
  send_as "$RELAYER" "$FAC" 'openBySig(address,bytes32,(address,uint64,uint64,uint64,uint16),uint256,bytes)' "$OWNER" "$SALT" "$POL" "$dl" "$sig" \
    || fail "openBySig"
  VAULT="$("$CAST" call "$FAC" 'vaultOf(address,bytes32)(address)' "$OWNER" "$SALT" --rpc-url "$RPC")"
  [ "$("$CAST" codesize "$VAULT" --rpc-url "$RPC")" != "0" ] || fail "vault not opened"
  GW="$("$CAST" call "$USDC" 'l2Gateway()(address)' --rpc-url "$RPC")"
  impersonate "$GW"
  send_as "$GW" "$USDC" 'bridgeMint(address,uint256)' "$VAULT" 25000000 || fail "gateway mint"
  [ "$(cnum "$USDC" 'balanceOf(address)(uint256)' "$VAULT" --rpc-url "$RPC")" = "25000000" ] || fail "vault not funded"
  if send_as "$AGENT" "$VAULT" 'swap(address,address,address,uint256,bytes)' "$V3" "$USDC" "$USDC" 1000000 0x 2>/dev/null; then fail "agent swapped with no adapter listed"; fi
  ok "vault opened by openBySig and holds 25 USDC (bridged token); the agent cannot swap in W1 (no adapter listed)"
}
