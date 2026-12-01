#!/bin/bash
# Deploys every Subrosa contract that is not already live, then writes app/deployments/<chainId>.json.
#   /bin/bash app/scripts/deploy/deploy.sh <chainId> <rpcUrl>
# Safe to re-run: a stage whose recorded address still holds the recorded code, built from the current build and
# config (recorded init-code digest), prints "skip" and sends nothing; any other stage deploys again (EVM-1).
# Off 31337 nothing is broadcast unless SUBROSA_ARM=<chainId> is set (and, on 99901, the chain id is typed again);
# unarmed, forge simulates against the live chain and the last line says DRY RUN. An armed re-run simulates first: when
# every stage skips there is nothing to send, so it asks no chain id and uses no signer (no keystore password), runs
# the read-only final checks (and the source verification on 99901) and ends "done: 0 deployed, N skipped, nothing sent".
# Resumable: when a broadcast stops part-way, the contracts that did land (code at the simulated address with the
# simulated codehash) are recorded in deployments/<chainId>.partial.json; the next run starts from that record, skips
# them and sends only the rest. The partial record is removed once a run completes.
# Chain 99901 is deployed only from a clean tree (contract sources, scripts and config all committed). After a broadcast
# to 99901 every contract's source is published to Sourcify and the Elysium explorer (other real chains: only with SUBROSA_VERIFY=1); the run
# fails if one is not accepted (run again: every stage skips and only the verification repeats).
# Signer: Foundry keystore "subrosa-deployer" (forge asks its password, hidden). Owner roles go to the Safe in the
# constructors; the deployer key never owns a contract.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"

[ $# -eq 2 ] || die "usage: deploy.sh <chainId> <rpcUrl>"
CHAIN="$1"; RPC="$2"
need_tools
check_chain "$CHAIN" "$RPC"
say "chain $CHAIN: rpc ok"

CFG="$CONFIG_DIR/$CHAIN.json"
[ -f "$CFG" ] || die "no config file $CFG"
SAFE="$(jget "$CFG" .safe)"
if [ "$CHAIN" != "31337" ]; then
  TUSDC="$(jget "$CFG" .testnetUsdc)"
  if [ "$TUSDC" = "true" ] && [ "$CHAIN" != "99801" ]; then die "config/$CHAIN.json: testnetUsdc is only for the Elysium testnet (99801)"; fi
  for f in safe payees.ops payees.treasury payees.perks payees.burn usdc; do
    v="$(jget "$CFG" ".$f")"
    if [ "$f" = "usdc" ] && [ "$TUSDC" = "true" ]; then continue; fi # a stand-in MockUSDC is deployed (Deploy.s.sol 0b)
    if [ -z "$v" ] || [ "$(lower "$v")" = "$ZERO" ]; then die "config/$CHAIN.json: field $f is missing (owner item, docs/runbooks/deploy.md)"; fi
  done
fi
# On 99901 the owner Safe's signer set is part of the config: safeThreshold (2 or more) and safeOwners (that many or
# more addresses). Checked here, before anything is staged or sent, whether or not the Safe has code yet.
if [ "$CHAIN" = "99901" ]; then
  WTHR="$(jget "$CFG" .safeThreshold)"
  WN="$("$JQ" -r '.safeOwners // [] | length' "$CFG")"
  case "$WTHR" in ''|*[!0-9]*) die "config/$CHAIN.json: field safeThreshold is missing (owner item: the Safe's threshold, 2 or more)" ;; esac
  [ "$WTHR" -ge 2 ] || die "config/$CHAIN.json: safeThreshold is $WTHR; at least 2 is required on 99901"
  [ "$WN" -ge 1 ] || die "config/$CHAIN.json: field safeOwners is missing (owner item: the Safe's signer addresses)"
  for o in $("$JQ" -r '.safeOwners[]' "$CFG"); do
    printf '%s' "$o" | grep -Eq '^0x[0-9a-fA-F]{40}$' && [ "$(lower "$o")" != "$ZERO" ] || die "config/$CHAIN.json: safeOwners holds a bad address: $o"
  done
  [ "$WN" -ge "$WTHR" ] || die "config/$CHAIN.json: safeThreshold $WTHR is more than the $WN safeOwners"
