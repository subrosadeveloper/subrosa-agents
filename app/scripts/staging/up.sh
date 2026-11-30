#!/bin/bash
# Boots the whole Subrosa staging stack on this Mac (D78: our stand-in for Elysium testnet 99801):
#   1. an anvil fork of Elysium mainnet, chain id 31337, port from 19545 (SUBROSA_STAGING_PORT), with the whole contract
#      set deployed by the real scripts (app/scripts/fork/run.sh --setup-only -> deploy.sh, queue-listings.sh,
#      apply-listings.sh): a real owner Safe and the burn escrow Safe from the chain's own ProxyFactory, registry,
#      factory, router with the plans, ReceiptBoard; then the W1.5 parts with forge create: the ElysiumCoreWriter stub,
#      DepositWalletGateway, and HyperCorePriceSource over a MockBboPrecompile (the real precompile is not deployed);
#   2. a private Postgres (port from 19632, data in out/pg), the statements service (port from 19790, dev sealer, its
#      reporter is the receipt book's reporter) and the relayer (port from 19645, fresh in-memory hot wallet);
#   3. the enclave on the dstack simulator: containers subrosa-dstack-sim, subrosa-enclave-sim, subrosa-keeper-sim
#      (API on port from 19787);
#   4. the site built with VITE_* pointed at those services, served by vite preview (port from 19173).
# Every pid is written to out/pids; app/scripts/staging/down.sh stops only those (no pkill). Logs: out/logs/.
#   /bin/bash app/scripts/staging/up.sh [--no-enclave] [--no-site]
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
NO_ENCLAVE=0; NO_SITE=0
while [ $# -gt 0 ]; do case "$1" in --no-enclave) NO_ENCLAVE=1 ;; --no-site) NO_SITE=1 ;; -h|--help) sed -n '2,16p' "$0"; exit 0 ;; *) die "unknown option $1" ;; esac; shift; done
[ ! -s "$PIDS" ] || die "a staging stack is recorded in $PIDS: run app/scripts/staging/down.sh first"
need_tools
rm -rf "$STG_OUT"; mkdir -p "$STG_OUT" "$LOGS" "$SUBROSA_FORK_OUT"; : > "$PIDS"
FORGE="$HOME/.foundry/bin/forge"

# 1. fork + the real deploy scripts
SDATA="$STG_OUT/statements-data"; mkdir -p "$SDATA"; chmod 700 "$SDATA"
REPORTER_ADDR="$("$BUN" "$STG_DIR/tools.ts" reporter "$SDATA")"
say "statements reporter (dev sealer): $REPORTER_ADDR"
PORT="$(free_port "${SUBROSA_STAGING_PORT:-19545}")"
SUBROSA_FORK_PORT="$PORT" SUBROSA_FORK_REAL_SAFE=1 SUBROSA_FORK_REPORTER="$REPORTER_ADDR" \
  /bin/bash "$STG_DIR/../fork/run.sh" --setup-only > "$LOGS/fork-setup.log" 2>&1 \
  || { record_pid anvil "$(cat "$PID_FILE" 2>/dev/null || echo 0)"; tail -5 "$LOGS/fork-setup.log"; die "fork setup failed (see $LOGS/fork-setup.log)"; }
record_pid anvil "$(cat "$PID_FILE")"
. "$SUBROSA_FORK_OUT/env.sh"; need_fork "$RPC"
DEPS="$SUBROSA_FORK_OUT/deployments/31337.json"
say "fork $RPC up, block $FORK_BLOCK; $(grep -c . "$SUBROSA_FORK_OUT/rows.tsv") setup steps passed"
impersonate "$REPORTER_ADDR"

create() { # create <name> <path:Contract> [constructor args...]: forge create as the fork deployer; prints the address
  local n="$1" c="$2" out a; shift 2
  if [ $# -gt 0 ]; then set -- --constructor-args "$@"; fi
  out="$(cd "$CONTRACTS" && "$FORGE" create "$c" --rpc-url "$RPC" --unlocked --from "$DEP" --broadcast "$@" 2>&1)" \
    || { printf '%s\n' "$out" >> "$LOGS/create.log"; die "forge create $n failed (see $LOGS/create.log)"; }
  a="$(printf '%s\n' "$out" | awk '/Deployed to:/ {print $3}')"; [ -n "$a" ] || die "forge create $n: no address"
  echo "$n $a" >> "$STG_OUT/extra-contracts.txt"; echo "$a"
}
CW="$(create ElysiumCoreWriterStub src/hypercore/ElysiumCoreWriterStub.sol:ElysiumCoreWriterStub)"
GW="$(create DepositWalletGateway src/venues/DepositWalletGateway.sol:DepositWalletGateway)"
BBO="$(create MockBboPrecompile src/mocks/MockBboPrecompile.sol:MockBboPrecompile)"
PYF="$(create MockPriceSource src/mocks/MockPriceSource.sol:MockPriceSource "HYPE / USD" 86400)"
PX_TOKEN="$(new_actor)" # stands in for a token with a HyperCore book (W1 lists only USDC, at a fixed 1 USD)
PXS="$(create HyperCorePriceSource src/prices/HyperCorePriceSource.sol:HyperCorePriceSource "$BBO" "$PYF" "[$PX_TOKEN]" "[(true,7,6,500)]")"
tx "$DEP" "$BBO" 'set(uint32,uint64,uint64)' 7 24990000 25010000 || die "MockBboPrecompile.set: $LAST_ERR"
say "W1.5 parts: CoreWriter stub $CW, gateway $GW, price source $PXS (mock precompile $BBO)"
# a new snapshot after the W1.5 parts, so checks.sh (fork/run.sh --again) reverts to a state that still has them
SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"; sed -i '' "s/^SNAP=.*/SNAP=$SNAP/" "$SUBROSA_FORK_OUT/env.sh"

# 2. Postgres, statements, relayer
PGPORT="$(free_port 19632)"; PGD="$STG_OUT/pg"
LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8 "$PG_BIN/initdb" -D "$PGD" -A trust -U subrosa --locale=C -E UTF8 >/dev/null 2>&1 || die "initdb failed"
LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8 "$PG_BIN/pg_ctl" -D "$PGD" -l "$LOGS/postgres.log" -o "-p $PGPORT -k '' -c listen_addresses=127.0.0.1" -w start >/dev/null || die "postgres did not start (see $LOGS/postgres.log)"
record_pid postgres "$(head -1 "$PGD/postmaster.pid")"
"$PG_BIN/createdb" -h 127.0.0.1 -p "$PGPORT" -U subrosa subrosa_staging
DBURL="postgres://subrosa@127.0.0.1:$PGPORT/subrosa_staging"
(cd "$APP_DIR" && SUBROSA_DATABASE_URL="$DBURL" "$BUN" src/bin/migrate.ts) > "$LOGS/migrate.log" 2>&1 || die "migrate failed (see $LOGS/migrate.log)"

SITE_PORT="$(free_port 19173)"; SITE_URL="http://127.0.0.1:$SITE_PORT"
ST_PORT="$(free_port 19790)"; ST_URL="http://127.0.0.1:$ST_PORT"
statements_env() {
  echo "STATEMENTS_RPC_URL=$RPC STATEMENTS_CHAIN_ID=31337 STATEMENTS_BOOK_ID=$BOOK STATEMENTS_BOOK_OPENED=$(date -u +%F)" \
    "STATEMENTS_DATA_DIR=$SDATA STATEMENTS_SEALER=dev STATEMENTS_DATABASE_URL=$DBURL STATEMENTS_PORT=$ST_PORT" \
    "STATEMENTS_VENUE_READS=off STATEMENTS_DEPLOYMENTS_DIR=$SUBROSA_FORK_OUT/deployments STATEMENTS_CORS_ORIGINS=$SITE_URL ENCLAVE_KEY_ROLE=reporter"
}
(cd "$APP_DIR" && exec env $(statements_env) "$BUN" src/bin/statements.ts) > "$LOGS/statements.log" 2>&1 &
record_pid statements $!
wait_http "$ST_URL/v1/epochs/latest" 60 || { tail -5 "$LOGS/statements.log"; die "statements did not answer on $ST_URL"; }
grep -q "statements up chain=31337" "$LOGS/statements.log" || { sleep 2; grep -q "statements up chain=31337" "$LOGS/statements.log" || die "statements: $(tail -2 "$LOGS/statements.log")"; }

RL_PORT="$(free_port 19645)"; RL_URL="http://127.0.0.1:$RL_PORT"
RELAYER_CORS_ORIGINS="$SITE_URL" "$BUN" "$STG_DIR/../fork/relayer.ts" "$RL_PORT" "$RPC" "$(jget "$DEPS" .addresses.AgentVaultFactory)" "$USDC" \
  > "$LOGS/relayer.out" 2> "$LOGS/relayer.log" &
record_pid relayer $!
wait_http "$RL_URL/v1/health" 60 || die "relayer did not answer on $RL_URL"
"$CAST" rpc anvil_setBalance "$(head -1 "$LOGS/relayer.out")" 0xDE0B6B3A7640000 --rpc-url "$RPC" >/dev/null

# 3. enclave on the dstack simulator (three containers)
EN_PORT="$(free_port 19787)"; EN_URL="http://127.0.0.1:$EN_PORT"
if [ "$NO_ENCLAVE" = 0 ]; then
  [ -z "$(docker ps -q --filter name=subrosa-enclave-sim)" ] || die "a simulator stack is already running (not started by this script)"
  SUBROSA_SIM_PORT="$EN_PORT" /bin/bash "$APP_DIR/scripts/enclave/sim-up.sh" > "$LOGS/enclave-sim.log" 2>&1 || { tail -5 "$LOGS/enclave-sim.log"; die "enclave simulator did not start"; }
  echo "enclave-sim docker" >> "$PIDS"
fi

# 4. the site, pointed at the staging services
if [ "$NO_SITE" = 0 ]; then
  GEN="$WEB_DIR/src/generated/contracts.json"; cp "$GEN" "$STG_OUT/contracts.json.orig"
  "$JQ" --slurpfile d "$DEPS" '.["31337"] = $d[0]' "$STG_OUT/contracts.json.orig" > "$GEN"
  rc=0; ( cd "$WEB_DIR" && VITE_RPC_URL="$RPC" VITE_RELAYER_URL="$RL_URL" VITE_STATEMENTS_URL="$ST_URL" VITE_ENCLAVE_URL="$EN_URL" \
      VITE_HL_API=https://api.hyperliquid-testnet.xyz VITE_HL_NETWORK=testnet "$BUN" x vite build --outDir "$STG_OUT/site" --emptyOutDir ) > "$LOGS/site-build.log" 2>&1 || rc=$?
  cp "$STG_OUT/contracts.json.orig" "$GEN"
  [ $rc = 0 ] || die "site build failed (see $LOGS/site-build.log)"
  (cd "$WEB_DIR" && exec "$BUN" x vite preview --outDir "$STG_OUT/site" --host 127.0.0.1 --port "$SITE_PORT" --strictPort) > "$LOGS/site.log" 2>&1 &
  record_pid site $!
  wait_http "$SITE_URL/" 60 || die "site did not answer on $SITE_URL"
fi

{ echo "RPC=$RPC"; echo "DBURL=$DBURL"; echo "ST_URL=$ST_URL"; echo "RL_URL=$RL_URL"; echo "EN_URL=$EN_URL"; echo "SITE_URL=$SITE_URL"
  echo "CW=$CW"; echo "GW=$GW"; echo "BBO=$BBO"; echo "PYF=$PYF"; echo "PXS=$PXS"; echo "PX_TOKEN=$PX_TOKEN"; echo "REPORTER_ADDR=$REPORTER_ADDR"
  echo "NO_ENCLAVE=$NO_ENCLAVE"; echo "NO_SITE=$NO_SITE"; echo "SDATA=$SDATA"; echo "DEPS=$DEPS"; } > "$STG_ENV"
say ""
say "staging up: fork $RPC | relayer $RL_URL | statements $ST_URL | enclave $EN_URL | site $SITE_URL"
say "checks: /bin/bash app/scripts/staging/checks.sh   stop: /bin/bash app/scripts/staging/down.sh"
