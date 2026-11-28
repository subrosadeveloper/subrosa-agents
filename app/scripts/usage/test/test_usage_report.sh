#!/bin/bash
# Board line 30: the server wrapper prints the six lines from log fixtures, says "unknown (why)" for the database and
# chain when they are not configured, reads an env file, and stops on bad input. No network, no database.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
AFX="$(cd "$U_DIR/../../../app/test/usage/fixtures" && pwd -P)"
export BUN="${BUN:-$(command -v bun || echo /opt/homebrew/bin/bun)}"
printf 'USAGE_TEAM_CHATS=999\nUSAGE_OWN_IPS=192.0.2.1\n' > "$WORK/usage.env"
( cd "$WORK" && env -u USAGE_DATABASE_URL -u USAGE_RPC_URL /bin/bash "$U_DIR/usage_report.sh" --env-file usage.env \
  --since 2026-11-12T00:00:00Z --relayer-log "$AFX/relayer.log" --access-log "$AFX/proxy.log" ) > "$WORK/out" 2>&1 \
  || fail "report failed: $(cat "$WORK/out")"
grep -q 'Left out: 1 own IPs, 0 team wallets, 1 team chats.' "$WORK/out" || fail "env file not read: $(head -1 "$WORK/out")"
[ "$(grep -cE '^[1-6]\. ' "$WORK/out")" = 6 ] || fail "not six lines: $(cat "$WORK/out")"
grep -qx '1. Visitors: about 3 (distinct outside IPs, since 2026-11-12T00:00:00Z), 3 API requests; our own IPs left out (requests: 1).' "$WORK/out" || fail "line 1: $(cat "$WORK/out")"
grep -qx '3. Vaults: unknown (USAGE_RPC_URL not set).' "$WORK/out" || fail "line 3"
grep -qx '6. Relayed: 3 txs mined (open 1, withdraw 1, revoke 1), 1 reverted; refused region 2, rate 1.' "$WORK/out" || fail "line 6"
ok "six lines from fixtures; missing sources said"
/bin/bash "$U_DIR/usage_report.sh" --since yesterday > "$WORK/out" 2>&1 && fail "bad --since accepted"
grep -q 'STOP: --since must be ISO UTC' "$WORK/out" || fail "bad --since not named"
USAGE_TEAM_WALLETS=0x12 /bin/bash "$U_DIR/usage_report.sh" > "$WORK/out" 2>&1 && fail "bad team wallet accepted"
grep -q 'STOP: bad team wallet' "$WORK/out" || fail "bad wallet not named"
USAGE_DATABASE_URL='postgres://u:secretpw@127.0.0.1:1/x' /bin/bash "$U_DIR/usage_report.sh" > "$WORK/out" 2>&1 || fail "db down should be unknown, not a stop"
grep -q 'unknown (database read failed' "$WORK/out" || fail "db failure not said: $(cat "$WORK/out")"
grep -q 'secretpw' "$WORK/out" && fail "database password reached the output"
ok "bad input stops; a database that is down is 'unknown', and its url is not printed"
pass
