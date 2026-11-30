#!/bin/bash
# Runs the spec's testnet checks (Backend 12 step 6-7, B:280-285; DEV-TIPS Testing, T:24 and T:63-66) against the
# staging stack from app/scripts/staging/up.sh, in order, and writes a markdown report: one line per check with
# PASS / FAIL / CANNOT, the spec line it stands for, and the evidence. CANNOT means only real Elysium testnet (or
# mainnet) can prove it; the line says why and what staging measured instead.
#   /bin/bash app/scripts/staging/checks.sh [--report FILE]   (default out/staging-report-<UTC date>.md)
# Fork only: every send goes to the local anvil (need_fork). One network call leaves this Mac: a single approveAgent
# POST to the Hyperliquid TESTNET exchange from a fresh, unfunded, in-memory master (its answer is recorded), plus
# read-only Hyperliquid info calls. No key is printed or written.
set -eu
. "$(cd "$(dirname "$0")" && pwd -P)/lib.sh"
REPORT=""
while [ $# -gt 0 ]; do case "$1" in --report) REPORT="$2"; shift 2 ;; -h|--help) sed -n '2,9p' "$0"; exit 0 ;; *) die "unknown option $1" ;; esac; done
load_staging
REPORT="${REPORT:-$STG_OUT/staging-report-$(date -u +%F).md}"
CK="$STG_OUT/checks"; rm -rf "$CK"; mkdir -p "$CK"
ROWS="$CK/fork-rows.tsv"; : > "$ROWS"   # fork lib rows (step_tx / expect_revert) for the on-chain sub-steps
LINES="$CK/lines.tsv"; : > "$LINES"
line() { printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" >> "$LINES"; say "$2  $1: $4" | cut -c1-200; } # line <check> <PASS|FAIL|CANNOT> <spec quote> <evidence>
sub_ok() { local before="$1"; [ "$(tail -n +"$((before + 1))" "$ROWS" | awk -F'\t' '$5!="ok"' | wc -l | tr -d ' ')" = 0 ]; }
nrows() { wc -l < "$ROWS" | tr -d ' '; }
APP_T() { (cd "$APP_DIR" && "$BUN" test "$@") > "$CK/bun-$(basename "$1" .ts).log" 2>&1; }
REG="$(jget "$DEPS" .addresses.AgentRegistry)"; FAC="$(jget "$DEPS" .addresses.AgentVaultFactory)"; BOARD="$(jget "$DEPS" .addresses.ReceiptBoard)"
STARTED="$(date -u '+%Y-%m-%d %H:%M UTC')"
# start from the state up.sh left (deploy, listings, W1.5 parts), so a second run sees the same chain as the first
"$CAST" rpc evm_revert "$SNAP" --rpc-url "$RPC" >/dev/null || die "snapshot $SNAP is gone: run down.sh and up.sh again"
SNAP="$("$CAST" rpc evm_snapshot --rpc-url "$RPC" | tr -d '"')"; sed -i '' "s/^SNAP=.*/SNAP=$SNAP/" "$SUBROSA_FORK_OUT/env.sh"
"$CAST" rpc anvil_setBalance "$(head -1 "$LOGS/relayer.out")" 0xDE0B6B3A7640000 --rpc-url "$RPC" >/dev/null
for v in "$SAFE" "$DEP" "$REPORTER_ADDR"; do impersonate "$v"; done

# ── 1. approveAgent expiry round trip (B:281, T:24) ──
"$BUN" "$STG_DIR/tools.ts" approve "$CK/approve.json" > /dev/null 2>"$CK/approve.err" || true
if [ "$("$JQ" -r .localPass "$CK/approve.json" 2>/dev/null)" = true ] && APP_T test/venues/hyperliquid/approval.expiry.test.ts; then
  line "approveAgent expiry round trip" PASS "B:281 \"approveAgent expiry round trip with the Elysium-keeper signer as submitter\"; T:24 \"Verify valid_until suffix encoding on testnet\"" \
    "signed by a fresh master, recovered to it; agentName ends \"valid_until <ms>\" = validUntil ($("$JQ" -r .validDays "$CK/approve.json") days, integer ms); approval.expiry tests pass. Hyperliquid TESTNET answered HTTP $("$JQ" -r .venue.status "$CK/approve.json"): $("$JQ" -r .venue.body "$CK/approve.json" | tr '\n|' '  ' | cut -c1-160)"
else line "approveAgent expiry round trip" FAIL "B:281, T:24" "$(cat "$CK/approve.json" "$CK/approve.err" 2>/dev/null | tr '\n|' '  ' | cut -c1-200)"; fi
line "approveAgent accepted by the venue, keeper as submitter" CANNOT "B:281 \"with the Elysium-keeper signer as submitter\"" \
  "the testnet exchange needs a master with a testnet deposit to accept an approve (answer above); no testnet funds (D78), and the keeper submitter exists only on Elysium testnet 99801"

# ── 2. bindHyperCoreAccount + CoreWriter intent + callback dedupe (B:282), on the fork's CoreWriter stub ──
b0="$(nrows)"; AREA="bind + intent"
M="$(new_actor)"; HL="$(new_actor)"; KEEP="$(new_actor)"; X="$(new_actor)"
expect_revert "intent before bind" 'NotBound()' "$M" "$CW" 'emitIntent(bytes)' 0x01
step_tx "bindAccount(hl, keeper)" 'eq "$("$CAST" call $CW "bindingOf(address)(address,address)" $M --rpc-url $RPC | head -1)" $HL && echo bound' -- "$M" "$CW" 'bindAccount(address,address)' "$HL" "$KEEP"
expect_revert "second bind" 'AlreadyBound()' "$M" "$CW" 'bindAccount(address,address)' "$X" "$KEEP"
step_tx "first intent (nonce 1)" 'echo emitted' -- "$M" "$CW" 'emitIntent(bytes)' 0x0102
expect_revert "callback by a stranger" 'NotRegistrar()' "$X" "$CW" 'settle(address,uint64,bool)' "$M" 1 true
step_tx "callback by the keeper" '[ "$(rd $CW "settled(address,uint64)(bool)" $M 1)" = true ] && echo settled' -- "$KEEP" "$CW" 'settle(address,uint64,bool)' "$M" 1 true
expect_revert "duplicate callback" 'AlreadySettled()' "$KEEP" "$CW" 'settle(address,uint64,bool)' "$M" 1 false
expect_revert "callback for an unknown nonce" 'UnknownNonce()' "$KEEP" "$CW" 'settle(address,uint64,bool)' "$M" 9 true
GDST="$(new_actor)"; mint_usdc "$GDST" 5000000
step_tx "gateway approve" 'echo ok' -- "$GDST" "$USDC" 'approve(address,uint256)' "$GW" 5000000
GWAL="$(new_actor)" # the venue deposit wallet, passed as a left-padded bytes32 account
step_tx "DepositWalletGateway.deposit 5 USDC to the deposit wallet" 'eq "$(bal $USDC $GWAL)" 5000000 && echo "wallet credited, nothing kept by the gateway"' -- "$GDST" "$GW" 'deposit(address,uint256,bytes32)' "$USDC" 5000000 "$("$CAST" abi-encode 'f(address)' "$GWAL")"
expect_revert "gateway refuses a non-address account" 'BadAccount()' "$GDST" "$GW" 'deposit(address,uint256,bytes32)' "$USDC" 1 "$("$CAST" keccak staging-account)"
if sub_ok "$b0" && (cd "$CONTRACTS" && "$HOME/.foundry/bin/forge" test --match-contract 'CoreWriterAndGateway|HyperCoreBind' > "$CK/forge-bind.log" 2>&1); then
  line "bindHyperCoreAccount + first intent + callback dedupe" PASS "B:282 \"bindHyperCoreAccount + first ElysiumCoreWriter intent emission + callback with escrow refund\"" \
    "on the fork's ElysiumCoreWriter stub: bind once, intent nonce 1, keeper callback settles, duplicate/stranger/unknown callbacks revert, gateway deposit; $(grep -o '[0-9]* tests passed' "$CK/forge-bind.log" | tail -1) (CoreWriterAndGateway, HyperCoreBind incl. vault bindHyperCoreAccount)"
else line "bindHyperCoreAccount + first intent + callback dedupe" FAIL "B:282" "$(tail -n +"$((b0 + 1))" "$ROWS" | awk -F'\t' '$5!="ok" {print $2": "$6}' | head -2 | tr '\n' ' ') $(grep -m1 FAIL "$CK/forge-bind.log" 2>/dev/null)"; fi
line "callback escrow refund on the real ElysiumCoreWriter" CANNOT "B:282 \"callback with escrow refund\"" \
  "the real ElysiumCoreWriter is not deployed on Elysium mainnet (so not on the fork) and the stub holds no escrow; only Elysium testnet runs the real callback"

# ── 3. precompile read gas and staleness (B:283) ──
b0="$(nrows)"; AREA="price source"
G="$("$CAST" estimate "$PXS" 'priceUsd18(address)' "$PX_TOKEN" --rpc-url "$RPC" 2>&1)"
P="$(rd "$PXS" 'priceUsd18(address)(uint256)' "$PX_TOKEN")"
step_check "mid price from the mock book" 'eq "$P" 25000000000000000000 && echo "25 USD"'
step_tx "widen the mock book" 'echo set' -- "$DEP" "$BBO" 'set(uint32,uint64,uint64)' 7 20000000 30000000
expect_revert "wide spread refused" 'WideSpread()' "$DEP" "$PXS" 'priceUsd18(address)(uint256)' "$PX_TOKEN"
line "HyperCore market-data precompile read gas" CANNOT "B:283 \"HyperCore market-data precompile read gas and staleness behaviour\"" \
  "the precompile is not deployed on Elysium (mainnet or fork). Measured instead: HyperCorePriceSource.priceUsd18 over MockBboPrecompile costs $G gas (eth_estimateGas, incl. 21000 base), reads 25 USD, and a wide book reverts WideSpread$(sub_ok "$b0" || echo ' (a sub-step FAILED)')"

# ── 4. canonical bridge round trip, ~24 h challenge (B:284, T:65) ──
b0="$(nrows)"; AREA="bridge"
step_check "Elysium GatewayRouter and ERC-20 gateway have code" '[ "$("$CAST" codesize 0x61EbbC3A29f1970aF2Ce862bA9c5364832E14d17 --rpc-url $RPC)" != 0 ] && [ "$("$CAST" codesize 0x5DC84e4Cb0F9082246E92a5585C5395592B1aF1f --rpc-url $RPC)" != 0 ] && echo ok'
step_check "USDC l2Gateway is the ERC-20 gateway" 'eq "$("$CAST" call $USDC "l2Gateway()(address)" --rpc-url $RPC)" 0x5DC84e4Cb0F9082246E92a5585C5395592B1aF1f && echo ok'
step_check "site Exit page shows the 24 h bridge text" 'grep -q "canonical bridge, that takes about 24 hours" "$STG_OUT"/site/assets/*.js && echo ok'
if sub_ok "$b0"; then BR="bridge contracts on the fork have code, USDC.l2Gateway is the documented gateway, the built site's Exit page says \"about 24 hours\""; else BR="a bridge sub-check FAILED"; fi
line "canonical bridge round trip with the ~24 h challenge" CANNOT "B:284 \"canonical bridge round trip HyperEVM <-> Elysium with the ~24 h withdrawal challenge period\"; T:65 \"Test the 24 h withdrawal path on testnet at least once\"" \
  "a fork has no sequencer, no HyperEVM side and no outbox confirmation, so neither leg nor the challenge window can run. Checked instead: $BR"
sub_ok "$b0" && line "exit UX names the 24 h wait" PASS "T:65 \"Discover now whether your exit UX breaks\"" "$BR" || line "exit UX names the 24 h wait" FAIL "T:65" "$BR"

# ── 5. fork test of every listed pool and asset (B:285) ──
b0="$(nrows)"; AREA="listings"
step_check "every 99901 listing is live on the fork registry" 'for t in $("$JQ" -r ".assets[].token" "$SUBROSA_FORK_OUT/listings/31337.json"); do [ "$("$CAST" call $REG "asset(address)((bool,bool,uint8,address))" $t --rpc-url $RPC | cut -c2-5)" = true ] || exit 1; done; echo "$("$JQ" ".assets|length" "$SUBROSA_FORK_OUT/listings/31337.json") listed (USDC, fixed 1 USD, D45)"'
step_check "Uniswap v4 PoolManager and v3 SwapRouter02 live" '[ "$("$CAST" codesize 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1 --rpc-url $RPC)" != 0 ] && [ "$("$CAST" codesize 0x2d01411773c8C24805306E89A41F7855C3c4Fe65 --rpc-url $RPC)" != 0 ] && echo ok'
HB="$("$CURL" -sS -m 15 -X POST -H 'content-type: application/json' -d '{"type":"l2Book","coin":"HYPE"}' https://api.hyperliquid.xyz/info | "$JQ" -r '(.levels[0][0].px) + " / " + (.levels[1][0].px)' 2>/dev/null || echo "")"
step_check "reference HyperCore orderbook (HYPE) readable" '[ -n "$HB" ] && [ "$HB" != " / " ] && echo "bid/ask $HB"'
sub_ok "$b0" && line "fork test of USDC, HYPE, every listed pool, reference orderbooks" PASS "B:285 \"Fork test against live Elysium mainnet state for USDC, HYPE, each listed Elysium pool, and reference HyperCore orderbooks\"" \
  "fork of block $FORK_BLOCK: USDC listed and bridge-minted; the pools' contracts live (no pool is listed in W1, D45); HYPE book bid/ask $HB (info API, read only); HYPE is the gas token, not a listed asset" \
  || line "fork test of every listed pool and asset" FAIL "B:285" "$(tail -n +"$((b0 + 1))" "$ROWS" | awk -F'\t' '$5!="ok" {print $2": "$6}' | head -2 | tr '\n' ' ')"

# ── 6. sealed statement end to end (T:64); before the fork exercise, which rotates the book's reporter ──
b0="$(nrows)"; AREA="statements"
step_check "staging statements reporter is the book's reporter" 'eq "$("$CAST" call $BOARD "books(bytes32)(address,address,bytes32,uint64,uint64)" $BOOK --rpc-url $RPC | sed -n 2p)" $REPORTER_ADDR && grep -q "statements up chain=31337" "$LOGS/statements.log" && echo "reporter $REPORTER_ADDR, service up"'
step_check "statements API answers" '"$CURL" -s -m 5 -o /dev/null -w "%{http_code}" "$ST_URL/v1/epochs/latest" | grep -Eq "200|404" && echo ok'
if sub_ok "$b0" && APP_T test/statements/e2e.anvil.test.ts && APP_T test/statements/board-compat.anvil.test.ts; then
  line "sealed statement end to end" PASS "T:64 \"Replay a sealed statement end-to-end in CI: enclave produces -> post root to ReceiptBoard -> external verifier decrypts -> Merkle proof verifies on an Elysium fork\"" \
    "staging statements service runs against the fork with the book's reporter; statements e2e (statements --once posts the root, verify-statement decrypts and proves) and board-compat pass on anvil 31337 with deploy.sh"
else line "sealed statement end to end" FAIL "T:64" "$(tail -n +"$((b0 + 1))" "$ROWS" | awk -F'\t' '$5!="ok" {print $2": "$6}' | head -2 | tr '\n' ' ') see $CK/bun-e2e.anvil.test.log"; fi

# ── 6b. the whole fork exercise (every transaction), plans pay + gate, the relayer and the exit script ──
/bin/bash "$STG_DIR/../fork/run.sh" --again --report-dir "$CK/fork-report" > "$CK/fork-run.log" 2>&1 || true
"$CAST" rpc anvil_setBalance "$(head -1 "$LOGS/relayer.out")" 0xDE0B6B3A7640000 --rpc-url "$RPC" >/dev/null; impersonate "$REPORTER_ADDR"
FR="$(grep -o '[0-9]* of [0-9]* passed' "$CK/fork-run.log" | tail -1)"; FA="${FR%% of*}"; FT="$(echo "$FR" | awk '{print $3}')"
SUBS="$(awk -F'\t' '$1=="Subscriptions"' "$SUBROSA_FORK_OUT/rows.tsv" | wc -l | tr -d ' ')"; SUBF="$(awk -F'\t' '$1=="Subscriptions" && $5!="ok"' "$SUBROSA_FORK_OUT/rows.tsv" | wc -l | tr -d ' ')"
if [ "$SUBS" -gt 0 ] && [ "$SUBF" = 0 ] && APP_T test/enclave/subscription-reader.anvil.test.ts; then
  line "plans pay + gate" PASS "O:148-149 (plans paid through SubscriptionRouter, the enclave gates on Paid)" "$SUBS Subscriptions steps on the fork pass (pay, renew, refuse); subscription-reader (the enclave's Paid gate) tests pass"
else line "plans pay + gate" FAIL "O:148-149" "Subscriptions rows $SUBS, failed $SUBF; see $CK/bun-subscription-reader.anvil.test.log"; fi
[ -n "$FA" ] && [ "$FA" = "$FT" ] && line "every transaction on the fork" PASS "O:173 W0 \"Fork tests on Elysium mainnet state\"" "fork/run.sh --again: $FR" \
  || line "every transaction on the fork" FAIL "O:173 W0" "fork/run.sh --again: ${FR:-no summary}; $(grep -m2 '^FAIL' "$CK/fork-run.log" | tr '\n' ' ' | cut -c1-200)"

# ── 7. exit with the relayer down ──
b0="$(nrows)"; AREA="exit, relayer down"
RLP="$(pid_of relayer)"; RL_PORT="${RL_URL##*:}"
stop_pid relayer
step_check "staging relayer is down" '! "$CURL" -s -m 2 "$RL_URL/v1/health" >/dev/null && echo "no answer on $RL_URL"'
XD="$STG_DIR/../exit"; export SUBROSA_EXIT_OUT="$CK/exit-out"
ESIG="$("$CAST" keccak staging-exit-a)$("$CAST" keccak staging-exit-b | cut -c3-)1b"
M0="$(printf '%s\n{"op":"addr","indexes":[0]}\n' "$ESIG" | "$BUN" "$XD/signer.ts" | "$JQ" -r '.addresses[0]')"
impersonate "$M0"; AG="$(new_actor)"; DEST="$(new_actor)"; USR="$(new_actor)"; now="$(now_ts)"
step_tx "open a vault for derived master 0" 'echo opened' -- "$M0" "$FAC" 'open(bytes32,(address,uint64,uint64,uint64,uint16))' "$("$CAST" keccak staging-exit-vault)" "($AG,$((now + 2592000)),5000000000,2000000000,300)"
V0="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$M0" "$("$CAST" keccak staging-exit-vault)")"; mint_usdc "$V0" 21000000
L6="$(printf '%s' "$DEST" | cut -c37-42)"
if printf '%s\n%s\n' "$ESIG" "$L6" | SUBROSA_EXIT_SENDER="$USR" /bin/bash "$XD/exit.sh" --chain 31337 --rpc "$RPC" --deployments "$DEPS" --usdc "$USDC" --to "$DEST" --index 0 --execute --self-submit > "$CK/exit-self.log" 2>&1 \
  && [ "$(bal "$USDC" "$V0")" = 0 ] && [ "$(bal "$USDC" "$DEST")" = 21000000 ]; then row ok "exit.sh --self-submit with no relayer" "21 USDC to the destination"
else row FAIL "exit.sh --self-submit with no relayer" "$(tail -2 "$CK/exit-self.log" | tr '\n' ' ')"; fi
sub_ok "$b0" && line "exit path with the relayer down" PASS "project rules \"the user's exit is never gated\"; T:65 exit UX" "relayer stopped; exit.sh --execute --self-submit moved 21 USDC from the vault to the typed address and revoked the agent, user paying gas" \
  || line "exit path with the relayer down" FAIL "T:65" "$(tail -n +"$((b0 + 1))" "$ROWS" | awk -F'\t' '$5!="ok" {print $2": "$6}' | head -2 | tr '\n' ' ')"
RELAYER_CORS_ORIGINS="$SITE_URL" "$BUN" "$STG_DIR/../fork/relayer.ts" "$RL_PORT" "$RPC" "$FAC" "$USDC" > "$LOGS/relayer.out" 2>> "$LOGS/relayer.log" &
record_pid relayer $!; wait_http "$RL_URL/v1/health" 60 && "$CAST" rpc anvil_setBalance "$(head -1 "$LOGS/relayer.out")" 0xDE0B6B3A7640000 --rpc-url "$RPC" >/dev/null && say "relayer back up (was pid $RLP)"

# ── 8. keeper load, 5-10 updates/sec per master (T:66) ──
"$BUN" "$STG_DIR/tools.ts" keeper-load "$RPC" "$CW" 3 10 20 "$CK/keeper-load.json" > /dev/null 2> "$CK/keeper-load.err" || true
KL="$(cat "$CK/keeper-load.json" 2>/dev/null || echo '{}')"
if [ "$(printf '%s' "$KL" | "$JQ" -r .pass)" = true ]; then
  line "keeper load at 5-10 updates/sec per master" PASS "T:66 \"Load-test the keeper against a HyperCore testnet with realistic order rates (5-10 updates/sec per master)\"" \
    "mock HyperCore = the CoreWriter stub on the fork: $(printf '%s' "$KL" | "$JQ" -r '"\(.masters) masters x \(.ratePerMaster)/s for \(.secs) s: \(.intents) intents, \(.achievedPerMaster)/s per master sent, \(.mined) mined, \(.settledOk) settled by the keeper, \(.dupRejected) duplicate callbacks refused"')"
else line "keeper load at 5-10 updates/sec per master" FAIL "T:66" "$(printf '%s' "$KL" | tr '\n' ' ') $(tail -2 "$CK/keeper-load.err" | tr '\n' ' ')"; fi
line "keeper load against a real HyperCore testnet" CANNOT "T:66 \"against a HyperCore testnet\"" "W1 submits no intents (D47) and real HyperCore testnet orders need a funded testnet account (D78); staging measured the chain side and the callback path only"

# ── 10. the enclave on the simulator ──
if [ "$NO_ENCLAVE" = 0 ] && [ "$("$CURL" -s -m 5 "$EN_URL/v1/health" | "$JQ" -r .ok 2>/dev/null)" = true ] \
  && [ "$(docker ps --filter name=subrosa- --format '{{.Names}}' | grep -cE '^subrosa-(dstack|enclave|keeper)-sim$')" = 3 ]; then
  line "enclave on the dstack simulator" PASS "O:173 W0 \"Enclave build attested on Phala dstack\" (simulator stand-in)" "3 containers up (dstack-sim, enclave, keeper), pinned image, health ok, compose hash $("$CURL" -s -m 5 "$EN_URL/v1/health" | "$JQ" -r .composeHash | cut -c1-16)"
else line "enclave on the dstack simulator" FAIL "O:173 W0" "health or containers missing"; fi
line "attestation on real Phala dstack" CANNOT "O:173 W0 \"Enclave build attested on Phala dstack\"" "the simulator replays a recorded quote; only a real CVM gives a fresh TDX quote"

# ── report ──
NP="$(awk -F'\t' '$2=="PASS"' "$LINES" | wc -l | tr -d ' ')"; NF="$(awk -F'\t' '$2=="FAIL"' "$LINES" | wc -l | tr -d ' ')"; NC="$(awk -F'\t' '$2=="CANNOT"' "$LINES" | wc -l | tr -d ' ')"
{
  echo "# Staging run (D78, stand-in for Elysium testnet 99801)"; echo
  echo "Started $STARTED. Fork of Elysium mainnet block $FORK_BLOCK as chain 31337 on $RPC. Owner: a real Safe made by the chain's ProxyFactory ($SAFE); burn escrow Safe $BURN."
  echo "Services: relayer $RL_URL, statements $ST_URL, enclave (dstack simulator) $EN_URL, site $SITE_URL."; echo
  echo "**$NP PASS, $NF FAIL, $NC CANNOT.** CANNOT = only real testnet (or mainnet) proves it; the line says what staging measured instead."; echo
  echo "| # | Check | Result | Spec line | Evidence |"; echo "|---|---|---|---|---|"
  awk -F'\t' '{gsub(/\|/,"/",$4); gsub(/\|/,"/",$3); printf "| %d | %s | %s | %s | %s |\n", NR, $1, ($2=="PASS"?"PASS":($2=="FAIL"?"**FAIL**":"CANNOT")), $3, $4}' "$LINES"
  echo; echo "## On-chain sub-steps"; echo; echo "| Area | Step | Gas | Result |"; echo "|---|---|---|---|"
  awk -F'\t' '{printf "| %s | %s | %s | %s %s |\n", $1, $2, $4, ($5=="ok"?"pass":"**FAIL**"), $6}' "$ROWS" | sed 's/0x\([0-9a-fA-F]\{64\}\)/\1/g'
  echo; echo "Logs and raw outputs: app/scripts/staging/out/checks/. Full fork exercise report: app/scripts/staging/out/checks/fork-report/."
} > "$REPORT"
say ""; say "report: $REPORT"; say "$NP PASS, $NF FAIL, $NC CANNOT"
[ "$NF" = 0 ]