fi
# The owner must be a real Safe with the expected signers (lib.sh assert_safe). Always off a local RPC; on a local
# chain (plain anvil or a fork) whenever the configured Safe has code there.
if ! is_local_rpc "$RPC" || [ "$("$CAST" codesize "$SAFE" --rpc-url "$RPC" 2>/dev/null || echo 0)" != "0" ]; then
  assert_safe "$CHAIN" "$SAFE" "$CFG" "$RPC"
fi
[ "$(jget "$CFG" .registryDelaySecs)" = "172800" ] || say "note: registryDelaySecs is $(jget "$CFG" .registryDelaySecs), not 172800"
# D74: the router's burn payee is the burn escrow Safe (owner Safe's signers and threshold, saltNonce
# burnEscrowSaltNonce), never a dead address. Required on 99901; Deploy.s.sol creates it and checks it.
BURN="$(jget "$CFG" .payees.burn)"
ESCROW="$(jget "$CFG" .burnEscrow)"
if [ "$CHAIN" = "99901" ] && [ -z "$(jget "$CFG" .burnEscrowSaltNonce)" ]; then
  die "config/$CHAIN.json: burnEscrowSaltNonce is missing (D74: the burn payee is the burn escrow Safe, docs/runbooks/deploy.md)"
fi
if [ -n "$(jget "$CFG" .burnEscrowSaltNonce)" ]; then
  case "$(lower "$BURN")" in "$ZERO"|0x000000000000000000000000000000000000dead) die "config/$CHAIN.json: payees.burn is $BURN; it must be the burn escrow Safe (D74)" ;; esac
  [ "$(lower "$BURN")" = "$(lower "$ESCROW")" ] || die "config/$CHAIN.json: payees.burn $BURN is not burnEscrow $ESCROW (D74)"
  if ! is_local_rpc "$RPC" && [ "$("$CAST" codesize "$(jget "$CFG" .safeProxyFactory)" --rpc-url "$RPC")" = "0" ]; then
    die "config/$CHAIN.json: safeProxyFactory has no code on chain $CHAIN, so the burn escrow Safe cannot be created"
  fi
fi
say "config: ok (safe $SAFE)"

mkdir -p "$STAGE_DIR" "$LOG_DIR" "$DEPLOY_DIR"
RUN="$CHAIN-$$"
PREV="$STAGE_DIR/$RUN-prev.json"
OUT="$STAGE_DIR/$RUN-out.json"
trap 'rm -f "$PREV" "$OUT" "$OUT.stages" "$STAGE_DIR/$RUN-config.json"' EXIT
PARTIAL="$DEPLOY_DIR/$CHAIN.partial.json"
if [ -f "$PARTIAL" ]; then
  cp "$PARTIAL" "$PREV"
  say "resume: starting from deployments/$CHAIN.partial.json ($("$JQ" -r '.addresses | length' "$PARTIAL") contracts already on chain)"
elif [ -f "$DEPLOY_DIR/$CHAIN.json" ]; then cp "$DEPLOY_DIR/$CHAIN.json" "$PREV"; else echo '{}' > "$PREV"; fi
cp "$CFG" "$STAGE_DIR/$RUN-config.json"
LOG="$LOG_DIR/deploy-$CHAIN-$(date -u +%Y%m%dT%H%M%SZ).log"

# run_forge <signer flags> <broadcast flag>: one Deploy.s.sol run, output in $OUT and $OUT.stages
run_forge() {
  ( cd "$CONTRACTS" && SUBROSA_CONFIG="$STAGE_DIR/$RUN-config.json" SUBROSA_PREV="$PREV" SUBROSA_OUT="$OUT" \
    SUBROSA_COMMIT="$(src_commit)" "$FORGE" script script/Deploy.s.sol:Deploy --rpc-url "$RPC" $1 $2 --slow ) > "$LOG" 2>&1
}

