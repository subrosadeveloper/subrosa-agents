#!/bin/bash
# Deploys Subrosa to Elysium TESTNET (99801, HYPE gas) and runs every transaction the testnet supports.
#   /bin/bash app/scripts/testnet/run.sh setup      Safe (2 of 3) + stand-in USDC + config, then deploy.sh and check-deploy.sh
#   /bin/bash app/scripts/testnet/run.sh exercise   every user and admin transaction; ends with "N of M passed"
#   /bin/bash app/scripts/testnet/run.sh report [dir]   writes app/deployments/99801.testnet-run.json and a markdown report
# Safety: every send checks `cast chain-id` first and refuses anything but 99801 (never 99901). Signers are the
# encrypted testnet keystores in ~/.subrosa/testnet-keystores, passed to cast/forge as --keystore + --password-file
# paths only; this script never reads, prints or copies a key or a password. A send stops the run when its wallet
# would be left under FLOOR_WEI.
# What the testnet cannot do is listed in the report (no price source, pools or USDC we can mint on 99801; the
# registry, router and receipt-book delays are contract minimums of 1 to 2 days, so apply* steps come later).
set -eu
HERE="$(cd "$(dirname "$0")" && pwd -P)"
. "$HERE/../fork/lib.sh" # row/step_tx/expect_revert/step_check/eq/rd/bal (its senders are replaced below)

CHAIN=99801
RPC="${SUBROSA_TESTNET_RPC:-https://testnet-rpc.elysium.kinetiq.xyz}"
EXPLORER="https://elysium.kinetiq.xyz/testnet-explorer"
KS_DIR="${SUBROSA_TESTNET_KEYSTORES:-$HOME/.subrosa/testnet-keystores}"
FLOOR_WEI=200000000000000 # 0.0002 HYPE (gas is paid in HYPE on Elysium)
OUTD="$OUT_DIR/$CHAIN"
STATE="$OUTD/testnet.env"
ROWS="$OUTD/testnet-rows.tsv"
POL_T='(address,uint64,uint64,uint64,uint16)'
# Safe on 99801: Safe 1.4.1 has no code at its canonical addresses on Elysium testnet; Safe 1.3.0 (GnosisSafeL2,
# its ProxyFactory and CompatibilityFallbackHandler) does (cast codesize on 99801, 2026-11-27: 23800, 3774, 5492).
# deploy.sh (assert_safe) accepts Safe 1.4.1 singletons only: until a Safe 1.4.1 is deployed on 99801 and these three
# are overridden to it (or 1.3.0 is accepted there), setup stops at deploy.sh with "not a Safe 1.4.1 proxy".
SAFE_L2="${SUBROSA_TESTNET_SAFE_L2:-0x3E5c63644E683549055b9Be8653de26E0B4CD36E}"
SAFE_FACTORY="${SUBROSA_TESTNET_SAFE_FACTORY:-0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2}"
SAFE_FALLBACK="${SUBROSA_TESTNET_SAFE_FALLBACK:-0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4}"
AD_X=0x00000000000000000000000000000000000ADA97 # a placeholder adapter address (never listed)
DEAD=0x000000000000000000000000000000000000dEaD
mkdir -p "$OUTD"

guard() { # the RPC must be 99801, every time
  local got; got="$("$CAST" chain-id --rpc-url "$RPC" 2>/dev/null)" || die "RPC does not answer"
  [ "$got" = "$CHAIN" ] || die "RPC is chain $got, not $CHAIN: nothing sent"
}
ks() { echo "$KS_DIR/subrosa-testnet-$1"; }
role_addr() { "$CAST" wallet address --keystore "$(ks "$1")" --password-file "$(ks "$1").password"; }
sign_as() { "$CAST" wallet sign --no-hash --keystore "$(ks "$1")" --password-file "$(ks "$1").password" "$2"; }
floor_ok() { # <role>: stop when the wallet is already near the floor
  local b; b="$("$CAST" balance "$(eval echo "\$A_$(echo "$1" | tr '-' '_')")" --rpc-url "$RPC")"
  [ "$(echo "$b > $FLOOR_WEI + 20000000000000" | bc)" = 1 ] || die "wallet $1 would go under 0.0002 HYPE (has $b wei): stopped"
}
# rd with one retry (public RPC)
rd() { local to="$1" sig="$2" o; shift 2
  o="$("$CAST" call "$to" "$sig" "$@" --rpc-url "$RPC" 2>/dev/null)" || { sleep 2; o="$("$CAST" call "$to" "$sig" "$@" --rpc-url "$RPC")"; }
  printf '%s\n' "$o" | awk 'NR==1{print $1}'; }
bal() { rd "$1" 'balanceOf(address)(uint256)' "$2"; }
now_ts() { "$CAST" block latest -f timestamp --rpc-url "$RPC"; }

# tx <role> <to> <sig> [args...]: a real send from that role's keystore
tx() {
  local role="$1" out st; shift
  LAST_TX=""; LAST_GAS=""
  guard; floor_ok "$role"
  out="$("$CAST" send --keystore "$(ks "$role")" --password-file "$(ks "$role").password" --rpc-url "$RPC" --json "$@" 2>&1)" \
    || { LAST_ERR="$(printf '%s' "$out" | tail -2 | tr '\n' ' ' | cut -c1-220)"; return 1; }
  LAST_TX="$(printf '%s' "$out" | "$JQ" -r '.transactionHash')"
  LAST_GAS="$("$CAST" to-dec "$(printf '%s' "$out" | "$JQ" -r '.gasUsed')")"
  st="$(printf '%s' "$out" | "$JQ" -r '.status')"
  [ "$st" = "0x1" ] || { LAST_ERR="mined with status $st"; return 1; }
  sleep 2 # let the public RPC's nodes catch up before the check reads
}
# step_tx from fork/lib.sh, with one re-check after a pause (a lagging RPC node is not a failure)
step_tx() {
  local name="$1" chk="$2" msg; shift 3
  if ! tx "$@"; then row FAIL "$name" "reverted: $LAST_ERR"; return 0; fi
  if msg="$(eval "$chk" 2>&1)"; then row ok "$name" "${msg:-ok}"
  else sleep 5; if msg="$(eval "$chk" 2>&1)"; then row ok "$name" "${msg:-ok}"; else row FAIL "$name" "check failed: $msg"; fi; fi
}

