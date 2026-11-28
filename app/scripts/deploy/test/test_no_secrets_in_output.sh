#!/bin/bash
# R10: no --private-key, no echo/printf of a *KEY*/*PASS* variable, no 32-byte hex (key-shaped) value on stdout/stderr.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
for s in lib.sh deploy.sh queue-listings.sh apply-listings.sh; do
  grep -n -- '--private-key\|--mnemonic\|--password\|PRIVATE_KEY\|ETH_PASSWORD\|interactive' "$D_DIR/$s" && fail "$s takes a key or password on the command line"
  grep -nE '(echo|printf|say)[^#]*\$\{?[A-Za-z_]*(KEY|PASS|key|pass)' "$D_DIR/$s" && fail "$s prints a key/password variable"
done
ok "scripts: no key/password flags, no printing of KEY/PASS variables"
start_anvil 31337
{ /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC"; /bin/bash "$D_DIR/deploy.sh" 31337 "$RPC"
  /bin/bash "$D_DIR/queue-listings.sh" 31337 "$RPC"; exec_batch 31337 "$LOCAL_SAFE"; warp 172800
  /bin/bash "$D_DIR/apply-listings.sh" 31337 "$RPC"; } > "$WORK/all" 2>&1 || fail "run failed: $(tail -3 "$WORK/all")"
grep -nE '0x[0-9a-fA-F]{64}' "$WORK/all" && fail "a 32-byte hex value reached the output"
grep -rniE 'private.?key|password' "$OUT_DIR/logs" | grep -viE 'enter (keystore )?password' && fail "logs mention a key or password"
ok "$(wc -l < "$WORK/all" | tr -d ' ') output lines and the logs: no 32-byte hex, no key material"
pass