# Armed re-run (a deployment is recorded, no partial one): simulate first, with no signer. forge opens a keystore
# account (and asks its password) before it runs anything, so when every stage skips (skip, n/a, escrow-live) the
# run goes on with nothing to send: no chain id prompt, no signer, no broadcast (as apply-listings.sh and
# timelock/apply.sh stop before their prompt when nothing is due). Anything else: the simulation is dropped and the
# armed path below runs as before.
MODE=""
if [ "$CHAIN" != "31337" ] && [ "${SUBROSA_ARM:-}" = "$CHAIN" ] && [ ! -f "$PARTIAL" ] && [ -f "$DEPLOY_DIR/$CHAIN.json" ]; then
  SIGNER="$(signer_args "$CHAIN" "$RPC")" # its checks (SUBROSA_SENDER only on a local anvil) apply to this path too
  PRESEND="${SUBROSA_SENDER:-${SUBROSA_DEPLOYER:-}}"
  set +e
  run_forge "${PRESEND:+--sender $PRESEND}" ""
  rc=$?
  set -e
  if [ $rc -eq 0 ] && [ -f "$OUT.stages" ] && [ -s "$OUT.stages" ] \
    && [ -z "$(awk 'NF && $1 != "skip" && $1 != "n/a" && $1 != "escrow-live"' "$OUT.stages")" ]; then
    MODE="noop"
    say "armed: the simulation deploys nothing (every stage skips), so no chain id prompt, no signer and nothing sent"
  else
    rm -f "$OUT" "$OUT.stages"
  fi
fi
if [ -z "$MODE" ]; then
  MODE="$(arm_or_dry "$CHAIN")"
  SIGNER="$(signer_args "$CHAIN" "$RPC")"
  if [ "$MODE" = "dry" ]; then SIGNER="${SUBROSA_DEPLOYER:+--sender $SUBROSA_DEPLOYER}"; fi
fi
if [ "$MODE" != "dry" ]; then require_clean_tree "$CHAIN" "$RPC"; fi

rc=0
if [ "$MODE" != "noop" ]; then
  BFLAG=""
  [ "$MODE" = "broadcast" ] && BFLAG="--broadcast"
  set +e
  run_forge "$SIGNER" "$BFLAG"
  rc=$?
  set -e
fi
if [ $rc -ne 0 ] || [ ! -f "$OUT.stages" ]; then
  grep -E "Error|error|revert|STOP" "$LOG" | head -5 >&2 || true
  # A broadcast that stopped part-way: keep what landed, so the next run does not deploy it a second time.
  if [ "$MODE" = "broadcast" ] && [ -f "$OUT" ] && [ -f "$OUT.stages" ]; then
    landed="$(landed_names "$OUT" "$RPC")"
    if [ -n "$landed" ]; then
      keep="$(printf '%s\n' "$landed" | "$JQ" -Rn '[inputs | select(length > 0)]')"
      "$JQ" --argjson keep "$keep" 'def pick: with_entries(select(.key as $k | $keep | index($k)));
        {chainId, addresses: (.addresses | pick), blocks: (.blocks | pick), codehash: (.codehash | pick), initcode: (.initcode | pick), commit, partial: true}' \
        "$OUT" > "$PARTIAL.tmp"
      receipt_blocks "$PARTIAL.tmp" "$OUT.stages" "$CHAIN" "$RPC" > "$PARTIAL.tmp2" && mv "$PARTIAL.tmp2" "$PARTIAL"
      rm -f "$PARTIAL.tmp" "$PARTIAL.tmp2"
      n="$(printf '%s\n' "$landed" | grep -c . || true)"
      rm -f "$PREV" "$OUT" "$OUT.stages" "$STAGE_DIR/$RUN-config.json"
      die "the broadcast stopped part-way: $n contracts are on chain and recorded in deployments/$CHAIN.partial.json. Run the same command again to send the rest (full log: $LOG)"
    fi
  fi
  rm -f "$PREV" "$OUT" "$OUT.stages" "$STAGE_DIR/$RUN-config.json"
  die "forge script failed (full log: $LOG)"