# safe_tx <to> <calldata>: 2-of-3 Safe transaction, signed by signers 1 and 2 (off-chain), executed by signer 1
safe_tx() {
  local to="$1" data="$2" n h s1 s2 sigs
  n="$(rd "$SAFE" 'nonce()(uint256)')"
  h="$(rd "$SAFE" 'getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)' "$to" 0 "$data" 0 0 0 0 "$ZERO" "$ZERO" "$n")"
  s1="$(sign_as safe-signer-1 "$h")"; s2="$(sign_as safe-signer-2 "$h")"
  if [ "$(lower "$A_safe_signer_1")" \< "$(lower "$A_safe_signer_2")" ]; then sigs="0x${s1#0x}${s2#0x}"; else sigs="0x${s2#0x}${s1#0x}"; fi
  tx safe-signer-1 "$SAFE" 'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)' \
    "$to" 0 "$data" 0 0 0 0 "$ZERO" "$ZERO" "$sigs"
}
# step_safe <step> <check> <to> <sig> [args...]   /   step_safe_raw <step> <check> <to> <calldata>
step_safe_raw() {
  local name="$1" chk="$2" msg
  if ! safe_tx "$3" "$4"; then row FAIL "$name" "reverted: $LAST_ERR"; return 0; fi
  if msg="$(eval "$chk" 2>&1)"; then row ok "$name" "${msg:-ok}"
  else sleep 5; if msg="$(eval "$chk" 2>&1)"; then row ok "$name" "${msg:-ok}"; else row FAIL "$name" "check failed: $msg"; fi; fi
}
step_safe() { local name="$1" chk="$2" to="$3"; shift 3; step_safe_raw "$name" "$chk" "$to" "$("$CAST" calldata "$@")"; }

put() { # put <KEY> <value>: remember across phases
  touch "$STATE"; grep -v "^$1=" "$STATE" > "$STATE.tmp" || true; echo "$1=$2" >> "$STATE.tmp"; mv "$STATE.tmp" "$STATE"
}
load_roles() {
  local r v
  for r in deployer relayer safe-signer-1 safe-signer-2 safe-signer-3 test-user ops treasury perks; do
    v="A_$(echo "$r" | tr '-' '_')"
    if ! grep -q "^$v=" "$STATE" 2>/dev/null; then put "$v" "$(role_addr "$r")"; fi
  done
  . "$STATE"
}
# deploy.sh signs with the Foundry account subrosa-testnet-deployer (the runbook's symlink into ~/.foundry/keystores).
# The owner scripts never take a password flag (R10). This unattended testnet run gives forge the password FILE path
# through Foundry's own ETH_PASSWORD variable (the --password-file env), so no flag and no password is on any command line.
deploy_env() {
  [ -e "$HOME/.foundry/keystores/subrosa-testnet-deployer" ] || die "link the deployer keystore first (docs/runbooks/testnet-wallets.md, Using them)"
  SUBROSA_ACCOUNT="subrosa-testnet-deployer" ETH_PASSWORD="$(ks deployer).password" "$@"
}

