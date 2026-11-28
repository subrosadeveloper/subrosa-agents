#!/bin/bash
# doctor.sh mainnet reads the live Elysium set ~/.subrosa/elysium-mainnet-keystores/subrosa-elysium-<role>: names,
# modes and the addresses listed in the keys runbook only. No keystore is decrypted and no password file is opened or
# passed (cast here is a recorder that refuses every "wallet" call). A fake HOME and an unreachable RPC: no chain.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
TH="$WORK/home"; LS="$TH/.subrosa/elysium-mainnet-keystores"; mkdir -p "$TH/.foundry/bin" "$LS"; chmod 700 "$LS"
CALLS="$WORK/cast-calls"; : > "$CALLS"
cat > "$TH/.foundry/bin/cast" <<CAST
#!/bin/bash
printf '%s\n' "\$*" >> "$CALLS"
case "\$1" in wallet) exit 9 ;; esac
exit 1
CAST
chmod 755 "$TH/.foundry/bin/cast"
RB="$WORK/keys.md"
printf '# wallets\n| Role | Address | Pays | Notes |\n|---|---|---|---|\n' > "$RB"
for r in deployer relayer ops; do
  printf '{"crypto":{}}\n' > "$LS/subrosa-elysium-$r"; printf 'sentinel-not-a-password\n' > "$LS/subrosa-elysium-$r.password"
  chmod 600 "$LS/subrosa-elysium-$r" "$LS/subrosa-elysium-$r.password"
  printf '| %s | %s | x | |\n' "$r" "$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")" >> "$RB"
done
printf '{"crypto":{}}\n' > "$LS/subrosa-elysium-spare"; chmod 600 "$LS/subrosa-elysium-spare"
run() { HOME="$TH" SUBROSA_WALLETS_RUNBOOK="$RB" /bin/bash "$D_DIR/doctor.sh" mainnet http://127.0.0.1:1 > "$WORK/doctor.log" 2>&1; }
run || fail "live set failed: $(cat "$WORK/doctor.log")"
grep -q "== mainnet wallets (chain 99901): 3 roles from $RB" "$WORK/doctor.log" || fail "roles not read: $(cat "$WORK/doctor.log")"
grep -q "== Keystore dir $LS" "$WORK/doctor.log" || fail "not the live folder"
[ "$(grep -c 'listed (live set: not opened)' "$WORK/doctor.log")" = 3 ] || fail "roles: $(cat "$WORK/doctor.log")"
grep -q 'WARN keystore subrosa-elysium-spare has no listed address' "$WORK/doctor.log" || fail "unlisted keystore not named"
ok "live set: 3 listed roles found by name, one unlisted keystore named"
! grep -q '^wallet' "$CALLS" || fail "cast wallet was called: $(cat "$CALLS")"
! grep -q 'password' "$CALLS" || fail "a password file reached cast: $(cat "$CALLS")"
! grep -q 'sentinel' "$WORK/doctor.log" || fail "a password file was read into the output"
ok "no keystore opened, no password file passed to cast or printed"
chmod 644 "$LS/subrosa-elysium-ops"
run && fail "a 644 keystore passed"
grep -q 'ops: keystore mode 644' "$WORK/doctor.log" || fail "mode not named: $(cat "$WORK/doctor.log")"
chmod 600 "$LS/subrosa-elysium-ops"; rm "$LS/subrosa-elysium-relayer"
run && fail "a missing keystore passed"
grep -q 'relayer: no keystore' "$WORK/doctor.log" || fail "missing keystore not named"
ok "a loose mode and a missing keystore fail"
pass
