# Hosting (the box)

| File | What it is |
|---|---|
| `subrosa-*.service` | the systemd units for the relayer, statements, bot and MCP services |
| `subrosa-run` | the launcher the units call |
| `mcp.Caddyfile` | the MCP service's reverse proxy |
| `api.Caddyfile`, `render-api-caddy.sh` | the api host's reverse proxy: a TEMPLATE (D83). The script fills the statements and enclave upstreams from `app/deployments/99901.enclave.json` (the CVM gateway URLs) into `out/api.Caddyfile`; install only the rendered file (launch-day steps: app/scripts/deploy/README.md) |
| `test_api_caddy.py`, `test_render_api_caddy.py` | every statements route is proxied; the rendered file routes each path to the right upstream and 404s the rest |
| `sbin/subrosa-deploy`, `sbin/subrosa-restart` | root wrappers the release runner calls (sudoers: app/scripts/release/sudoers) |
| `owner/save-vercel-read-token.sh` | owner script: saves the Vercel token the release runner reads (below) |
| `subrosa-uptime`, `subrosa-uptime.{service,timer}` | uptime check every 2 min: enabled units active, loopback health by content, Postgres ready; status in /var/lib/subrosa-uptime/status.txt, optional alert hook in /etc/subrosa/uptime.env |
| `test_service_names.py`, `test_deploy_git.py`, `test_uptime.py` | unit names match the sudoers lines; the deploy's git handling |

## Runbook: the Vercel token for "frontend live"

The release runner treats an update that changes `site/` as live only when the Vercel production deployment of that
exact sha is READY (app/scripts/release/README.md, "One pass"). It asks the root wrapper
`/usr/local/sbin/subrosa-release-vercel <sha>`, which reads a token only root can read and prints one word: READY,
BUILDING, ERROR or none. The token is never printed, logged or passed on a command line.

1. Owner: make a token at vercel.com (Account Settings, Tokens), scoped to the team that owns the `subrosa-site` project,
   with an expiry you will renew. Then, in your own Terminal:
   `SUBROSA_SSH=<the server's root ssh alias> bash app/hosting/owner/save-vercel-read-token.sh`
   Type the token at the hidden prompt. It writes `/etc/subrosa-release/vercel-token` (root:root 0600) and prints the
   file's owner, mode and size, then `token ok: project subrosa-site` once the wrapper is installed. Paste that output
   back, never the token.
2. Lead (installing): copy `app/scripts/release/sbin/subrosa-release-vercel` to `/usr/local/sbin/` (root 0755), install
   the sudoers file with `visudo -cf` first and `visudo -c` after (root session open), and set `VERCEL_PROJECT` and
   `VERCEL_TEAM` in `/etc/subrosa-release/paths.conf` (see paths.conf.example).
3. Proof before arming: `sudo -u subrosa-release sudo -n /usr/local/sbin/subrosa-release-vercel <current private main sha>`
   prints READY (for a sha that changed `site/`; a sha Vercel never built prints none).

Without a saved token the wrapper exits 3 and the runner falls back to the site fingerprint (`SITE_URL`: the live
page's hashed assets must change), which only warns. Rotate: run the owner script again (it replaces the file).
Remove: `sudo rm /etc/subrosa-release/vercel-token` (the runner falls back at once).
