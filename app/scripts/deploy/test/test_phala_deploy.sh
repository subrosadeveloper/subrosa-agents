#!/bin/bash
# phala-deploy.sh with a stub Phala CLI (npx -y phala@<pin>) and a stub curl on PATH: nothing reaches Phala Cloud.
# Checks: logged out is refused, no deploy record is refused, the dry run sends nothing, apply deploys with the right
# flags and only an encrypted env, a health mismatch fails, and no secret value reaches the output or the CLI's argv.
# D83: apply reads the gateway URLs of ports 8787 (enclave api) and 8790 (statements), health-checks both and records
# them as enclaveUrl and statementsUrl; a missing or malformed URL or a statements book mismatch writes no record.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
SCRIPT="$D_DIR/phala-deploy.sh"
[ -f "$SCRIPT" ] || fail "phala-deploy.sh missing"
PIN="$(/usr/bin/sed -n 's/^PHALA_PIN="\(.*\)"$/\1/p' "$SCRIPT")"
[ -n "$PIN" ] || fail "no PHALA_PIN line"
APP_DIR="$(cd "$D_DIR/../.." && pwd -P)"
HASH_OK="c0ffee$(printf '%058d' 1)"
BOOK_OK="0x$(printf '%064d' 1)"
# the statements URL first: apply must pick each port's URL, never public_urls[0]
URLS_OK='[{"app":"https://stub-8790.example/","instance":""},{"app":"https://stub-8787.example","instance":""}]'
VERSION="$(/usr/bin/jq -r .version "$APP_DIR/package.json")"
# leak markers, built at runtime from short pieces so no fixture line looks like a credential
MARK="sent""inel"
DB_MARK="${MARK}db$$"
RPC_MARK="${MARK}rpc$$"
SECRET_DB="postgres://subrosa:${DB_MARK}@db.internal:5432/statements"
SECRET_RPC="https://rpc.example/v2/${RPC_MARK}"
OP_HASH="aa$(printf '%062d' 7)"
BOT_HASH="bb$(printf '%062d' 9)"
EDGE_HASH="ee$(printf '%062d' 5)"

BIN="$WORK/bin"; STATE="$WORK/stub"; mkdir -p "$BIN" "$STATE"
# file mode, portable: BSD stat on macOS, GNU stat on Linux (the public gate runs on the Linux box)
if [ "$(uname -s)" = Darwin ]; then STATMODE="/usr/bin/stat -f %Lp"; else STATMODE="/usr/bin/stat -c %a"; fi
cat > "$BIN/npx" <<EOF
#!/bin/bash
[ "\$1" = "-y" ] && [ "\$2" = "phala@$PIN" ] || { echo "stub: unpinned call" >&2; exit 97; }
shift 2
printf '%s\n' "\$*" >> "$STATE/argv.log"
case "\$1 \${2:-}" in
  "status "*) [ "\${STUB_LOGGED_IN:-0}" = 1 ] && { echo "Logged in as stub-user"; exit 0; }
              echo "Not authenticated. Run phala login"; exit 1 ;;
  "deploy "*) case " \$* " in
                *" --cvm-id "*) [ "\${STUB_UPGRADE_FAIL:-0}" = 1 ] && { echo "update failed"; exit 1; }
                                printf '%s' "\${STUB_NEXT_HASH:-}" > "$STATE/hash"; echo "CVM updated"; exit 0 ;;
              esac
              touch "$STATE/deployed"; echo "CVM created"; exit 0 ;;
  "envs encrypt") f=""; while [ \$# -gt 0 ]; do [ "\$1" = "-e" ] && f="\$2"; shift; done
                  [ -f "\$f" ] || { echo "stub: no env file" >&2; exit 2; }
                  [ "\$($STATMODE "\$f")" = 600 ] || { echo "stub: env file not 600" >&2; exit 2; }
                  printf 'e1e2e3e4'; exit 0 ;;
  "envs update") touch "$STATE/env-updated"; echo "updated"; exit 0 ;;
  "cvms get") [ -f "$STATE/deployed" ] || { echo "CVM not found" >&2; exit 1; }
              h="\${STUB_CVM_HASH:-$HASH_OK}"; [ -s "$STATE/hash" ] && h="\$(cat "$STATE/hash")"
              printf '{"name":"subrosa-enclave","status":"running","compose_hash":"%s","app_id":"%s","gateway_domain":"%s","public_urls":%s}\n' "\$h" "\${STUB_APP_ID:-}" "\${STUB_GW_DOMAIN:-}" "\$STUB_PUBLIC_URLS"; exit 0 ;;
  "cvms attestation") h="\${STUB_CVM_HASH:-$HASH_OK}"; [ -s "$STATE/hash" ] && h="\$(cat "$STATE/hash")"
                      [ -n "\${STUB_ATT_HASH:-}" ] && h="\$STUB_ATT_HASH"
                      printf '{"app_compose_hash":"%s","quote":"00"}\n' "\$h"; exit 0 ;;
  *) echo "stub: unexpected \$*" >&2; exit 3 ;;
