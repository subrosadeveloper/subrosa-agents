#!/bin/bash
# policy-limits.sh on a local anvil: deploy, put a plan on sale through the router timelock, open a vault, then the
# script prints the limits the contracts hold (constants, plan, the vault's policy), sends nothing, refuses a wrong
# chain id, and --fork reads the same from an anvil fork it starts and stops by its own pid.
. "$(cd "$(dirname "$0")/../../deploy/test" && pwd -P)/helpers.sh"
PL="$(cd "$T_DIR/../../ops" && pwd -P)/policy-limits.sh"
start_anvil 31337
/bin/bash "$D_DIR/deploy.sh" 31337 "$RPC" > "$WORK/deploy.log" || fail "deploy"
ROUTER="$(deployed_addr 31337 SubscriptionRouter)"; FAC="$(deployed_addr 31337 AgentVaultFactory)"
RO="$("$CAST" call "$ROUTER" 'owner()(address)' --rpc-url "$RPC")"
impersonate "$RO"
send_as "$RO" "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 1 '(19000000,2592000,true)' || fail "queuePlan"
send_as "$RO" "$ROUTER" 'queuePlan(uint8,(uint96,uint32,bool))' 2 '(49000000,2592000,true)' || fail "queuePlan 2"
warp 172800
send_as "$RO" "$ROUTER" 'applyPlan(uint8)' 1 || fail "applyPlan"
U="$(new_actor)"; AG="$(new_actor)"
until_ts=$(( $("$CAST" block --rpc-url "$RPC" -f timestamp) + 30 * 86400 ))
SALT="$("$CAST" keccak policy-limits-test)"
send_as "$U" "$FAC" 'open(bytes32,(address,uint64,uint64,uint64,uint16))' "$SALT" "($AG,$until_ts,1000000000,250000000,100)" || fail "open vault"
V="$("$CAST" call "$FAC" 'vaultOf(address,bytes32)(address)' "$U" "$SALT" --rpc-url "$RPC")"

b0="$(blocknum)"
/bin/bash "$PL" 31337 "$RPC" --vault "$V" > "$WORK/pl.txt" 2>&1 || { cat "$WORK/pl.txt"; fail "policy-limits exit"; }
[ "$(blocknum)" = "$b0" ] || fail "the read moved the chain"
ok "read-only: block $b0 before and after"
need() { grep -qF "$1" "$WORK/pl.txt" || { cat "$WORK/pl.txt"; fail "missing line: $1"; }; }
need "counted in buckets of 10800 s (3 hours)"
need "slippage ceiling an owner can set: 2000 bps (20.00%)"
need "split of every payment: treasury 1000 bps (10.00%), perks 500 bps (5.00%), burn 500 bps (5.00%), operations the rest"
need "price bound per period: 10000.00 USD; period bounds 86400 s (1 days) to 31622400 s (366 days); at most 12 periods per payment"
need "plan and payee changes wait: 172800 s (2 days), then expire after: 1209600 s (14 days)"
need "plan 1: 19.00 USD per 2592000 s (30 days), on sale"
need "plan 2 pending: 49.00 USD per 2592000 s (30 days), eta"
need "reporter rotation delay bounds: 86400 s (1 days) to 2592000 s (30 days)"
need "day cap: 1000.00 USD; used in the window: 0.00 USD; left: 1000.00 USD"
need "per-trade cap: 250.00 USD"
need "slippage bound: 100 bps (1.00%)"
need "all reads answered"
[ -f "$OUT_DIR/31337/policy-limits.txt" ] || fail "no report file"
ok "constants, plans (set and pending) and the vault policy printed"

if /bin/bash "$PL" 99901 "$RPC" > "$WORK/wrong.txt" 2>&1; then fail "wrong chain id accepted"; fi
grep -q "is chain 31337, not 99901" "$WORK/wrong.txt" || fail "wrong chain refusal text"
ok "wrong chain id refused"

FP="$(free_port)"
SUBROSA_FORK_PORT="$FP" /bin/bash "$PL" --fork 31337 "$RPC" > "$WORK/fork.txt" 2>&1 || { cat "$WORK/fork.txt"; fail "--fork exit"; }
grep -qF "plan 1: 19.00 USD per 2592000 s (30 days), on sale" "$WORK/fork.txt" || fail "--fork did not read the plan"
! lsof -nP -iTCP:"$FP" -sTCP:LISTEN >/dev/null 2>&1 || fail "--fork left its anvil running"
ok "--fork read the same limits and stopped its own anvil"
pass
