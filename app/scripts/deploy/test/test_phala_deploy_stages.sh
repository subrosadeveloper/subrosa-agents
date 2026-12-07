#!/bin/bash
# The launch split (2026-12-07): the books need the reporter address, which exists only inside the CVM, and the
# reporter needs the books. phala-deploy.sh --stage1/--stage1-apply puts the CVM up with a sentinel book id and reads
# the reporter address from its logs; --books/--books-apply reseals the SAME CVM with the real books env and restarts
# it. A stub Phala CLI and a stub curl stand in for Phala Cloud: nothing is sent anywhere.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
SCRIPT="$D_DIR/phala-deploy.sh"
PIN="$(/usr/bin/sed -n 's/^PHALA_PIN="\(.*\)"$/\1/p' "$SCRIPT")"
[ -n "$PIN" ] || fail "no PHALA_PIN line"
APP_DIR="$(cd "$D_DIR/../.." && pwd -P)"
VERSION="$(/usr/bin/jq -r .version "$APP_DIR/package.json")"
HASH_OK="c0ffee$(printf '%058d' 1)"
SENTINEL="0x$(printf '%063d' 0)1"
BOOK="0x$(printf '%064d' 7)"; WEEKLY="0x$(printf '%064d' 8)"
REP="0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"; REP2="0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"
URLS='[{"app":"https://stub-8790.example","instance":""},{"app":"https://stub-8787.example","instance":""}]'
MARK="sent""inel"; DB_MARK="${MARK}db$$"; RPC_MARK="${MARK}rpc$$"
OP_HASH="aa$(printf '%062d' 7)"; BOT_HASH="bb$(printf '%062d' 9)"; EDGE_HASH="ee$(printf '%062d' 5)"

BIN="$WORK/bin"; STATE="$WORK/stub"; mkdir -p "$BIN" "$STATE"
cat > "$BIN/npx" <<EOF
#!/bin/bash
[ "\$1" = "-y" ] && [ "\$2" = "phala@$PIN" ] || { echo "stub: unpinned call" >&2; exit 97; }
shift 2
printf '%s\n' "\$*" >> "$STATE/argv.log"
case "\$1 \${2:-}" in
  "status "*) echo "Logged in as stub-user"; exit 0 ;;
  "deploy "*) touch "$STATE/deployed"; echo "CVM created"; exit 0 ;;
  "envs encrypt") f=""; while [ \$# -gt 0 ]; do [ "\$1" = "-e" ] && f="\$2"; shift; done
                  [ "\$(/usr/bin/stat -f %Lp "\$f")" = 600 ] || { echo "stub: env file not 600" >&2; exit 2; }
                  cp "\$f" "$STATE/pushed.env"; printf 'e1e2e3e4'; exit 0 ;;
  "envs update") touch "$STATE/env-updated"; exit 0 ;;
  "cvms restart") cp "$STATE/pushed.env" "$STATE/running.env"; exit 0 ;;
  "cvms logs") case " \$* " in *" --container "*) [ "\${STUB_LOGS_BY_CONTAINER:-1}" = 1 ] || exit 0 ;; esac
               printf '%b' "\${STUB_LOGS:-}"; exit 0 ;;
  "cvms get") [ -f "$STATE/deployed" ] || { echo "CVM not found" >&2; exit 1; }
              printf '{"name":"subrosa-enclave","compose_hash":"%s","public_urls":%s}\n' "\${STUB_CVM_HASH:-$HASH_OK}" '$URLS'; exit 0 ;;
  "cvms attestation") printf '{"app_compose_hash":"%s"}\n' "\${STUB_CVM_HASH:-$HASH_OK}"; exit 0 ;;
  *) echo "stub: unexpected \$*" >&2; exit 3 ;;