fi

deployed=0; skipped=0
while read -r verb name rest; do
  [ -n "$verb" ] || continue
  case "$verb" in
    skip) skipped=$((skipped + 1)); say "stage $name: skip (live at $rest)" ;;
    deploy) deployed=$((deployed + 1)); say "stage $name: deploy -> $rest" ;;
    *) say "stage $name: $verb $rest" ;;
  esac
done < "$OUT.stages"

if [ "$MODE" = "broadcast" ] || [ "$MODE" = "noop" ]; then
  if [ $deployed -gt 0 ] || [ ! -f "$DEPLOY_DIR/$CHAIN.json" ]; then
    receipt_blocks "$OUT" "$OUT.stages" "$CHAIN" "$RPC" > "$DEPLOY_DIR/$CHAIN.json.tmp" && mv "$DEPLOY_DIR/$CHAIN.json.tmp" "$DEPLOY_DIR/$CHAIN.json"
    say "wrote deployments/$CHAIN.json"
  fi
  REG="$(deployed_addr "$CHAIN" AgentRegistry)"
  ROUTER="$(deployed_addr "$CHAIN" SubscriptionRouter)"
  for c in "$REG" "$ROUTER"; do
    o="$("$CAST" call "$c" "owner()(address)" --rpc-url "$RPC")"
    p="$("$CAST" call "$c" "pendingOwner()(address)" --rpc-url "$RPC")"
    [ "$(lower "$o")" = "$(lower "$SAFE")" ] || die "owner of $c is $o, not the Safe"
    [ "$(lower "$p")" = "$ZERO" ] || die "pendingOwner of $c is $p"
  done
  d="$(cnum "$REG" "delay()(uint64)" --rpc-url "$RPC")"
  [ "$d" = "$(jget "$CFG" .registryDelaySecs)" ] || die "registry delay is $d"
  say "check: registry and router owned by the Safe, delay $d s"
  if [ -n "$ESCROW" ] && [ "$("$CAST" codesize "$ESCROW" --rpc-url "$RPC" 2>/dev/null || echo 0)" != "0" ]; then
    ( assert_safe "$CHAIN" "$ESCROW" "$CFG" "$RPC" ) > "$LOG.escrow" 2>&1 || die "burn escrow: $(tail -1 "$LOG.escrow")"
    say "check: burn escrow $(tail -1 "$LOG.escrow")"
  fi
  # Final state: every recorded contract, owner, link, immutable and payee read back and compared to the config and
  # the build (check-deploy.sh, read-only). Any mismatch stops the run here.
  if ! /bin/bash "$LIB_DIR/check-deploy.sh" "$CHAIN" "$RPC" > "$LOG.check" 2>&1; then
    grep -E "MISMATCH|STOP" "$LOG.check" | head -5 >&2 || true
    die "final state does not match config/$CHAIN.json and the build (full list: $LOG.check)"
  fi
  say "final $(tail -1 "$LOG.check")"
  rm -f "$PARTIAL"
  verify_sources "$CHAIN" "$RPC" "$LOG.verify"
fi
rm -f "$PREV" "$OUT" "$OUT.stages" "$STAGE_DIR/$RUN-config.json"

if [ "$MODE" = "noop" ]; then
  say "done: 0 deployed, $skipped skipped, nothing sent (log $LOG)"
elif [ "$MODE" = "broadcast" ]; then
  say "done: $deployed deployed, $skipped skipped (log $LOG)"
else
  say "DRY RUN: simulated only, nothing broadcast ($deployed would deploy, $skipped skip). Set SUBROSA_ARM=$CHAIN to broadcast."
fi