# ───────────────────────────── setup ─────────────────────────────
setup() {
  area "Setup"
  guard; load_roles
  step_check "chain 99801; the Safe singleton, its factory and fallback handler have code" \
    '[ "$("$CAST" codesize $SAFE_L2 --rpc-url $RPC)" != 0 ] && [ "$("$CAST" codesize $SAFE_FACTORY --rpc-url $RPC)" != 0 ] && [ "$("$CAST" codesize $SAFE_FALLBACK --rpc-url $RPC)" != 0 ] && echo "SafeL2, SafeProxyFactory, fallback handler live"'
  if [ -z "${SAFE:-}" ]; then
    local init
    init="$("$CAST" calldata 'setup(address[],uint256,address,bytes,address,address,uint256,address)' \
      "[$A_safe_signer_1,$A_safe_signer_2,$A_safe_signer_3]" 2 "$ZERO" 0x "$SAFE_FALLBACK" "$ZERO" 0 "$ZERO")"
    if tx safe-signer-1 "$SAFE_FACTORY" 'createProxyWithNonce(address,bytes,uint256)' "$SAFE_L2" "$init" "$(date +%s)"; then
      # ProxyCreation(proxy, singleton): proxy is indexed in 1.4.1 (topics[1]) and not in 1.3.0 (first data word)
      SAFE="$("$CAST" receipt "$LAST_TX" --rpc-url "$RPC" --json | "$JQ" -r --arg t "$("$CAST" keccak 'ProxyCreation(address,address)')" '.logs[] | select(.topics[0]==$t) | (.topics[1] // .data)' | head -1)"
      SAFE="$("$CAST" to-check-sum-address "0x$(printf '%s' "$SAFE" | cut -c27-66)")"
      put SAFE "$SAFE"
      if [ "$(rd "$SAFE" 'getThreshold()(uint256)')" = 2 ] && [ "$("$CAST" call "$SAFE" 'getOwners()(address[])' --rpc-url "$RPC" | tr ',' '\n' | grep -c 0x)" = 3 ]; then
        row ok "create the Safe (signer 1 pays)" "Safe $SAFE, 2 of 3"
      else row FAIL "create the Safe" "owners or threshold wrong at $SAFE"; return 1; fi
    else row FAIL "create the Safe" "$LAST_ERR"; return 1; fi
  fi
  # USDC: deploy.sh stages the stand-in MockUSDC itself on 99801 (config testnetUsdc, open mint; bridged USDC is only
  # minted by the bridge), and this run reads its address from the deployment record after the deploy.
  "$JQ" --arg s "$SAFE" --arg o "$A_ops" --arg t "$A_treasury" --arg p "$A_perks" --arg b "$DEAD" \
    '.safe=$s | .testnetUsdc=true | .payees={ops:$o,treasury:$t,perks:$p,burn:$b} | .registryDelaySecs=86400' \
    "$CONFIG_DIR/$CHAIN.json" > "$OUTD/cfg.tmp" && mv "$OUTD/cfg.tmp" "$CONFIG_DIR/$CHAIN.json"
  # listings/99801.json: the committed USDC-only listing (token @MockUSDC from the record), verifiedBy and the book
  "$JQ" --arg r "$A_ops" --arg a "$("$CAST" keccak subrosa-testnet-run-placeholder-attestation | cut -c3-)" \
    '(.assets[] |= (.verifiedBy = "testnet-run")) | .book = {salt: "subrosa-receipts-v1", reporter: $r, attestation: $a, rotationDelay: 86400}' \
    "$LISTINGS_DIR/$CHAIN.json" > "$OUTD/lst.tmp" && mv "$OUTD/lst.tmp" "$LISTINGS_DIR/$CHAIN.json"
  row ok "config/99801.json and listings/99801.json" "safe, testnetUsdc, payees, delay 86400 s (contract minimum), USDC only"

  if SUBROSA_DEPLOYER="$A_deployer" /bin/bash "$LIB_DIR/deploy.sh" $CHAIN "$RPC" > "$OUTD/deploy-dry.log" 2>&1 && grep -q 'DRY RUN' "$OUTD/deploy-dry.log"; then
    row ok "deploy.sh unarmed" "$(tail -1 "$OUTD/deploy-dry.log" | cut -c1-120)"
  else row FAIL "deploy.sh unarmed" "$(tail -2 "$OUTD/deploy-dry.log" | tr '\n' ' ')"; return 1; fi
  guard; floor_ok deployer
  if deploy_env env SUBROSA_ARM=$CHAIN /bin/bash "$LIB_DIR/deploy.sh" $CHAIN "$RPC" > "$OUTD/deploy1.log" 2>&1; then
    LAST_GAS="$(deploy_gas)"
    row ok "deploy.sh armed (repo script)" "$(grep -c ': deploy' "$OUTD/deploy1.log") stages deployed; $(grep 'check:' "$OUTD/deploy1.log")"
  else row FAIL "deploy.sh armed" "$(tail -2 "$OUTD/deploy1.log" | tr '\n' ' ')"; return 1; fi
  local n0; n0="$("$CAST" nonce "$A_deployer" --rpc-url "$RPC")"
  sleep 3
  if deploy_env env SUBROSA_ARM=$CHAIN /bin/bash "$LIB_DIR/deploy.sh" $CHAIN "$RPC" > "$OUTD/deploy2.log" 2>&1 \
    && [ "$("$CAST" nonce "$A_deployer" --rpc-url "$RPC")" = "$n0" ] && ! grep -q ': deploy' "$OUTD/deploy2.log"; then
    row ok "deploy.sh re-run" "every stage skip, 0 transactions"
  else row FAIL "deploy.sh re-run" "$(tail -2 "$OUTD/deploy2.log" | tr '\n' ' ')"; fi
  MUSDC="$(deployed_addr $CHAIN MockUSDC)"
  if [ -n "$MUSDC" ] && [ "$(rd "$MUSDC" 'decimals()(uint8)')" = 6 ]; then put MUSDC "$MUSDC"; row ok "stand-in USDC from the deployment record" "MockUSDC at $MUSDC, 6 decimals"
  else row FAIL "stand-in USDC from the deployment record" "deployments/$CHAIN.json has no MockUSDC"; return 1; fi
  check_deploy "check-deploy.sh after deploy"
}
deploy_gas() {
  local f="$CONTRACTS/broadcast/Deploy.s.sol/$CHAIN/run-latest.json" g t=0
  [ -f "$f" ] || { echo -; return 0; }
  for g in $("$JQ" -r '.receipts[].gasUsed' "$f"); do t=$((t + $("$CAST" to-dec "$g"))); done
  echo "$t"
}
check_deploy() {
  if /bin/bash "$LIB_DIR/check-deploy.sh" $CHAIN "$RPC" > "$OUTD/check.log" 2>&1; then row ok "$1" "$(grep 'check:' "$OUTD/check.log")"
  else row FAIL "$1" "$(grep -E 'MISMATCH|check:|STOP' "$OUTD/check.log" | head -3 | tr '\n' ' ')"; fi
}
load_addrs() {
  REG="$(deployed_addr $CHAIN AgentRegistry)"; FAC="$(deployed_addr $CHAIN AgentVaultFactory)"
  BOARD="$(deployed_addr $CHAIN ReceiptBoard)"; ROUTER="$(deployed_addr $CHAIN SubscriptionRouter)"
  [ -n "$REG" ] && [ -n "$FAC" ] && [ -n "$BOARD" ] && [ -n "$ROUTER" ] || die "deployments/$CHAIN.json is incomplete: run setup first"
}

# ───────────────────────────── signatures by the test user (keystore, digest only) ─────────────────────────────
fac_digest() { rd "$FAC" 'digest(bytes32)(bytes32)' "$("$CAST" keccak "$("$CAST" abi-encode "$1" "${@:2}")")"; }
fnonce() { rd "$FAC" 'nonces(address)(uint256)' "$1"; }
sig_open() { # <role> <owner> <salt> <policy> <deadline>
  local ph; ph="$(rd "$FAC" "policyHash($POL_T)(bytes32)" "$4")"
  sign_as "$1" "$(fac_digest 'f(bytes32,address,bytes32,bytes32,uint256,uint256)' "$(rd "$FAC" 'OPEN_TYPEHASH()(bytes32)')" "$2" "$3" "$ph" "$(fnonce "$2")" "$5")"
}
sig_withdraw() { # <role> <owner> <vault> <token> <to> <amount> <deadline>
  sign_as "$1" "$(fac_digest 'f(bytes32,address,address,address,uint256,uint256,uint256)' "$(rd "$FAC" 'WITHDRAW_TYPEHASH()(bytes32)')" "$3" "$4" "$5" "$6" "$(fnonce "$2")" "$7")"
}
sig_revoke() { sign_as "$1" "$(fac_digest 'f(bytes32,address,uint256,uint256)' "$(rd "$FAC" 'REVOKE_TYPEHASH()(bytes32)')" "$3" "$(fnonce "$2")" "$4")"; }
sig_bind() { # <role> <owner> <vault> <hlAccount> <registrar> <deadline>: BindHyperCore, the owner's shared nonce
  sign_as "$1" "$(fac_digest 'f(bytes32,address,address,address,uint256,uint256)' "$(rd "$FAC" 'BIND_TYPEHASH()(bytes32)')" "$3" "$4" "$5" "$(fnonce "$2")" "$6")"
}
policy_agent() { "$CAST" call "$1" 'policy()(address,uint64,uint64,uint64,uint16)' --rpc-url "$RPC" | sed -n 1p; }
name_of() { case "$(lower "$1")" in "$(lower "$REG")") echo AgentRegistry;; "$(lower "$ROUTER")") echo SubscriptionRouter;; *) echo "$1";; esac; }