esac
EOF
cat > "$BIN/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >> "$STATE/curl.log"
case "\$*" in *-8790.*/v1/epochs/latest*) printf '{"bookId":"%s","epoch":null}\n' "\${STUB_BOOK:-$BOOK_OK}"; exit 0 ;; esac
printf '{"ok":true,"version":"%s","composeHash":"%s","now":1}\n' "\${STUB_HEALTH_VERSION:-$VERSION}" "\${STUB_HEALTH_HASH:-$HASH_OK}"
EOF
chmod 755 "$BIN/npx" "$BIN/curl"

# the committed compose forwards the mainnet proofs flag file; a copy without that line is the blocker case below
COMPOSE="$APP_DIR/compose.yaml"
grep -q 'ENCLAVE_MAINNET_PROOFS: ${ENCLAVE_MAINNET_PROOFS:-}' "$COMPOSE" || fail "the committed compose does not forward ENCLAVE_MAINNET_PROOFS"
grep -q 'ENCLAVE_MAINNET_PROOFS_JSON: ${ENCLAVE_MAINNET_PROOFS_JSON:-}' "$COMPOSE" || fail "the committed compose does not forward ENCLAVE_MAINNET_PROOFS_JSON"
PROOFS_JSON='{"hl-tradexyz":"VERIFIED","hl-kinetiq":"VERIFIED"}'
NOPROOFS="$WORK/compose-noproofs.yaml"
/usr/bin/grep -v 'ENCLAVE_MAINNET_PROOFS' "$APP_DIR/compose.yaml" > "$NOPROOFS"

