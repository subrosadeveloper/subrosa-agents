# Hosting (the box)

| File | What it is |
|---|---|
| `subrosa-*.service` | the systemd units for the relayer, statements, bot and MCP services |
| `subrosa-run` | the launcher the units call |
| `mcp.Caddyfile` | the MCP service's reverse proxy |
| `api.Caddyfile`, `render-api-caddy.sh` | the api host's reverse proxy: a TEMPLATE (D83). The script fills the statements and enclave upstreams from `app/deployments/99901.enclave.json` (the CVM gateway URLs) into `out/api.Caddyfile`; install only the rendered file (launch-day steps: app/scripts/deploy/README.md) |
| `test_api_caddy.py`, `test_render_api_caddy.py` | every statements route is proxied; the rendered file routes each path to the right upstream and 404s the rest; the edge secret header goes to the CVM upstreams only (D84) |
| `owner/make-edge-secret.sh`, `test_edge_secret.py` | D84: writes the edge secret root-only on the box and its sha256 into the operator env, neither shown (runbook below) |
| `sbin/subrosa-deploy`, `sbin/subrosa-restart` | root wrappers the release runner calls (sudoers: app/scripts/release/sudoers) |
| `owner/save-vercel-read-token.sh` | owner script: saves the Vercel token the release runner reads (below) |
| `subrosa-uptime`, `subrosa-uptime.{service,timer}` | uptime check every 2 min: enabled units active, loopback health by content, Postgres ready; status in /var/lib/subrosa-uptime/status.txt, optional alert hook in /etc/subrosa/uptime.env |
| `test_service_names.py`, `test_deploy_git.py`, `test_uptime.py` | unit names match the sudoers lines; the deploy's git handling |

## Runbook: the edge secret (D84)

The Phala gateway URLs of the enclave and statements services are public, so anyone can call them directly and send
any `CF-IPCountry` or `X-Forwarded-For`. The api host Caddy proves a request came through it with the header
`x-subrosa-edge`, set from `{env.SUBROSA_EDGE_SECRET}` on the `@enclave` and `@statements` upstreams only (the
relayer and region upstreams drop a client-sent copy; `render-api-caddy.sh` refuses any other layout). The enclave
holds only the sha256 (`ENCLAVE_EDGE_SECRET_SHA256`, sealed into the CVM by `phala-deploy.sh`) and trusts the country
and the client address only when the header matches; otherwise the country is unknown and new seats and new
mandates are refused. Reduce-only, status and links are never gated; exits never pass through the enclave. A
`NET=mainnet` enclave refuses to boot without the hash. The statements service reads no client address and needs none.

1. Lead, before the CVM deploy (no owner input; nothing is typed or shown), on this Mac:
   `SUBROSA_SSH=<the server's root ssh alias> /bin/bash app/hosting/owner/make-edge-secret.sh`
   On the server it writes a random 32-byte secret straight into `/etc/caddy/subrosa-edge.env` (root:root 600, one
   line `SUBROSA_EDGE_SECRET=...`) and the drop-in `/etc/systemd/system/caddy.service.d/subrosa-edge.conf`
   (`EnvironmentFile=` that file; systemd reads it as root before Caddy starts), then `systemctl daemon-reload`. Only
   the sha256 comes back, appended as `ENCLAVE_EDGE_SECRET_SHA256` to `~/.subrosa/phala/99901.operator.env` (mode
   600). It refuses if either side already has one.
2. Caddy reads its environment only when it starts, so after installing the rendered api Caddyfile
   (app/scripts/deploy/README.md, launch day step 3) restart it once: `systemctl restart caddy` (a reload does not
   see a new env file). Check without showing it:
   `tr '\0' '\n' < /proc/$(systemctl show -p MainPID --value caddy)/environ | grep -c '^SUBROSA_EDGE_SECRET='` prints 1.
3. Proof from outside: a direct unsigned
   `curl -sS -X POST -H 'content-type: application/json' -H 'CF-IPCountry: DE' -d '{"venue":"hl-tradexyz"}' <enclaveUrl>/v1/masters/0x0000000000000000000000000000000000000000/agents`
   answers 403 `{"allowed":false,...}` (the forged country is ignored); the same request through
   `https://api.subrosa-agents.com` from an allowed country does not answer that 403.

If Caddy runs without the secret the header is empty and the enclave refuses new seats (fail closed); exits are
unaffected. Rotate: remove `/etc/caddy/subrosa-edge.env` and the `ENCLAVE_EDGE_SECRET_SHA256` line, run step 1 again,
seal the new hash into the running CVM's env (`phala envs encrypt` then `phala envs update --encrypted-env`, as
`phala-deploy.sh --apply` does; `--apply` itself refuses an existing CVM) and restart Caddy. Between the two steps new
seats are refused; exits are not.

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
