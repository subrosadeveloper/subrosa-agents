#!/bin/bash
# usage_report.sh: "has anyone used it?" from measured numbers only (board line 30). Runs on the server. Read-only:
# SELECTs in a READ ONLY transaction, log reads, eth_getLogs. Never signs or sends. macOS/Linux bash 3.2.
#   /bin/bash app/scripts/usage/usage_report.sh [--env-file FILE] [--since ISO_UTC] [--relayer-log FILE]...
#                                           [--access-log FILE]... [--from-block N]
#     launch day: [--deployments app/deployments/<chain>.json] [--funding-map FILE] [--mcp-log FILE]...
#                 [--wallets FILE] [--readings FILE] [--md FILE] [--telegram FILE]
#   (outside users = vault owners not in the team or the funding map and not paid a listed token by a team wallet;
#    deposits, withdrawals, MCP calls and gas runway from logged balance reads; the drafts are saved, never sent)
# Save service logs with time first, e.g.  docker logs --timestamps <relayer container> > relayer.log 2>&1
# The env file (server-only, never committed) holds USAGE_OWN_IPS, USAGE_TEAM_WALLETS, USAGE_TEAM_CHATS,
# USAGE_DATABASE_URL, USAGE_RPC_URL, USAGE_CHAIN_ID (99801 or 99901); see app/src/usage/main.ts for the rest.
# Output: a header, notes, then the owner's six lines. A missing source prints "unknown (why)".
set -eu
HERE="$(cd "$(dirname "$0")" && pwd -P)"
APP="$(cd "$HERE/../../../app" && pwd -P)"
BUN="${BUN:-$(command -v bun || echo /opt/homebrew/bin/bun)}"
[ -x "$BUN" ] || { echo "STOP: bun not found (set BUN)" >&2; exit 2; }
if [ "${1:-}" = "--env-file" ]; then
  [ -n "${2:-}" ] && [ -f "$2" ] || { echo "STOP: --env-file needs a readable file" >&2; exit 2; }
  f="$2"; shift 2
  exec "$BUN" --env-file="$f" "$APP/src/bin/usage.ts" "$@"
fi
exec "$BUN" "$APP/src/bin/usage.ts" "$@"