setup_inputs() { # fresh deploy record, books env and operator env
  rm -rf "$WORK/phala" "$STATE"/*; mkdir -p "$WORK/phala"
  printf '{"chainId":99901,"addresses":{},"commit":"abc"}\n' > "$DEPLOY_DIR/99901.json"
  printf 'STATEMENTS_BOOK_ID=0x%064d\nSTATEMENTS_BOOK_OPENED=2026-12-02\nSTATEMENTS_WEEKLY_BOOK_ID=0x%064d\nSTATEMENTS_WEEKLY_BOOK_OPENED=2026-12-02\nNOT_FORWARDED_PROBE=1\n' 1 2 > "$DEPLOY_DIR/99901.books.env"
  ( umask 077; printf 'ENCLAVE_OPERATOR_TOKEN_SHA256=%s\nENCLAVE_BOT_TOKEN_SHA256=%s\nREGION_MODE=header\nREGION_TRUSTED_PROXIES=10.0.0.0/8\nREGION_COUNTRY_HEADER=cf-ipcountry\nSTATEMENTS_RPC_URL=%s\nSTATEMENTS_DATABASE_URL=%s\nENCLAVE_MAINNET_PROOFS_JSON=%s\nENCLAVE_EDGE_SECRET_SHA256=%s\n' \
    "$OP_HASH" "$BOT_HASH" "$SECRET_RPC" "$SECRET_DB" "$PROOFS_JSON" "$EDGE_HASH" > "$WORK/phala/99901.operator.env" )
}
run() { # run <outfile> <args...>; never fails the shell
  local out="$1"; shift
  env PATH="$BIN:/usr/bin:/bin" STUB_PUBLIC_URLS="${STUB_PUBLIC_URLS:-$URLS_OK}" PHALA_NPX="$BIN/npx" PHALA_CURL="$BIN/curl" SUBROSA_PHALA_DIR="$WORK/phala" \
    SUBROSA_PHALA_COMPOSE="${T_COMPOSE:-$COMPOSE}" PHALA_IMAGE_REPO="registry.example/subrosa/subrosa-enclave" \
    PHALA_HEALTH_TRIES=2 PHALA_HEALTH_SLEEP=0 /bin/bash "$SCRIPT" "$@" > "$out" 2>&1
}
no_secrets() { # every output so far and the CLI argv log hold no secret value
  for f in "$WORK"/out-*.txt "$STATE/argv.log"; do
    [ -f "$f" ] || continue
    for s in "$DB_MARK" "$RPC_MARK" "$OP_HASH" "$BOT_HASH" "$EDGE_HASH"; do
      grep -qF "$s" "$f" && fail "secret value leaked into $(basename "$f")"
    done
  done
  return 0
}

# 1. logged out: refused, nothing deployed
setup_inputs
STUB_LOGGED_IN=0 run "$WORK/out-loggedout.txt" --dry-run && fail "logged-out dry run passed"
grep -q "not logged in" "$WORK/out-loggedout.txt" || fail "logged-out message missing: $(cat "$WORK/out-loggedout.txt")"
grep -q '^deploy' "$STATE/argv.log" && fail "logged out still deployed"
ok "logged out is refused"

# 2. no deploy record: apply refused before any Phala call
setup_inputs; rm -f "$DEPLOY_DIR/99901.json"
export STUB_LOGGED_IN=1
run "$WORK/out-norecord.txt" --apply && fail "apply without a deploy record passed"
grep -q "no deploy record" "$WORK/out-norecord.txt" || fail "no-record message missing: $(cat "$WORK/out-norecord.txt")"
[ ! -f "$STATE/argv.log" ] || ! grep -q '^deploy' "$STATE/argv.log" || fail "deployed without a record"
ok "no deploy record is refused"

# 3. apply without a passing dry run is refused
setup_inputs
run "$WORK/out-nodry.txt" --apply && fail "apply without a dry run passed"
grep -q "run --dry-run first" "$WORK/out-nodry.txt" || fail "no-dry-run message missing: $(cat "$WORK/out-nodry.txt")"
grep -q '^deploy' "$STATE/argv.log" && fail "deployed without a dry run"
ok "apply needs a passing dry run"

# 4. dry run: plan and cost printed, only `status` reaches the CLI, sealed env is 600 and holds the allowed keys only
setup_inputs
run "$WORK/out-dry.txt" || fail "dry run failed: $(cat "$WORK/out-dry.txt")"
grep -q "DRY RUN" "$WORK/out-dry.txt" || fail "no DRY RUN line"
grep -q '0.116' "$WORK/out-dry.txt" || fail "hourly cost missing"
[ "$(grep -vc '^status' "$STATE/argv.log")" = 0 ] || fail "dry run called more than status: $(cat "$STATE/argv.log")"
SEALED="$WORK/phala/99901.sealed.env"
[ "$($STATMODE "$SEALED")" = 600 ] || fail "sealed env is not mode 600"
for k in NET STATEMENTS_CHAIN_ID STATEMENTS_BOOK_ID STATEMENTS_BOOK_OPENED ENCLAVE_OPERATOR_TOKEN_SHA256 STATEMENTS_DATABASE_URL ENCLAVE_MAINNET_PROOFS_JSON; do
  grep -q "^$k=" "$SEALED" || fail "sealed env lacks $k"
done
grep -q '^NET=mainnet$' "$SEALED" && grep -q '^STATEMENTS_CHAIN_ID=99901$' "$SEALED" || fail "derived values wrong"
# the compose forwards the weekly book keys (D79), so they are sealed; a key it never forwards is not
grep -q '^STATEMENTS_WEEKLY_BOOK_ID=' "$SEALED" || fail "weekly book key not sealed though the compose forwards it"
grep -q '^NOT_FORWARDED_PROBE=' "$SEALED" && fail "a key the compose does not forward was sealed"
grep -q '^STATEMENTS_WEEKLY_BOOK_OPENED=' "$SEALED" || fail "weekly book opened date not sealed though the compose forwards it"
grep -q 'STATEMENTS_WEEKLY_BOOK_ID' "$WORK/out-dry.txt" || fail "weekly key not listed among the sealed keys"
grep 'not sealed' "$WORK/out-dry.txt" | grep -q 'STATEMENTS_WEEKLY' && fail "weekly keys still reported as not sealed"
CVMC="$SUBROSA_OUT_DIR/99901/phala-compose.yaml"
grep -q 'image: registry.example/subrosa/subrosa-enclave@sha256:[0-9a-f]\{64\}$' "$CVMC" || fail "image not pinned by digest with the registry"
grep -q 'image: subrosa-enclave@' "$CVMC" && fail "a bare image name is left"
ok "dry run sends nothing and builds a 600 sealed env and a digest-pinned compose"

# 5. bad operator file: names the variable, never its value; a 644 file is refused
setup_inputs
printf 'ENCLAVE_BOT_TOKEN_SHA256=%s\n' "$RPC_MARK" >> "$WORK/phala/99901.operator.env"
run "$WORK/out-badvar.txt" && fail "bad token hash accepted"
grep -q 'ENCLAVE_BOT_TOKEN_SHA256' "$WORK/out-badvar.txt" || fail "bad variable not named"
setup_inputs; chmod 644 "$WORK/phala/99901.operator.env"
run "$WORK/out-mode.txt" && fail "644 operator env accepted"
grep -q 'mode 600' "$WORK/out-mode.txt" || fail "mode message missing"
ok "config errors name the variable and refuse a loose file"

# 5b. D84: the edge secret hash is sealed for the trading enclave; missing, malformed, or a compose that does not
# forward it is refused by name (a NET=mainnet enclave refuses to boot without it)
setup_inputs
run "$WORK/out-edge.txt" || fail "dry run with the edge hash failed: $(cat "$WORK/out-edge.txt")"
grep -qxF "ENCLAVE_EDGE_SECRET_SHA256=$EDGE_HASH" "$WORK/phala/99901.sealed.env" || fail "edge hash not sealed as given"
grep -q 'ENCLAVE_EDGE_SECRET_SHA256' "$WORK/out-edge.txt" || fail "edge hash not listed among the sealed keys"
grep 'not sealed' "$WORK/out-edge.txt" | grep -q 'ENCLAVE_EDGE_SECRET_SHA256' && fail "edge hash reported as not sealed"
grep -q '^STATEMENTS_CORS_ORIGINS=' "$WORK/phala/99901.sealed.env" && fail "a CORS value was sealed though the operator env did not set it"
EDGE_OPF="$WORK/phala/99901.operator.env"
setup_inputs; /usr/bin/grep -v '^ENCLAVE_EDGE_SECRET_SHA256=' "$EDGE_OPF" > "$EDGE_OPF.t"; cat "$EDGE_OPF.t" > "$EDGE_OPF"; rm -f "$EDGE_OPF.t"
run "$WORK/out-edge-none.txt" && fail "mainnet without the edge hash passed"
grep -q 'ENCLAVE_EDGE_SECRET_SHA256 must be the sha256' "$WORK/out-edge-none.txt" || fail "missing edge hash not named: $(cat "$WORK/out-edge-none.txt")"
[ ! -f "$WORK/phala/99901.sealed.env" ] || fail "a sealed env was written without the edge hash"
setup_inputs; /usr/bin/sed "s/^ENCLAVE_EDGE_SECRET_SHA256=.*/ENCLAVE_EDGE_SECRET_SHA256=${RPC_MARK}/" "$EDGE_OPF" > "$EDGE_OPF.new" \
  && cat "$EDGE_OPF.new" > "$EDGE_OPF" && rm -f "$EDGE_OPF.new"   # portable in-place edit that keeps the file's 600 mode
run "$WORK/out-edge-bad.txt" && fail "a malformed edge hash passed"
grep -q 'ENCLAVE_EDGE_SECRET_SHA256' "$WORK/out-edge-bad.txt" || fail "malformed edge hash not named"
NOEDGE="$WORK/compose-noedge.yaml"
/usr/bin/grep -v 'ENCLAVE_EDGE_SECRET_SHA256' "$APP_DIR/compose.yaml" > "$NOEDGE"
setup_inputs; /usr/bin/grep -v '^ENCLAVE_EDGE_SECRET_SHA256=' "$EDGE_OPF" > "$EDGE_OPF.t"; cat "$EDGE_OPF.t" > "$EDGE_OPF"; rm -f "$EDGE_OPF.t"
T_COMPOSE="$NOEDGE" run "$WORK/out-edge-compose.txt" && fail "a compose without the edge hash forward passed"
grep -q 'does not forward ENCLAVE_EDGE_SECRET_SHA256' "$WORK/out-edge-compose.txt" || fail "compose edge blocker not named: $(cat "$WORK/out-edge-compose.txt")"
ok "D84: the edge secret hash is sealed; missing, malformed or not forwarded is refused by name"

# 6. a compose that does not forward ENCLAVE_MAINNET_PROOFS: a mainnet enclave would refuse to boot
setup_inputs
T_COMPOSE="$NOPROOFS" run "$WORK/out-proofs.txt" && fail "compose without the proofs file passed"
grep -q 'ENCLAVE_MAINNET_PROOFS' "$WORK/out-proofs.txt" || fail "proofs blocker not named"
ok "a compose a mainnet enclave cannot boot from is refused"

# 6b. the proofs: inline JSON sealed exactly as given; path and inline together, neither, or loose JSON are refused
OPF="$WORK/phala/99901.operator.env"
setup_inputs
run "$WORK/out-pj.txt" || fail "inline proofs dry run failed: $(cat "$WORK/out-pj.txt")"
grep -qxF "ENCLAVE_MAINNET_PROOFS_JSON=$PROOFS_JSON" "$WORK/phala/99901.sealed.env" || fail "inline proofs not sealed as given"
grep -qF 'VERIFIED' "$WORK/out-pj.txt" && fail "a proofs value reached the output"
setup_inputs; printf 'ENCLAVE_MAINNET_PROOFS=/data/mainnet-proofs.json\n' >> "$OPF"
run "$WORK/out-pboth.txt" && fail "path and inline proofs together passed"
grep -q 'not both' "$WORK/out-pboth.txt" || fail "both-set blocker not named"
setup_inputs; /usr/bin/grep -v '^ENCLAVE_MAINNET_PROOFS_JSON=' "$OPF" > "$OPF.t"; cat "$OPF.t" > "$OPF"; rm -f "$OPF.t"
run "$WORK/out-pnone.txt" && fail "no proofs passed"
grep -q 'ENCLAVE_MAINNET_PROOFS_JSON is not set' "$WORK/out-pnone.txt" || fail "missing-proofs blocker not named"
printf 'ENCLAVE_MAINNET_PROOFS=/data/mainnet-proofs.json\n' >> "$OPF"
run "$WORK/out-ppath.txt" || fail "the path option alone was refused: $(cat "$WORK/out-ppath.txt")"
for bad in '{"hl-tradexyz":"VERIFIED","hl-kinetiq":"verified"}' '{"hl-tradexyz":"VERIFIED","hl-kinetiq":"VERIFIED","hl-x":"VERIFIED"}' \
    '{"hl-tradexyz":"VERIFIED"}' '["hl-tradexyz","hl-kinetiq"]' '{"hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED"}' '{not json'; do
  setup_inputs; /usr/bin/grep -v '^ENCLAVE_MAINNET_PROOFS_JSON=' "$OPF" > "$OPF.t"; cat "$OPF.t" > "$OPF"; rm -f "$OPF.t"
  printf 'ENCLAVE_MAINNET_PROOFS_JSON=%s\n' "$bad" >> "$OPF"
  run "$WORK/out-pbad.txt" && fail "loose proofs JSON passed: $bad"
  grep -q 'ENCLAVE_MAINNET_PROOFS_JSON must be' "$WORK/out-pbad.txt" || fail "loose proofs blocker not named"
done
ok "mainnet proofs: inline JSON sealed, the path still works, both or neither or loose JSON refused"

# 7. apply: deploy flags, no plain env, encrypted env pushed, health and attestation checked, record written
setup_inputs
run "$WORK/out-dry2.txt" || fail "dry run failed"
run "$WORK/out-apply.txt" --apply || fail "apply failed: $(cat "$WORK/out-apply.txt")"
DL="$(grep '^deploy' "$STATE/argv.log")"
for flag in "-c $CVMC" "-n subrosa-enclave" "-t tdx.medium" "--disk-size 20G" "--no-public-logs" "--secure-time" "--wait"; do
  case " $DL " in *" $flag "*) ;; *) fail "deploy lacks '$flag': $DL" ;; esac