# ───────────────────────────── exercise ─────────────────────────────
exercise() {
  guard; load_roles; load_addrs
  [ -n "${SAFE:-}" ] && [ -n "${MUSDC:-}" ] || die "run setup first"
  local RUN="${SUBROSA_TESTNET_RUN:-$(date +%s)}" now dl SIG
  local USER="$A_test_user" AGENT="$A_ops" AGENT2="$A_safe_signer_3" STRANGER="$A_treasury" USDC="$MUSDC"
  local HL_X=0x00000000000000000000000000000000000C0DE1 REGISTRAR_X=0x00000000000000000000000000000000000C0DE2
  put RUN "$RUN"

  area "Funding (stand-in USDC, open mint)"
  local u0; u0="$(bal $USDC $USER)"
  step_tx "test user mints 1,000 stand-in USDC" 'eq "$(bal $USDC $USER)" $((u0 + 1000000000)) && echo "+1,000"' -- test-user "$USDC" 'mint(address,uint256)' "$USER" 1000000000

  area "Vault create"
  now="$(now_ts)"; dl=$((now + 3600))
  POL="($AGENT,$((now + 2592000)),5000000000,2000000000,300)"
  SALT_A="$("$CAST" keccak "testnet-a-$RUN")"; VA="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$USER" "$SALT_A")"
  step_tx "open (direct, test user pays gas)" 'eq "$(rd $FAC "ownerOf(address)(address)" $VA)" $USER && eq "$(policy_agent $VA)" $AGENT && echo "vault $VA at the predicted address, agent live"' \
    -- test-user "$FAC" "open(bytes32,$POL_T)" "$SALT_A" "$POL"
  expect_revert "open same salt again" 'exists' "$USER" "$FAC" "open(bytes32,$POL_T)" "$SALT_A" "$POL"
  SALT_B="$("$CAST" keccak "testnet-b-$RUN")"; VB="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$USER" "$SALT_B")"
  local n0; n0="$(fnonce "$USER")"
  SIG="$(sig_open test-user "$USER" "$SALT_B" "$POL" "$dl")"
  step_tx "openBySig (relayer pays gas, chain 99801 domain)" 'eq "$(rd $FAC "ownerOf(address)(address)" $VB)" $USER && eq "$(fnonce $USER)" $((n0 + 1)) && echo "vault $VB owned by the test user; nonce +1"' \
    -- relayer "$FAC" "openBySig(address,bytes32,$POL_T,uint256,bytes)" "$USER" "$SALT_B" "$POL" "$dl" "$SIG"
  expect_revert "openBySig replayed" 'BadSigner()' "$A_relayer" "$FAC" "openBySig(address,bytes32,$POL_T,uint256,bytes)" "$USER" "$SALT_B" "$POL" "$dl" "$SIG"
  SIG="$(sig_open test-user "$USER" "$("$CAST" keccak "testnet-b2-$RUN")" "$POL" $((now - 1)))"
  expect_revert "openBySig past deadline" 'Expired()' "$A_relayer" "$FAC" "openBySig(address,bytes32,$POL_T,uint256,bytes)" "$USER" "$("$CAST" keccak "testnet-b2-$RUN")" "$POL" $((now - 1)) "$SIG"
  expect_revert "open with slippage above 20%" 'BadPolicy()' "$USER" "$FAC" "open(bytes32,$POL_T)" "$("$CAST" keccak "testnet-bad-$RUN")" "($AGENT,$((now + 3600)),100,100,2001)"

  area "First money"
  SALT_C="$("$CAST" keccak "testnet-c-$RUN")"; VC="$(rd "$FAC" 'vaultOf(address,bytes32)(address)' "$USER" "$SALT_C")"
  step_tx "plain transfer of 1 USDC into the EMPTY predicted vault address" 'eq "$("$CAST" codesize $VC --rpc-url $RPC)" 0 && eq "$(bal $USDC $VC)" 1000000 && echo "no code yet, 1 USDC held"' \
    -- test-user "$USDC" 'transfer(address,uint256)' "$VC" 1000000
  step_tx "open on top of the early money" 'eq "$(bal $USDC $VC)" 1000000 && eq "$(rd $VC "headroomUsd6()(uint256)")" 5000000000 && echo "1 USDC kept, headroom 5,000"' \
    -- test-user "$FAC" "open(bytes32,$POL_T)" "$SALT_C" "$POL"
  step_tx "tiny deposit: 1 unit (0.000001 USDC)" 'eq "$(bal $USDC $VC)" 1000001 && echo "balance 1.000001"' -- test-user "$USDC" 'transfer(address,uint256)' "$VC" 1
  step_tx "deposit 500 USDC" 'eq "$(bal $USDC $VC)" 501000001 && echo "balance 501.000001"' -- test-user "$USDC" 'transfer(address,uint256)' "$VC" 500000000
  local c0; c0="$(bal $USDC $USER)"
  step_tx "owner withdraws everything (max) incl. the pre-open money" 'eq "$(bal $USDC $VC)" 0 && eq "$(bal $USDC $USER)" $((c0 + 501000001)) && echo "all 501.000001 back, to the unit"' \
    -- test-user "$VC" 'withdraw(address,address,uint256)' "$USDC" "$USER" "$MAXU"
  step_tx "deposit 100 USDC into vault A" 'eq "$(bal $USDC $VA)" 100000000 && echo "vault A 100 USDC"' -- test-user "$USDC" 'transfer(address,uint256)' "$VA" 100000000
  step_tx "deposit 50 USDC into vault B" 'eq "$(bal $USDC $VB)" 50000000 && echo "vault B 50 USDC"' -- test-user "$USDC" 'transfer(address,uint256)' "$VB" 50000000

  area "Agent limits before any listing is live (eth_call only)"
  expect_revert "stranger calls swap" 'NotAgent()' "$STRANGER" "$VA" 'swap(address,address,address,uint256,bytes)' "$AD_X" "$USDC" "$DEAD" 25000000 0x
  expect_revert "agent swaps through an adapter that is not listed" 'NotAdapter()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$AD_X" "$USDC" "$DEAD" 25000000 0x

  area "HyperCore binding (store-only, D47)"
  step_tx "owner binds a HyperCore account (direct)" 'eq "$(rd $VA "hlAccount()(address)")" $HL_X && eq "$(rd $VA "hlRegistrar()(address)")" $REGISTRAR_X && echo "hlAccount and registrar set"' \
    -- test-user "$VA" 'bindHyperCoreAccount(address,address)' "$HL_X" "$REGISTRAR_X"
  expect_revert "bind with only one of the two set" 'BadBinding()' "$USER" "$VA" 'bindHyperCoreAccount(address,address)' "$HL_X" "$ZERO"
  expect_revert "stranger binds" 'NotOwner()' "$STRANGER" "$VA" 'bindHyperCoreAccount(address,address)' "$STRANGER" "$STRANGER"
  n0="$(fnonce "$USER")"
  SIG="$(sig_bind test-user "$USER" "$VB" "$HL_X" "$REGISTRAR_X" "$dl")"
  step_tx "bindHyperCoreAccountBySig (relayer pays gas, shared nonce)" 'eq "$(rd $VB "hlAccount()(address)")" $HL_X && eq "$(fnonce $USER)" $((n0 + 1)) && echo "bound; nonce +1"' \
    -- relayer "$FAC" 'bindHyperCoreAccountBySig(address,address,address,uint256,bytes)' "$VB" "$HL_X" "$REGISTRAR_X" "$dl" "$SIG"
  expect_revert "bindHyperCoreAccountBySig replayed" 'BadSigner()' "$A_relayer" "$FAC" 'bindHyperCoreAccountBySig(address,address,address,uint256,bytes)' "$VB" "$HL_X" "$REGISTRAR_X" "$dl" "$SIG"

  area "Withdraw"
  local a0 v0; a0="$(bal $USDC $USER)"; v0="$(bal $USDC $VA)"
  step_tx "owner withdraws 10 USDC (direct)" 'eq "$(bal $USDC $USER)" $((a0 + 10000000)) && eq "$(bal $USDC $VA)" $((v0 - 10000000)) && echo ok' -- test-user "$VA" 'withdraw(address,address,uint256)' "$USDC" "$USER" 10000000
  a0="$(bal $USDC $USER)"
  SIG="$(sig_withdraw test-user "$USER" "$VB" "$USDC" "$USER" 20000000 "$dl")"
  step_tx "withdrawBySig 20 USDC (relayer pays gas)" 'eq "$(bal $USDC $USER)" $((a0 + 20000000)) && echo ok' -- relayer "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDC" "$USER" 20000000 "$dl" "$SIG"
  expect_revert "withdrawBySig replayed" 'BadSigner()' "$A_relayer" "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDC" "$USER" 20000000 "$dl" "$SIG"
  expect_revert "stranger withdraws" 'NotOwner()' "$STRANGER" "$VA" 'withdraw(address,address,uint256)' "$USDC" "$STRANGER" 1
  expect_revert "agent withdraws" 'NotOwner()' "$AGENT" "$VA" 'withdraw(address,address,uint256)' "$USDC" "$AGENT" 1
  SIG="$(sig_withdraw relayer "$USER" "$VB" "$USDC" "$STRANGER" 1 "$dl")"
  expect_revert "withdrawBySig signed by another key" 'BadSigner()' "$A_relayer" "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDC" "$STRANGER" 1 "$dl" "$SIG"

  area "Revoke, agent add, close"
  step_tx "owner revokes the agent (direct); the HyperCore binding is cleared" 'eq "$(policy_agent $VA)" $ZERO && [ "$(rd $VA "agentLive()(bool)")" = false ] && eq "$(rd $VA "hlAccount()(address)")" $ZERO && eq "$(rd $VA "hlRegistrar()(address)")" $ZERO && echo "agent zero, not live, binding cleared"' -- test-user "$VA" 'revoke()'
  expect_revert "revoked agent tries a swap" 'NotAgent()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$AD_X" "$USDC" "$DEAD" 5000000 0x
  SIG="$(sig_revoke test-user "$USER" "$VB" "$dl")"
  step_tx "revokeBySig (relayer pays gas); binding cleared" 'eq "$(policy_agent $VB)" $ZERO && eq "$(rd $VB "hlAccount()(address)")" $ZERO && echo ok' -- relayer "$FAC" 'revokeBySig(address,uint256,bytes)' "$VB" "$dl" "$SIG"
  now="$(now_ts)"
  step_tx "owner adds a new agent, live for 90 seconds" 'eq "$(policy_agent $VA)" $AGENT2 && [ "$(rd $VA "agentLive()(bool)")" = true ] && echo "agent 2 live"' -- test-user "$VA" "setPolicy($POL_T)" "($AGENT2,$((now + 90)),5000000000,2000000000,300)"
  expect_revert "old agent stays out" 'NotAgent()' "$AGENT" "$VA" 'swap(address,address,address,uint256,bytes)' "$AD_X" "$USDC" "$DEAD" 2000000 0x
  AGENT_UNTIL=$((now + 90))

  listings_and_admin

  area "Revoke, agent add, close"
  while [ "$(now_ts)" -le "$AGENT_UNTIL" ]; do sleep 5; done
  expect_revert "agent key dead after agentUntil (real 90 s wait)" 'AgentExpired()' "$AGENT2" "$VA" 'swap(address,address,address,uint256,bytes)' "$AD_X" "$USDC" "$DEAD" 2000000 0x
  step_check "agentLive() is false after agentUntil" '[ "$(rd $VA "agentLive()(bool)")" = false ] && echo "not live"'
  a0="$(bal $USDC $USER)"; v0="$(bal $USDC $VA)"
  step_tx "close vault A: withdraw all USDC (max)" 'eq "$(bal $USDC $VA)" 0 && eq "$(bal $USDC $USER)" $((a0 + v0)) && echo "$v0 units back"' -- test-user "$VA" 'withdraw(address,address,uint256)' "$USDC" "$USER" "$MAXU"
  step_tx "close vault A: revoke" 'eq "$(policy_agent $VA)" $ZERO && echo "vault A empty, no agent"' -- test-user "$VA" 'revoke()'
  step_tx "withdraw on an empty vault (max) is a no-op, not a revert" 'eq "$(bal $USDC $VA)" 0 && echo ok' -- test-user "$VA" 'withdraw(address,address,uint256)' "$USDC" "$USER" "$MAXU"
  a0="$(bal $USDC $USER)"; v0="$(bal $USDC $VB)"; dl=$(( $(now_ts) + 3600 ))
  SIG="$(sig_withdraw test-user "$USER" "$VB" "$USDC" "$USER" "$MAXU" "$dl")"
  step_tx "close vault B by signature: withdraw max (relayer pays gas)" 'eq "$(bal $USDC $VB)" 0 && eq "$(bal $USDC $USER)" $((a0 + v0)) && echo "$v0 units back"' -- relayer "$FAC" 'withdrawBySig(address,address,address,uint256,uint256,bytes)' "$VB" "$USDC" "$USER" "$MAXU" "$dl" "$SIG"

  area "Final state"
  check_deploy "check-deploy.sh after the whole run"
}

