#!/bin/bash
# D29: ArcusGateway is deployed but never queued by any script. D27: ZeroExAdapter is not queued until a key-recorded
# quote test exists. The committed listings never name either; queue-listings refuses ArcusGateway even if added.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
for f in "$CONTRACTS/script/listings/"*.json; do
  "$JQ" -e '[.adapters[].name, .venues[].name] | any(. == "ArcusGateway" or . == "ZeroExAdapter")' "$f" > /dev/null && fail "$(basename "$f") lists ArcusGateway or ZeroExAdapter"
  grep -q 'QCOM' "$f" && "$JQ" -e '.assets | any(.symbol == "QCOM")' "$f" > /dev/null && fail "$(basename "$f") lists QCOM (D21)"
done
ok "committed listings: no ArcusGateway, no ZeroExAdapter, no QCOM"
start_anvil 31337
use_test_config
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/d" || fail deploy
grep -q 'stage ArcusGateway: deploy' "$WORK/d" || fail "ArcusGateway should still be deployed"
for kind in venues adapters; do
  cp "$CONTRACTS/script/listings/31337.json" "$LISTINGS_DIR/31337.json"
  jedit "$LISTINGS_DIR/31337.json" ".$kind += [{\"name\":\"ArcusGateway\",\"forkProof\":\"x\"}]"
  if /bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC" > "$WORK/q" 2>&1; then fail "ArcusGateway in $kind was not refused"; fi
  grep -q 'ArcusGateway is never queued by a script (D29' "$WORK/q" || fail "no D29 stop line"
  [ ! -f "$OUT_DIR/31337/queue-batch.json" ] || fail "a batch was written"
done
ok "ArcusGateway added as venue or adapter: refused, no batch"
pass