done
case " $DL " in *" -e "*|*" --env "*) fail "deploy sent a plain env: $DL" ;; esac
grep -q "^envs encrypt subrosa-enclave -n -e $SEALED$" "$STATE/argv.log" || fail "env not encrypted from the sealed file: $(cat "$STATE/argv.log")"
grep -q '^envs update subrosa-enclave --encrypted-env e1e2e3e4$' "$STATE/argv.log" || fail "encrypted env not pushed"
grep -q '^envs update.* -e ' "$STATE/argv.log" && fail "envs update used a plain -e"
grep -q 'https://stub-8787.example/v1/health' "$STATE/curl.log" || fail "health not read at the public URL"
REC="$DEPLOY_DIR/99901.enclave.json"
[ "$(/usr/bin/jq -r .url "$REC")" = "https://stub-8787.example" ] || fail "record url"
[ "$(/usr/bin/jq -r .composeHash "$REC")" = "$HASH_OK" ] || fail "record composeHash"
[ "$(/usr/bin/jq -r .enclaveUrl "$REC")" = "https://stub-8787.example" ] || fail "record enclaveUrl: $(cat "$REC")"
[ "$(/usr/bin/jq -r .statementsUrl "$REC")" = "https://stub-8790.example" ] || fail "record statementsUrl: $(cat "$REC")"
grep -q 'https://stub-8790.example/v1/epochs/latest' "$STATE/curl.log" || fail "statements not health-checked at its gateway URL"
grep -q 'stub-8790.example/v1/health' "$STATE/curl.log" && fail "the enclave health was read at the statements URL"
ok "apply deploys tdx.medium 20G with private logs, seals the env by encryption and records url and compose hash"
ok "D83: apply picks each port's gateway URL, health-checks both and records enclaveUrl and statementsUrl"

