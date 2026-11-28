#!/bin/bash
# Board line 30: burn and runway come from two stored readings (planned figure first), low wallets get the owner's
# top-up command shape, and the script only ever reads (fake cast refuses anything else).
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
export USAGE_CAST="$FX/fake-cast.sh" FAKE_CAST_STATE="$WORK/state" FAKE_CAST_LOG="$WORK/calls"
export USAGE_WALLETS_FILE="$FX/wallets.txt" USAGE_READINGS="$WORK/sub/readings.tsv"
T0=1794441600
state() { printf '0x00000000000000000000000000000000000000d1 %s %s\n0x00000000000000000000000000000000000000d2 0.05 0\n0x00000000000000000000000000000000000000d3 0 0\n' "$1" "$2" > "$WORK/state"; }
run() { USAGE_NOW="$1" /bin/bash "$U_DIR/gas_runway.sh" 99801 http://rpc.invalid > "$WORK/out" 2>&1; }

state 0.010 5
run "$T0" || fail "first run: $(cat "$WORK/out")"
grep -q 'relayer .* 0.002000 *5.0 days planned (no reading an hour old yet)' "$WORK/out" || fail "planned figure: $(cat "$WORK/out")"
grep -q 'LOW (under 10 days): the owner tops it up, e.g. ~/.foundry/bin/cast send 0x00000000000000000000000000000000000000d1 --value <HYPE>ether' "$WORK/out" || fail "no top-up shape"
grep -q '^Gas: 0.060000 HYPE over 3 wallets; lowest runway relayer 5.0 days (planned); low: relayer; 0 measured, 1 planned.$' "$WORK/out" || fail "gas line: $(tail -3 "$WORK/out")"
[ "$(wc -l < "$USAGE_READINGS" | tr -d ' ')" = 3 ] || fail "readings not saved under a new folder"
ok "first run: planned figure, low wallet named, readings saved (mkdir -p)"

state 0.009 9
run $((T0 + 43200)) || fail "second run: $(cat "$WORK/out")"
grep -q 'relayer .* 0.009000 *9 *0.002000 *4.5 days measured over 12.0 h, 4 tx' "$WORK/out" || fail "measured burn: $(cat "$WORK/out")"
grep -q 'ops .* 0 *no spend measured over 12.0 h, 0 tx' "$WORK/out" || fail "no-spend wallet"
grep -q '^Gas: 0.059000 HYPE over 3 wallets; lowest runway relayer 4.5 days (measured); low: relayer; 3 measured, 0 planned.$' "$WORK/out" || fail "gas line 2: $(tail -3 "$WORK/out")"
cp "$WORK/out" "$WORK/second.out"
ok "second run: burn measured from the stored reading, per wallet"

state 0.0095 9
run $((T0 + 45000)) || fail "third run"
grep -q 'relayer .*0.000960 *9.9 days measured over 12.5 h, 4 tx' "$WORK/out" || fail "a reading under an hour old was used: $(grep relayer "$WORK/out")"
state 0.02 9
run $((T0 + 90000)) || fail "fourth run"
grep -q 'relayer .*planned (topped up in the last' "$WORK/out" || fail "top-up not recognised: $(grep relayer "$WORK/out")"
ok "readings under an hour old are skipped; a top-up is not counted as burn"

n="$(wc -l < "$USAGE_READINGS" | tr -d ' ')"
FAKE_CAST_DOWN=1 run $((T0 + 99999)) && fail "rpc down passed"
grep -q 'STOP: rpc unreachable' "$WORK/out" || fail "rpc down not said"
FAKE_CAST_CHAIN=99901 run $((T0 + 99999)) && fail "wrong chain passed"
grep -q 'STOP: rpc chain id 99901, want 99801' "$WORK/out" || fail "wrong chain not said"
[ "$(wc -l < "$USAGE_READINGS" | tr -d ' ')" = "$n" ] || fail "a failed run saved a reading"
/bin/bash "$U_DIR/gas_runway.sh" 1 > "$WORK/out" 2>&1 && fail "chain 1 accepted"
grep -q 'STOP: usage' "$WORK/out" || fail "bad chain not refused"
ok "rpc down, wrong chain and unknown chain stop without saving"

awk '{ print $1 }' "$WORK/calls" | sort -u | tr '\n' ' ' | grep -qx 'balance chain-id gas-price nonce to-unit ' || fail "unexpected cast calls: $(awk '{print $1}' "$WORK/calls" | sort -u | tr '\n' ' ')"
grep -nE '(cast|"\$CAST") +(send|publish|wallet|mktx|rpc)|--private-key|--broadcast|--keystore [^<]' "$U_DIR/gas_runway.sh" | grep -v 'echo "   LOW' && fail "gas_runway can sign or send"
ok "only read calls (balance, nonce, chain-id, gas-price); no signing path"
pass
