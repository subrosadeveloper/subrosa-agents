#!/bin/bash
# Board line 39: doctor.sh checks modes and that each keystore opens to the listed address, and prints no secret.
# Throwaway keystores in a temp dir; the RPC is unreachable on purpose, so nothing touches a chain.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
KS="$WORK/ks"; mkdir -p "$KS"; chmod 700 "$KS"
mk() {
  /usr/bin/openssl rand -hex 32 > "$KS/subrosa-testnet-$1.password"; chmod 600 "$KS/subrosa-testnet-$1.password"
  CAST_PASSWORD="$(cat "$KS/subrosa-testnet-$1.password")" "$CAST" wallet new "$KS" "subrosa-testnet-$1" 2>&1 \
    | grep -Eo '0x[0-9a-fA-F]{40}' | head -1
}
a1="$(mk alpha)"; a2="$(mk beta)"; chmod 600 "$KS"/subrosa-testnet-alpha "$KS"/subrosa-testnet-beta
printf 'alpha=%s\nbeta=%s\n' "$a1" "$a2" > "$WORK/wallets.env"
run() { SUBROSA_KEYSTORE_DIR="$KS" SUBROSA_WALLETS_ENV="$WORK/wallets.env" /bin/bash "$D_DIR/doctor.sh" http://127.0.0.1:1 > "$WORK/doctor.log" 2>&1; }
run || fail "clean set failed: $(cat "$WORK/doctor.log")"
[ "$(grep -c 'address matches' "$WORK/doctor.log")" = "2" ] || fail "addresses not matched: $(cat "$WORK/doctor.log")"
ok "two keystores pass, addresses match"
SUBROSA_KEYSTORE_DIR="$KS" SUBROSA_WALLETS_ENV="$WORK/wallets.env" /bin/bash "$D_DIR/doctor.sh" testnet http://127.0.0.1:1 > "$WORK/doctor.log" 2>&1 \
  || fail "explicit testnet argument failed: $(cat "$WORK/doctor.log")"
grep -q '== testnet wallets (chain 99801): 2 roles' "$WORK/doctor.log" || fail "testnet header"
ok "doctor.sh testnet <rpc> equals the old doctor.sh <rpc>"
chmod 644 "$KS/subrosa-testnet-beta.password"
run && fail "a 644 password file passed"
grep -q 'beta: password file mode 644' "$WORK/doctor.log" || fail "mode not named: $(cat "$WORK/doctor.log")"
chmod 600 "$KS/subrosa-testnet-beta.password"; ok "loose mode refused"
printf 'alpha=%s\nbeta=%s\n' "$a2" "$a1" > "$WORK/wallets.env"
run && fail "swapped addresses passed"
grep -q 'alpha: keystore opens to' "$WORK/doctor.log" || fail "mismatch not named"; ok "address mismatch refused"
grep -nE '0x[0-9a-fA-F]{64}' "$WORK/doctor.log" && fail "a 32-byte hex value reached the output"
grep -iE 'private|secret' "$WORK/doctor.log" && fail "output mentions key material"
grep -n -- '--private-key\|--unsafe-password\|CAST_PASSWORD\|cat "\$pw"' "$D_DIR/doctor.sh" && fail "doctor reads or passes a secret itself"
grep -nE '(cast|"\$CAST") +(send|publish|rpc|wallet sign)|--broadcast' "$D_DIR/doctor.sh" && fail "doctor can sign or send"
ok "no secret in output; doctor never reads a password itself, never signs or sends"
pass