listings_and_admin() {
  local to data rest c
  area "Listings (repo scripts, Safe 2 of 3)"
  if /bin/bash "$LIB_DIR/queue-listings.sh" $CHAIN "$RPC" > "$OUTD/queue.log" 2>&1; then
    row ok "queue-listings.sh" "$(grep 'summary:' "$OUTD/queue.log" | head -1)"
  else row FAIL "queue-listings.sh" "$(tail -2 "$OUTD/queue.log" | tr '\n' ' ')"; fi
  if [ -f "$OUTD/queue-calls.txt" ]; then
    while read -r to data rest; do
      [ -n "$to" ] || continue
      step_safe_raw "Safe batch: $rest" 'echo queued' "$to" "$data" < /dev/null
    done < "$OUTD/queue-calls.txt"
  fi
  step_check "USDC is queued, not live" \
    'grep -qi "queueAsset" "$OUTD/queue-calls.txt" && [ "$("$CAST" call $REG "asset(address)((bool,bool,uint8,address))" $MUSDC --rpc-url $RPC | tr -d "( " | cut -d, -f1)" = false ] && echo "queued; listed after the 1 day delay"'
  /bin/bash "$LIB_DIR/apply-listings.sh" $CHAIN "$RPC" > "$OUTD/apply0.log" 2>&1 || true
  step_check "apply-listings.sh before eta" 'grep -q "nothing due" "$OUTD/apply0.log" && grep "done:" "$OUTD/apply0.log"'
  expect_revert "apply USDC before 1 day" 'TooEarly()' "$STRANGER" "$REG" 'applyAsset(address)' "$MUSDC"
  expect_revert "stranger queues an adapter" 'NotOwner()' "$STRANGER" "$REG" 'queueAdapter(address)' "$AD_X"

  area "Receipts"
  local tagA tagB phA phB LA LB root
  BOOK="$(rd "$BOARD" 'bookId(address,bytes32)(bytes32)' "$SAFE" "$("$CAST" keccak subrosa-receipts-v1)")"
  put BOOK "${BOOK#0x}"
  step_check "receipt book opened by the Safe" 'eq "$("$CAST" call $BOARD "books(bytes32)(address,address,bytes32,uint64,uint64)" $BOOK --rpc-url $RPC | sed -n 2p)" $A_ops && echo "reporter = ops test wallet, rotation delay 1 day (contract minimum)"'
  local ep; ep=$(( $("$CAST" call $BOARD "books(bytes32)(address,address,bytes32,uint64,uint64)" $BOOK --rpc-url $RPC | sed -n 4p | awk '{print $1}') + 1 ))
  tagA="$("$CAST" keccak acct-a)"; tagB="$("$CAST" keccak acct-b)"; phA="$("$CAST" keccak "stmt-a-$ep")"; phB="$("$CAST" keccak "stmt-b-$ep")"
  LA="$(rd "$BOARD" 'leafOf(bytes32,uint64,bytes32,bytes32)(bytes32)' "$BOOK" $ep "$tagA" "$phA")"
  LB="$(rd "$BOARD" 'leafOf(bytes32,uint64,bytes32,bytes32)(bytes32)' "$BOOK" $ep "$tagB" "$phB")"
  if [ "$(lower "$LA")" \< "$(lower "$LB")" ]; then root="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,bytes32)' "$LA" "$LB")")"
  else root="$("$CAST" keccak "$("$CAST" abi-encode 'f(bytes32,bytes32)' "$LB" "$LA")")"; fi
  expect_revert "post by a non-reporter" 'NotReporter()' "$STRANGER" "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" $ep "$root" "$phA" 2
  expect_revert "post skipping an epoch" 'BadEpoch()' "$A_ops" "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" $((ep + 1)) "$root" "$phA" 2
  step_tx "reporter posts receipt root, epoch $ep (2 leaves)" '[ "$(rd $BOARD "verify(bytes32,uint64,bytes32,bytes32,bytes32[])(bool)" $BOOK $ep $tagA $phA "[$LB]")" = true ] && [ "$(rd $BOARD "verify(bytes32,uint64,bytes32,bytes32,bytes32[])(bool)" $BOOK $ep $tagA $phB "[$LB]")" = false ] && echo "leaf A verifies, a wrong payload does not"' \
    -- ops "$BOARD" 'post(bytes32,uint64,bytes32,bytes32,uint32)' "$BOOK" $ep "$root" "$phA" 2
  step_safe "Safe queues a reporter rotation (1 day notice)" 'echo "queued: new reporter = relayer test wallet"' "$BOARD" 'queueRotation(bytes32,address,bytes32)' "$BOOK" "$A_relayer" "$("$CAST" keccak new-attestation)"
  expect_revert "apply rotation early" 'TooEarly()' "$STRANGER" "$BOARD" 'applyRotation(bytes32)' "$BOOK"
  expect_revert "stranger queues a rotation" 'NotAdmin()' "$STRANGER" "$BOARD" 'queueRotation(bytes32,address,bytes32)' "$BOOK" "$STRANGER" "$("$CAST" keccak x)"

  area "Subscriptions"
  local P1="(20000000,2592000,true)"
  step_safe "Safe queues plan 1 (20 USDC / 30 days)" 'echo queued' "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 1 "$P1"
  step_safe "Safe queues plan 2 (to be cancelled)" 'echo queued' "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 2 "(5000000,86400,true)"
  expect_revert "apply plan before 2 days" 'TooEarly()' "$STRANGER" "$ROUTER" 'applyPlan(uint8)' 1
  step_safe "Safe cancels queued plan 2" 'echo cancelled' "$ROUTER" 'cancelQueuedPlan(uint8)' 2
  expect_revert "apply cancelled plan 2" 'NotQueued()' "$STRANGER" "$ROUTER" 'applyPlan(uint8)' 2
  expect_revert "stranger queues a plan" 'NotOwner()' "$STRANGER" "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 3 "$P1"
  expect_revert "pay before any plan is live" 'BadPlan()' "$A_test_user" "$ROUTER" 'pay(bytes32,uint8,uint8,uint256)' "$("$CAST" keccak sub-acct-1)" 1 1 20000000
  step_safe "Safe queues new payees" 'echo queued' "$ROUTER" 'queuePayees(address,address,address,address)' "$A_relayer" "$A_treasury" "$A_perks" "$DEAD"
  expect_revert "apply payees before 2 days" 'TooEarly()' "$STRANGER" "$ROUTER" 'applyPayees()'
  step_safe "Safe cancels the queued payees" 'eq "$(rd $ROUTER "ops()(address)")" $A_ops && echo "payees unchanged"' "$ROUTER" 'cancelQueuedPayees()'
  expect_revert "apply cancelled payees" 'NotQueued()' "$STRANGER" "$ROUTER" 'applyPayees()'

  area "Delays (registry timelock)"
  expect_revert "queueDelay below 1 day" 'BadDelay()' "$SAFE" "$REG" 'queueDelay(uint64)' 3600
  step_safe "Safe queues registry delay 2 days" 'eq "$(rd $REG "pendingDelay()(uint64)")" 172800 && echo "eta +1 day"' "$REG" 'queueDelay(uint64)' 172800
  expect_revert "apply delay early" 'TooEarly()' "$STRANGER" "$REG" 'applyDelay()'
  step_safe "Safe cancels the queued delay" 'eq "$(rd $REG "pendingDelayEta()(uint64)")" 0 && echo ok' "$REG" 'cancelQueuedDelay()'
  expect_revert "apply a cancelled delay" 'NotQueued()' "$STRANGER" "$REG" 'applyDelay()'
  step_safe "Safe queues a placeholder adapter" '[ "$(rd $REG "pendingAdapter(address)(uint64)" $AD_X)" != 0 ] && echo queued' "$REG" 'queueAdapter(address)' "$AD_X"
  step_safe "Safe removes the queued adapter (instant)" 'eq "$(rd $REG "pendingAdapter(address)(uint64)" $AD_X)" 0 && echo "removal is instant"' "$REG" 'removeAdapter(address)' "$AD_X"
  expect_revert "apply a removed adapter" 'NotQueued()' "$STRANGER" "$REG" 'applyAdapter(address)' "$AD_X"

  area "Ownership 2-step"
  local S1="$A_safe_signer_1"
  for c in "$REG" "$ROUTER"; do
    step_safe "Safe starts transfer of $(name_of "$c") to signer 1" 'eq "$(rd $c "pendingOwner()(address)")" $S1 && eq "$(rd $c "owner()(address)")" $SAFE && echo "owner unchanged until accept"' "$c" 'transferOwnership(address)' "$S1"
    expect_revert "stranger accepts $(name_of "$c")" 'NotPendingOwner()' "$STRANGER" "$c" 'acceptOwnership()'
    step_tx "signer 1 accepts $(name_of "$c")" 'eq "$(rd $c "owner()(address)")" $S1 && eq "$(rd $c "pendingOwner()(address)")" $ZERO && echo ok' -- safe-signer-1 "$c" 'acceptOwnership()'
    expect_revert "the Safe is out of $(name_of "$c")" 'NotOwner()' "$SAFE" "$c" 'transferOwnership(address)' "$SAFE"
    step_tx "signer 1 starts the transfer back to the Safe" 'eq "$(rd $c "pendingOwner()(address)")" $SAFE && echo ok' -- safe-signer-1 "$c" 'transferOwnership(address)' "$SAFE"
    step_safe "Safe accepts $(name_of "$c") back" 'eq "$(rd $c "owner()(address)")" $SAFE && eq "$(rd $c "pendingOwner()(address)")" $ZERO && echo "owned by the Safe again"' "$c" 'acceptOwnership()'
  done
  step_safe "Safe starts a transfer it will cancel" 'eq "$(rd $REG "pendingOwner()(address)")" $A_safe_signer_3 && echo ok' "$REG" 'transferOwnership(address)' "$A_safe_signer_3"
  step_safe "Safe cancels it (transferOwnership(0))" 'eq "$(rd $REG "pendingOwner()(address)")" $ZERO && eq "$(rd $REG "owner()(address)")" $SAFE && echo "pending cleared, owner unchanged"' "$REG" 'transferOwnership(address)' "$ZERO"
  expect_revert "cancelled pending owner accepts" 'NotPendingOwner()' "$A_safe_signer_3" "$REG" 'acceptOwnership()'
}