# 7b. D83: no public_urls entry: the URLs are built from app_id and gateway_domain (https://<app_id>-<port>.<gateway>)
setup_inputs; rm -f "$REC"
run "$WORK/out-dry4.txt" || fail "dry run failed"
STUB_PUBLIC_URLS='[]' STUB_APP_ID="app_0a1b2c" STUB_GW_DOMAIN="dstack-stub.example" run "$WORK/out-built.txt" --apply \
  || fail "apply with app_id and gateway_domain failed: $(cat "$WORK/out-built.txt")"
[ "$(/usr/bin/jq -r .enclaveUrl "$REC")" = "https://0a1b2c-8787.dstack-stub.example" ] || fail "built enclaveUrl: $(cat "$REC")"
[ "$(/usr/bin/jq -r .statementsUrl "$REC")" = "https://0a1b2c-8790.dstack-stub.example" ] || fail "built statementsUrl: $(cat "$REC")"
ok "D83: without public_urls the gateway URLs come from app_id and gateway_domain"

# 7c. D83: the statements port missing, a plain-http or pathful URL, or a wrong book: apply fails and writes no record
for case_ in 'nostmt|[{"app":"https://stub-8787.example","instance":""}]|no gateway URL for port 8790' \
    'http|[{"app":"http://stub-8790.example","instance":""},{"app":"https://stub-8787.example","instance":""}]|no gateway URL for port 8790' \
    'path|[{"app":"https://stub-8790.example/x","instance":""},{"app":"https://stub-8787.example","instance":""}]|no gateway URL for port 8790' \
    'inject|[{"app":"https://stub-8790.example {","instance":""},{"app":"https://stub-8787.example","instance":""}]|no gateway URL for port 8790' \
    'newline|[{"app":"https://stub-8790.example\nrespond 200","instance":""},{"app":"https://stub-8787.example","instance":""}]|no gateway URL for port 8790' \
    'noencl|[{"app":"https://stub-8790.example","instance":""}]|no gateway URL for port 8787'; do
  name="${case_%%|*}"; rest="${case_#*|}"; urls="${rest%|*}"; want="${rest##*|}"
  setup_inputs; rm -f "$REC"
  run "$WORK/out-dry5.txt" || fail "dry run failed"
  STUB_PUBLIC_URLS="$urls" run "$WORK/out-url-$name.txt" --apply && fail "apply passed with $name"
  grep -q "$want" "$WORK/out-url-$name.txt" || fail "$name: '$want' missing: $(cat "$WORK/out-url-$name.txt")"
  [ ! -f "$REC" ] || fail "record written in case $name"
