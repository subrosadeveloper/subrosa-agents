# Shared Robinhood Chain fork rehearsal (sourced by test_fork_rehearsal.sh and test_fork_exit_after_delist_all.sh).
# deploy.sh x2 -> committed listings refused (verifiedBy empty) -> queue-listings.sh x2 -> the Safe (impersonated)
# executes the batch -> queue again (nothing) -> apply waits -> +2 days -> apply x2 -> openBySig vault ->
# agent swaps 25 USDG -> TSLA through the V4 adapter. Every sender is a fresh random address: anvil's default
# accounts carry EIP-7702 sweepers on 4663.
USDG=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168
TSLA=0x322F0929c4625eD5bAd873c95208D54E1c003b2d
SPY=0x117cc2133c37B721F49dE2A7a74833232B3B4C0C
TSLA_FEED=0x4A1166a659A55625345e9515b32adECea5547C38
arm() { echo 4663 | SUBROSA_ARM=4663 SUBROSA_SENDER="$DEP" /bin/bash "$D_DIR/$1" 4663 "$RPC"; }

fork_rehearse() {
  start_anvil fork
  [ "$("$CAST" chain-id --rpc-url "$RPC")" = "4663" ] || fail "fork is not 4663"
  use_test_config
  SAFE="$(new_actor)"; DEP="$(new_actor)"
  fill_owner_fields 4663 "$SAFE"

  arm deploy.sh > "$WORK/d1" 2>&1 || fail "deploy 1: $(tail -3 "$WORK/d1")"
  n1="$(nonce "$DEP")"; d1="$(grep -c ': deploy' "$WORK/d1")"
  arm deploy.sh > "$WORK/d2" 2>&1 || fail "deploy 2: $(tail -3 "$WORK/d2")"
  [ "$(nonce "$DEP")" = "$n1" ] && [ "$(grep -c ': skip' "$WORK/d2")" = "$d1" ] && ! grep -q ': deploy' "$WORK/d2" \
    || fail "deploy run 2 was not all skip / 0 tx"
  ok "fork deploy.sh twice: run 1 deployed $d1, run 2 skipped $d1 with 0 transactions"

  # the committed 4663 listings are refused until verifiedBy is filled (owner item)
  if /bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q0" 2>&1; then fail "committed listings accepted with empty verifiedBy"; fi
  grep -q 'STOP: asset TSLA: verifiedBy is empty' "$WORK/q0" || fail "$(cat "$WORK/q0")"
  ok "committed listings/4663.json: TSLA refused while verifiedBy is empty"

  # rehearsal listing: USDG, SPY on its real feed, TSLA on a mock feed seeded with the live answer after the 2-day wait
  # (a fork cannot move the real feed, and 2 days on it would make it stale)
  MOCK_FEED="$(cd "$CONTRACTS" && "$FORGE" create src/mocks/MockAggregator.sol:MockAggregator --unlocked --from "$DEP" \
    --rpc-url "$RPC" --broadcast --constructor-args "RHTSLA / USD" 2>/dev/null | sed -n 's/^Deployed to: //p')"
  [ -n "$MOCK_FEED" ] || fail "mock feed not deployed"
  REPORTER="$(new_actor)"
  # fork-only: no weekly closed window, so the flow gives the same result on any day of the week (the window is
  # covered by contracts/test/StaleHours.t.sol and queued in test_adapter_without_fork_proof_refused.sh)
  jedit "$LISTINGS_DIR/4663.json" 'del(.stockSession)'
  jedit "$LISTINGS_DIR/4663.json" "(.assets |= map(select(.symbol == \"USDG\" or .symbol == \"TSLA\" or .symbol == \"SPY\")))
    | (.assets[] |= (if .symbol == \"TSLA\" then .feed = \"$MOCK_FEED\" | .verifiedBy = \"rehearsal 2026-11-25 https://example.invalid/feed\" elif .symbol == \"SPY\" then .verifiedBy = \"rehearsal 2026-11-25 https://example.invalid/feed\" else . end))
    | .book.reporter = \"$REPORTER\" | .book.attestation = \"0x$(printf 'ab%.0s' $(seq 1 32))\""
  /bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q1" 2>&1 || fail "queue 1: $(cat "$WORK/q1")"
  cp "$OUT_DIR/4663/queue-calls.txt" "$WORK/calls1"
  /bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q2" 2>&1 || fail "queue 2"
  cmp -s "$WORK/calls1" "$OUT_DIR/4663/queue-calls.txt" || fail "queue re-run changed the batch"
  grep -q 'summary: 0 skipped, 0 differ, 7 to queue' "$WORK/q1" || fail "$(cat "$WORK/q1")"
  ok "fork queue-listings twice: same 7-call batch (3 assets, 2 adapters, 1 venue, openBook)"
  exec_batch 4663 "$SAFE"
  /bin/bash "$D_DIR/queue-listings.sh" 4663 "$RPC" > "$WORK/q3" 2>&1 || fail "queue 3"
  grep -q 'batch: nothing to queue' "$WORK/q3" || fail "after execution: $(cat "$WORK/q3")"
  /bin/bash "$D_DIR/apply-listings.sh" 4663 "$RPC" > "$WORK/a0" 2>&1 || fail "apply early"
  grep -q 'done: nothing due (6 waiting)' "$WORK/a0" || fail "$(cat "$WORK/a0")"
  ok "Safe executed the batch; queue re-run: nothing; apply before eta: 6 waiting"

  warp 172800
  ans="$("$CAST" call "$TSLA_FEED" 'latestRoundData()(uint80,int256,uint256,uint256,uint80)' --rpc-url "$RPC" | sed -n 2p | awk '{print $1}')"
  send_as "$DEP" "$MOCK_FEED" 'pushNow(int256)' "$ans"
  arm apply-listings.sh > "$WORK/a1" 2>&1 || fail "apply: $(cat "$WORK/a1")"
  grep -q 'done: 6 applied, 0 waiting' "$WORK/a1" || fail "$(cat "$WORK/a1")"
  arm apply-listings.sh > "$WORK/a2" 2>&1 || fail "apply 2"
  grep -q 'done: nothing due (0 waiting)' "$WORK/a2" || fail "apply re-run: $(cat "$WORK/a2")"
  ok "+2 days: apply-listings applied 6; re-run: nothing due"

  REG="$(deployed_addr 4663 AgentRegistry)"; FAC="$(deployed_addr 4663 AgentVaultFactory)"; V4="$(deployed_addr 4663 UniswapV4Adapter)"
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
  slot="$("$CAST" index address "$VAULT" 1)"
  "$CAST" rpc anvil_setStorageAt "$USDG" "$slot" "$("$CAST" to-uint256 25000000)" --rpc-url "$RPC" >/dev/null
  [ "$(cnum "$USDG" 'balanceOf(address)(uint256)' "$VAULT" --rpc-url "$RPC")" = "25000000" ] || fail "vault not funded"
  DATA="$("$CAST" abi-encode 'f((address,address,uint24,int24,address))' "($TSLA,$USDG,3000,60,$ZERO)")"
  send_as "$AGENT" "$VAULT" 'swap(address,address,address,uint256,bytes)' "$V4" "$USDG" "$TSLA" 25000000 "$DATA" || fail "swap reverted"
  GOT="$(cnum "$TSLA" 'balanceOf(address)(uint256)' "$VAULT" --rpc-url "$RPC")"
  [ "$GOT" != "0" ] && [ "$(cnum "$USDG" 'balanceOf(address)(uint256)' "$VAULT" --rpc-url "$RPC")" = "0" ] || fail "swap moved nothing"
  ok "vault opened by openBySig; agent swapped 25 USDG -> $GOT TSLA wei through UniswapV4Adapter"
}