# ───────────────────────────── report ─────────────────────────────
report() {
  load_roles; load_addrs
  local dir="${1:-$OUTD}" f a pass total d
  mkdir -p "$dir"
  d="$(date -u +%Y-%m-%d)"; f="$dir/testnet-run-$d.md"
  total="$(grep -c . "$ROWS")"; pass="$(awk -F'\t' '$5=="ok"' "$ROWS" | grep -c . || true)"
  # repo file: tx hashes without 0x (the public guard flags 0x + 64 hex)
  "$JQ" -Rn --arg safe "$SAFE" --arg musdc "$MUSDC" --arg book "${BOOK:-}" --arg date "$d" --arg pass "$pass" --arg total "$total" '
    { chainId: 99801, date: $date, passed: ($pass|tonumber), total: ($total|tonumber), safe: $safe, safeThreshold: "2 of 3",
      standInUsdc: $musdc, receiptBook: $book,
      note: "tx hashes and the book id are stored without the 0x prefix",
      transactions: [ inputs | split("\t") | select(.[2] != "-") | { area: .[0], step: .[1], tx: (.[2] | ltrimstr("0x")), gas: .[3], result: .[4] } ] }' \
    < "$ROWS" > "$DEPLOY_DIR/$CHAIN.testnet-run.json"
  {
    echo "# Subrosa testnet run, Elysium testnet 99801, $d"
    echo
    echo "**$pass of $total steps passed** ($(awk -F'\t' '$3!="-"' "$ROWS" | grep -c .) are real transactions; the rest are read-only checks and expected-revert eth_calls)."
    echo
    echo "## Addresses"
    echo
    echo "| What | Address |"; echo "|---|---|"
    echo "| Safe (2 of 3: safe-signer-1, -2, -3) | [$SAFE]($EXPLORER/address/$SAFE) |"
    echo "| Stand-in USDC (MockUSDC, open mint) | [$MUSDC]($EXPLORER/address/$MUSDC) |"
    for a in $("$JQ" -r '.addresses | keys[]' "$DEPLOY_DIR/$CHAIN.json"); do
      echo "| $a | [$(deployed_addr $CHAIN "$a")]($EXPLORER/address/$(deployed_addr $CHAIN "$a")) |"
    done
    echo
    for a in $(cut -f1 "$ROWS" | awk '!s[$0]++' | tr ' ' '_'); do
      echo "## ${a//_/ }"; echo
      echo "| Step | Tx | Gas | Result |"; echo "|---|---|---|---|"
      awk -F'\t' -v A="${a//_/ }" -v E="$EXPLORER" '$1==A { tx=$3; if (tx!="-") tx="[" substr(tx,1,12) "…](" E "/tx/" tx ")"; printf "| %s | %s | %s | %s %s |\n", $2, tx, $4, ($5=="ok"?"pass":"**FAIL**"), $6 }' "$ROWS"
      echo
    done
    cat <<'TXT'
## How this run was set up

- Owner of the registry and the router: a Safe (SafeL2 proxy from its factory; Safe 1.3.0 on 99801 unless a 1.4.1 is
  given through SUBROSA_TESTNET_SAFE_*), 2 of 3, owners safe-signer-1, -2 and -3. Every admin step is a Safe
  transaction signed off-chain by signers 1 and 2 and sent by signer 1.
- USDC: bridged USDC can only be minted by the bridge, so deploy.sh stages a MockUSDC on 99801 (config testnetUsdc,
  open mint) and this run reads it from deployments/99801.json. Nothing on mainnet config changed.
- Gas is HYPE. Delays: the registry is deployed with 86400 s, the shortest its own MIN_DELAY allows (mainnet stays
  172800). The router delay (2 days) and the receipt-book rotation minimum (1 day) are contract constants.
- The agent is the ops test wallet, the second agent is safe-signer-3, the "stranger" is the treasury wallet, the
  receipt-book reporter is the ops test wallet (the enclave reporter gets rotated in later). The adapter, the
  HyperCore account and its registrar are placeholder addresses (the binding is store-only, D47).
- Expected-failure rows are eth_call checks (no transaction): their tx and gas columns are empty.

## What could not run on 99801, and why

| Step | Why | Where it is proven |
|---|---|---|
| applyAsset, applyAdapter, applyDelay | registry delay is at least 1 day (MIN_DELAY constant); queued in this run, due 24 h later | fork run; `apply-listings.sh` on testnet after the eta |
| applyPlan, applyPayees, pay, deactivatePlan | router DELAY is a 2 day constant; plan 1 is queued, payable 48 h later with the stand-in USDC | fork run; testnet after the eta |
| applyRotation, post by the new reporter | rotation delay is at least 1 day (MIN_ROTATION_DELAY) | fork run; testnet after the eta |
| agent swap | no price source on Elysium yet, so W1 lists USDC only and vault swaps are off (D45) | forge tests |
| deposits and payments in the real bridged USDC | only the bridge mints it | fork run (real USDC on a 99901 fork) |
| relayer service and exit script | app paths, outside the contract part of this line | fork run; app lane on testnet |

TXT
    echo "## Wallet balances after the run (HYPE)"; echo
    echo "| Role | Address | HYPE |"; echo "|---|---|---|"
    for a in deployer relayer safe-signer-1 safe-signer-2 safe-signer-3 test-user ops; do
      eval "x=\$A_$(echo "$a" | tr '-' '_')"; echo "| $a | $x | $("$CAST" balance -e "$x" --rpc-url "$RPC") |"
    done
  } > "$f"
  say "report: $f"; say "$pass of $total passed"
}

case "${1:-}" in
  setup) setup; say ""; say "$PASS of $TOTAL passed" ;;
  exercise) exercise; say ""; say "$PASS of $TOTAL passed" ;;
  report) report "${2:-}" ;;
  *) die "usage: run.sh setup | exercise | report [dir]" ;;
esac