done
setup_inputs; rm -f "$REC"
run "$WORK/out-dry6.txt" || fail "dry run failed"
STUB_BOOK="0x$(printf '%064d' 5)" run "$WORK/out-book.txt" --apply && fail "apply passed with a statements book mismatch"
grep -q 'statements health mismatch' "$WORK/out-book.txt" || fail "book mismatch message missing: $(cat "$WORK/out-book.txt")"
[ ! -f "$REC" ] || fail "record written after a statements mismatch"
ok "D83: a missing, plain-http, pathful or malformed gateway URL or a wrong statements book writes no record"

# 7d. D83: a compose that publishes no statements port is refused at the dry run
setup_inputs
NOPORT="$WORK/compose-noport.yaml"
/usr/bin/grep -v '"8790:8790"' "$APP_DIR/compose.yaml" > "$NOPORT"
T_COMPOSE="$NOPORT" run "$WORK/out-noport.txt" && fail "compose without the statements port passed"
grep -q 'does not publish port 8790' "$WORK/out-noport.txt" || fail "port blocker not named: $(cat "$WORK/out-noport.txt")"
ok "D83: a compose without the published statements port is refused"

# back to the state test 8 expects: a deployed CVM named subrosa-enclave
setup_inputs; run "$WORK/out-dry7.txt" || fail "dry run failed"; run "$WORK/out-apply2.txt" --apply || fail "re-apply failed"