esac
EOF
# the statements service answers only once a restart brought the real books env (stage 1: the reporter refuses)
cat > "$BIN/curl" <<EOF
#!/bin/bash
printf '%s\n' "\$*" >> "$STATE/curl.log"
g() { /usr/bin/awk -F= -v k="\$1" '\$1 == k { print substr(\$0, length(k) + 2) }' "$STATE/running.env"; }
case "\$*" in
  *-8790.*/v1/weekly/epochs/latest*) [ -f "$STATE/running.env" ] || exit 22; printf '{"bookId":"%s"}\n' "\${STUB_WEEKLY:-\$(g STATEMENTS_WEEKLY_BOOK_ID)}"; exit 0 ;;
  *-8790.*/v1/epochs/latest*) [ -f "$STATE/running.env" ] || exit 22; printf '{"bookId":"%s"}\n' "\$(g STATEMENTS_BOOK_ID)"; exit 0 ;;
esac
printf '{"ok":true,"version":"%s","composeHash":"%s"}\n' "$VERSION" "\${STUB_CVM_HASH:-$HASH_OK}"
EOF
chmod 755 "$BIN/npx" "$BIN/curl"

setup() { # deploy record, operator env, no books env, no CVM
  rm -rf "$WORK/phala" "$STATE"/* "$DEPLOY_DIR"/*; mkdir -p "$WORK/phala"
  printf '{"chainId":99901,"addresses":{},"commit":"abc"}\n' > "$DEPLOY_DIR/99901.json"
  ( umask 077; printf 'ENCLAVE_OPERATOR_TOKEN_SHA256=%s\nENCLAVE_BOT_TOKEN_SHA256=%s\nREGION_MODE=header\nREGION_TRUSTED_PROXIES=10.0.0.0/8\nSTATEMENTS_RPC_URL=https://rpc.example/v2/%s\nSTATEMENTS_DATABASE_URL=postgres://u:%s@db.internal/s\nENCLAVE_MAINNET_PROOFS_JSON={"hl-tradexyz":"VERIFIED","hl-kinetiq":"VERIFIED"}\nENCLAVE_EDGE_SECRET_SHA256=%s\n' \
    "$OP_HASH" "$BOT_HASH" "$RPC_MARK" "$DB_MARK" "$EDGE_HASH" > "$WORK/phala/99901.operator.env" )
}
books() { printf 'STATEMENTS_BOOK_ID=%s\nSTATEMENTS_BOOK_OPENED=2026-12-07\nSTATEMENTS_WEEKLY_BOOK_ID=%s\nSTATEMENTS_WEEKLY_BOOK_OPENED=2026-12-07\n' "$1" "$2" > "$DEPLOY_DIR/99901.books.env"; }
run() { local out="$1"; shift
  env PATH="$BIN:/usr/bin:/bin" PHALA_NPX="$BIN/npx" PHALA_CURL="$BIN/curl" SUBROSA_PHALA_DIR="$WORK/phala" \
    PHALA_IMAGE_REPO="registry.example/subrosa/subrosa-enclave" PHALA_HEALTH_TRIES=2 PHALA_HEALTH_SLEEP=0 \
    /bin/bash "$SCRIPT" "$@" > "$out" 2>&1; }
REC="$DEPLOY_DIR/99901.enclave.json"
SEALED="$WORK/phala/99901.sealed.env"
cnt() { /usr/bin/grep -c "$1" "$STATE/argv.log" || true; }

# 1. the one-shot path still needs the books env; stage 1 does not, and seals the sentinel (weekly off)
setup
run "$WORK/out-plain.txt" --dry-run && fail "plain dry run passed without a books env"
grep -q "no books env" "$WORK/out-plain.txt" || fail "plain dry run: no books env message missing"
rm -f "$STATE/argv.log"; run "$WORK/out-s1dry.txt" --stage1 || fail "stage 1 dry run failed: $(cat "$WORK/out-s1dry.txt")"
grep -q "^STATEMENTS_BOOK_ID=$SENTINEL\$" "$SEALED" || fail "stage 1 did not seal the sentinel book id"
grep -q '^STATEMENTS_WEEKLY' "$SEALED" && fail "stage 1 sealed a weekly book"
grep -q "Next: --stage1-apply" "$WORK/out-s1dry.txt" || fail "stage 1 dry run: next step missing"
[ "$(cat "$STATE/argv.log")" = "status" ] || fail "stage 1 dry run called more than status: $(cat "$STATE/argv.log")"
ok "stage 1 dry run: no books env needed, sentinel book id sealed, weekly off, only 'status' sent"

# 2. stage 1 apply needs its own dry run (the plain dry-run stamp does not count)
setup; books "$BOOK" "$WEEKLY"; run "$WORK/out-p.txt" --dry-run || fail "plain dry run failed"
run "$WORK/out-s1nodry.txt" --stage1-apply && fail "stage 1 apply ran on the plain dry run's stamp"
grep -q "run --stage1 first" "$WORK/out-s1nodry.txt" || fail "stage 1 apply: dry-run refusal missing: $(cat "$WORK/out-s1nodry.txt")"
[ "$(cnt '^deploy')" = 0 ] || fail "deployed without a stage 1 dry run"
ok "stage 1 apply needs a stage 1 dry run"

# 3. stage 1 apply: CVM created, env pushed, no restart, statements not required, reporter from the logs, record stage 1
setup; run "$WORK/o.txt" --stage1 || fail "stage 1 dry run failed"
STUB_LOGS="refusing to start: startup error\nstatements reporter=$REP\nstatements reporter=$REP\n" run "$WORK/out-s1.txt" --stage1-apply \
  || fail "stage 1 apply failed: $(cat "$WORK/out-s1.txt")"
[ "$(cnt '^deploy ')" = 1 ] && [ -f "$STATE/env-updated" ] || fail "stage 1: no deploy or no env push"
[ "$(cnt '^cvms restart')" = 0 ] || fail "stage 1 restarted the CVM"
[ "$(/usr/bin/jq -r '.stage, .reporter, .composeHash' "$REC" | tr '\n' ' ')" = "1 $REP $HASH_OK " ] || fail "stage 1 record wrong: $(cat "$REC")"
grep -q "STAGE1 reporter=$REP composeHash=$HASH_OK" "$WORK/out-s1.txt" || fail "stage 1: summary line missing"
grep -q "04-safe-books.sh $REP $HASH_OK\$" "$WORK/out-s1.txt" || fail "stage 1: the Safe books command missing"
ok "stage 1 apply: CVM up, enclave health only, reporter $REP read from the logs, record stage 1, Safe books command printed"

# 4. the reporter line: read from all containers when the named one is empty; two addresses or none refuse
setup; run "$WORK/o.txt" --stage1 >/dev/null
STUB_LOGS_BY_CONTAINER=0 STUB_LOGS="statements reporter=$REP\n" run "$WORK/out-s1all.txt" --stage1-apply || fail "stage 1 apply (all containers) failed: $(cat "$WORK/out-s1all.txt")"
[ "$(/usr/bin/jq -r .reporter "$REC")" = "$REP" ] || fail "reporter not found across containers"
setup; run "$WORK/o.txt" --stage1 >/dev/null
STUB_LOGS="statements reporter=$REP\nstatements reporter=$REP2\n" run "$WORK/out-s1two.txt" --stage1-apply && fail "two reporter addresses passed"
grep -q "2 different reporter addresses" "$WORK/out-s1two.txt" || fail "two-address message missing"
[ ! -f "$REC" ] || fail "a record was written with two reporter addresses"
setup; run "$WORK/o.txt" --stage1 >/dev/null
STUB_LOGS="refusing to start: startup error\n" run "$WORK/out-s1none.txt" --stage1-apply && fail "no reporter line passed"
grep -q "no 'statements reporter=' line" "$WORK/out-s1none.txt" || fail "no-reporter message missing"
[ ! -f "$REC" ] || fail "a record was written without a reporter"
ok "reporter line: all-container fallback works; two addresses or none refuse and write no record"

# 5. --books needs the stage 1 record and both real books
setup; books "$BOOK" "$WEEKLY"
run "$WORK/out-b-norec.txt" --books && fail "--books ran without a stage 1 record"
grep -q "run --stage1-apply first" "$WORK/out-b-norec.txt" || fail "--books: no-record message missing"
run "$WORK/o.txt" --stage1 >/dev/null; STUB_LOGS="statements reporter=$REP\n" run "$WORK/o2.txt" --stage1-apply || fail "stage 1 apply failed"
printf 'STATEMENTS_BOOK_ID=%s\nSTATEMENTS_BOOK_OPENED=2026-12-07\n' "$BOOK" > "$DEPLOY_DIR/99901.books.env"
run "$WORK/out-b-noweekly.txt" --books && fail "--books passed with no weekly book"
grep -q "STATEMENTS_WEEKLY_BOOK_ID is missing" "$WORK/out-b-noweekly.txt" || fail "--books: weekly-missing message missing"
books "$SENTINEL" "$WEEKLY"; run "$WORK/out-b-sent.txt" --books && fail "--books passed with the sentinel"
grep -q "is the stage 1 sentinel" "$WORK/out-b-sent.txt" || fail "--books: sentinel message missing"
ok "--books refuses without the stage 1 record, without the weekly book, or with the sentinel"

# 6. --books-apply: same CVM (no deploy), env pushed then restart, daily and weekly book ids checked, record stage 2
books "$BOOK" "$WEEKLY"
run "$WORK/out-b-nodry.txt" --books-apply && fail "--books-apply ran without a --books dry run"
run "$WORK/out-bdry.txt" --books || fail "--books dry run failed: $(cat "$WORK/out-bdry.txt")"
grep -q "^STATEMENTS_BOOK_ID=$BOOK\$" "$SEALED" && grep -q "^STATEMENTS_WEEKLY_BOOK_ID=$WEEKLY\$" "$SEALED" || fail "--books did not seal the real books"
STUB_CVM_HASH="d00d$(printf '%060d' 3)" run "$WORK/out-b-hash.txt" --books-apply && fail "--books-apply ran on a changed compose hash"
grep -q "the books were opened for that build" "$WORK/out-b-hash.txt" || fail "changed-hash message missing"
[ "$(cnt '^cvms restart')" = 0 ] || fail "restarted on a changed compose hash"
STUB_WEEKLY="0x$(printf '%064d' 9)" run "$WORK/out-b-wk.txt" --books-apply && fail "--books-apply passed a weekly mismatch"
grep -q "weekly/epochs/latest" "$WORK/out-b-wk.txt" || fail "weekly mismatch message missing"
[ "$(/usr/bin/jq -r .stage "$REC")" = 1 ] || fail "a failed --books-apply moved the record"
run "$WORK/out-b.txt" --books-apply || fail "--books-apply failed: $(cat "$WORK/out-b.txt")"
[ "$(cnt '^deploy ')" = 1 ] || fail "--books-apply deployed a CVM"
[ "$(cnt '^cvms restart subrosa-enclave')" -ge 1 ] || fail "--books-apply did not restart the CVM"
[ "$(/usr/bin/jq -r '.stage, .reporter, .composeHash, .bookId, .weeklyBookId' "$REC" | tr '\n' ' ')" = "2 $REP $HASH_OK $BOOK $WEEKLY " ] || fail "stage 2 record wrong: $(cat "$REC")"
grep -q "weekly live" "$WORK/out-b.txt" || fail "weekly live line missing"
run "$WORK/out-b-again.txt" --books && fail "--books ran twice"
grep -q "is not at stage 1" "$WORK/out-b-again.txt" || fail "second --books message missing"
ok "--books-apply: same CVM, env pushed and restarted, daily and weekly books healthy, record stage 2 (reporter and compose hash kept)"

for f in "$WORK"/out-*.txt "$STATE/argv.log"; do
  for s in "$DB_MARK" "$RPC_MARK" "$OP_HASH" "$BOT_HASH" "$EDGE_HASH"; do grep -qF "$s" "$f" && fail "secret leaked into $(basename "$f")"; done
done
ok "no secret value in any output or CLI argument"
pass