# 8. an existing CVM of the same name is refused (no silent update)
run "$WORK/out-exists.txt" --apply && fail "apply over an existing CVM passed"
grep -q 'already exists' "$WORK/out-exists.txt" || fail "exists message missing"
ok "an existing CVM is never overwritten"

# 9. health mismatch fails and writes no record
for v in "STUB_HEALTH_HASH=ffff$(printf '%060d' 3)" "STUB_HEALTH_VERSION=9.9.9"; do
  setup_inputs; rm -f "$DEPLOY_DIR/99901.enclave.json"
  run "$WORK/out-dry3.txt" || fail "dry run failed"
  export "${v%%=*}=${v#*=}"
  run "$WORK/out-mismatch.txt" --apply && fail "apply passed with $v"
  unset "${v%%=*}"
  grep -q 'health mismatch' "$WORK/out-mismatch.txt" || fail "mismatch message missing: $(cat "$WORK/out-mismatch.txt")"
  [ ! -f "$DEPLOY_DIR/99901.enclave.json" ] || fail "record written after a mismatch"
done
ok "a health composeHash or version mismatch fails and writes nothing"

# 11. D86 --upgrade: compose only on the LINKED CVM (sealed /data and the encrypted env stay), never creates or deletes
HASH_NEW="beef00$(printf '%058d' 2)"
REC="$DEPLOY_DIR/99901.enclave.json"
up_reset() { # a running CVM at HASH_OK, the record linking it, a fresh argv log
  rm -f "$STATE/hash" "$STATE/argv.log"; touch "$STATE/deployed"
  printf '{"chainId":99901,"cvm":"subrosa-enclave","enclaveUrl":"https://stub-8787.example","statementsUrl":"https://stub-8790.example","composeHash":"%s"}\n' "$HASH_OK" > "$REC"
}
no_send() { ! grep -q -- '--cvm-id' "$STATE/argv.log" 2>/dev/null || fail "$1: an update was sent"; }

up_reset; rm -f "$REC"
code=0; run "$WORK/out-up-norec.txt" --upgrade || code=$?; [ "$code" = 1 ] || fail "upgrade without an enclave record did not exit 1"
grep -q "no enclave record" "$WORK/out-up-norec.txt" || fail "no-record message missing: $(cat "$WORK/out-up-norec.txt")"
no_send "no record"
up_reset; /usr/bin/jq '.cvm = "other-cvm"' "$REC" > "$REC.t" && mv "$REC.t" "$REC"
run "$WORK/out-up-other.txt" --upgrade && fail "upgrade of an unlinked CVM passed"
grep -q "only moves the linked CVM" "$WORK/out-up-other.txt" || fail "unlinked message missing"
no_send "unlinked"
up_reset; rm -f "$STATE/deployed"
code=0; run "$WORK/out-up-nocvm.txt" --upgrade || code=$?; [ "$code" = 1 ] || fail "upgrade with no CVM did not exit 1"
grep -q "never creates one" "$WORK/out-up-nocvm.txt" || fail "no-CVM message missing: $(cat "$WORK/out-up-nocvm.txt")"
grep -q '^deploy' "$STATE/argv.log" && fail "upgrade with no CVM called deploy"
up_reset
code=0; STUB_LOGGED_IN=0 run "$WORK/out-up-loggedout.txt" --upgrade || code=$?; [ "$code" = 1 ] || fail "logged-out upgrade did not exit 1"
no_send "logged out"
ok "upgrade: no record, an unlinked CVM, no CVM or logged out stop with exit 1 and send nothing"

up_reset
STUB_NEXT_HASH="$HASH_NEW" STUB_HEALTH_HASH="$HASH_NEW" run "$WORK/out-up-ok.txt" --upgrade || fail "upgrade failed: $(cat "$WORK/out-up-ok.txt")"
D_LINE="$(grep '^deploy' "$STATE/argv.log")"
[ "$(printf '%s\n' "$D_LINE" | wc -l | tr -d ' ')" = 1 ] || fail "upgrade called deploy more than once"
case "$D_LINE" in "deploy --cvm-id subrosa-enclave -c $OUT_DIR/99901/phala-compose.yaml --wait") ;; *) fail "upgrade deploy argv: $D_LINE" ;; esac
for bad in ' -e ' '--env' 'confirm-data-wipe' ' -n ' ' -t ' 'disk-size' 'secure-time' 'delete' 'envs '; do
  grep -qF -- "$bad" "$STATE/argv.log" && fail "upgrade sent '$bad': $(cat "$STATE/argv.log")"
done
[ "$(/usr/bin/jq -r .composeHash "$REC")" = "$HASH_NEW" ] || fail "record composeHash not updated"
[ "$(/usr/bin/jq -r .previousComposeHash "$REC")" = "$HASH_OK" ] || fail "record previousComposeHash missing"
[ "$(/usr/bin/jq -r .enclaveUrl "$REC")" = "https://stub-8787.example" ] || fail "record lost enclaveUrl"
/usr/bin/jq -r .image "$REC" | grep -Eq '^registry.example/subrosa/subrosa-enclave@sha256:[0-9a-f]{64}$' || fail "record image not pinned by digest"
grep -q "^UPGRADED composeHash=$HASH_NEW digest=sha256:" "$WORK/out-up-ok.txt" || fail "no UPGRADED line"
ok "upgrade: compose only on the linked CVM (no env, no create flags, no data wipe), health and attestation, record updated"

# a curl whose statements book changes once the CVM runs the new compose (sealed /data lost)
cat > "$BIN/curl-book" <<EOF
#!/bin/bash
case "\$*" in
  *-8790.*/v1/epochs/latest*) b="$BOOK_OK"; [ -s "$STATE/hash" ] && b="0x$(printf '%064d' 9)"
                              printf '{"bookId":"%s","epoch":null}\n' "\$b"; exit 0 ;;
esac
printf '{"ok":true,"version":"%s","composeHash":"%s","now":1}\n' "$VERSION" "$HASH_NEW"
EOF
chmod 755 "$BIN/curl-book"
for case_ in deployfail health version book attest; do
  up_reset; cp "$REC" "$WORK/rec.before"
  e="STUB_NEXT_HASH=$HASH_NEW STUB_HEALTH_HASH=$HASH_NEW"
  case "$case_" in
    deployfail) e="$e STUB_UPGRADE_FAIL=1" ;;
    health) e="STUB_NEXT_HASH=$HASH_NEW" ;;
    version) e="$e STUB_HEALTH_VERSION=0.0.0-wrong" ;;
    book) e="$e PHALA_CURL=$BIN/curl-book" ;;
    attest) e="$e STUB_ATT_HASH=dead" ;;
  esac
  code=0
  if [ "$case_" = book ]; then
    env $e PATH="$BIN:/usr/bin:/bin" STUB_PUBLIC_URLS="$URLS_OK" PHALA_NPX="$BIN/npx" SUBROSA_PHALA_DIR="$WORK/phala" \
      SUBROSA_PHALA_COMPOSE="$COMPOSE" PHALA_IMAGE_REPO="registry.example/subrosa/subrosa-enclave" PHALA_HEALTH_TRIES=2 \
      PHALA_HEALTH_SLEEP=0 /bin/bash "$SCRIPT" --upgrade > "$WORK/out-up-$case_.txt" 2>&1 || code=$?
  else
    ( export $e; run "$WORK/out-up-$case_.txt" --upgrade ) || code=$?
  fi
  [ "$code" = 3 ] || fail "upgrade $case_: exit $code, want 3 (sent, check failed): $(cat "$WORK/out-up-$case_.txt")"
  grep -q "the update was sent\|failed after it was sent" "$WORK/out-up-$case_.txt" || fail "upgrade $case_: no sent-and-failed message"
  cmp -s "$REC" "$WORK/rec.before" || fail "upgrade $case_ changed the record"
done
ok "upgrade: a failed send, health hash, version, statements book or attestation exits 3 and keeps the record"

# 10. teardown prints the delete command only
: > "$STATE/argv.log"
run "$WORK/out-teardown.txt" --teardown || fail "teardown failed"
grep -q "phala@$PIN cvms delete subrosa-enclave" "$WORK/out-teardown.txt" || fail "delete command not printed"
[ ! -s "$STATE/argv.log" ] || fail "teardown called the CLI"
ok "teardown prints the delete command and runs nothing"

no_secrets
ok "no secret value in any output or CLI argument"
pass
