# Hosting (the box)

| File | What it is |
|---|---|
| `subrosa-*.service` | the systemd units for the relayer, statements, bot and MCP services |
| `subrosa-run` | the launcher the units call |
| `mcp.Caddyfile` | the MCP service's reverse proxy |
| `api.Caddyfile`, `render-api-caddy.sh` | the api host's reverse proxy: a TEMPLATE (D83). The script fills the statements and enclave upstreams from `app/deployments/99901.enclave.json` (the CVM gateway URLs) into `out/api.Caddyfile`; install only the rendered file (launch-day steps: app/scripts/deploy/README.md) |
| `test_api_caddy.py`, `test_render_api_caddy.py` | every statements route is proxied; the rendered file routes each path to the right upstream and 404s the rest; the edge secret header goes to the CVM upstreams only (D84) |
| `owner/make-edge-secret.sh`, `test_edge_secret.py` | D84: writes the edge secret on the box as the Caddy import file `/etc/caddy/subrosa-edge.caddy` (root:caddy 640) and its sha256 into the operator env, neither shown (runbook below); the test also fails if any README or script here says to restart the shared Caddy |
| `sbin/subrosa-deploy`, `sbin/subrosa-restart` | root wrappers the release runner calls (sudoers: app/scripts/release/sudoers) |
| `owner/save-vercel-read-token.sh` | owner script: saves the Vercel token the release runner reads (below) |
| `subrosa-uptime`, `subrosa-uptime.{service,timer}` | uptime check every 2 min: enabled units active, loopback health by content, Postgres ready; status in /var/lib/subrosa-uptime/status.txt, optional alert hook in /etc/subrosa/uptime.env |
| `test_service_names.py`, `test_deploy_git.py`, `test_uptime.py` | unit names match the sudoers lines; the deploy's git handling |

## Runbook: the edge secret (D84)

The Phala gateway URLs of the enclave and statements services are public, so anyone can call them directly and send
any `CF-IPCountry` or `X-Forwarded-For`. The api host Caddy proves a request came through it with the header
`x-subrosa-edge`, which the `@enclave` and `@statements` reverse_proxy blocks only take from
`import /etc/caddy/subrosa-edge.caddy` (the relayer and region upstreams drop a client-sent copy; `render-api-caddy.sh`
refuses any other layout, a literal value or an env placeholder). The enclave
holds only the sha256 (`ENCLAVE_EDGE_SECRET_SHA256`, sealed into the CVM by `phala-deploy.sh`) and trusts the country
and the client address only when the header matches; otherwise the country is unknown and new seats and new
mandates are refused. Reduce-only, status and links are never gated; exits never pass through the enclave. A
`NET=mainnet` enclave refuses to boot without the hash. The statements service reads no client address and needs none.

The box Caddy is shared with Overdrive, so Subrosa only ever reloads it (`systemctl reload caddy`); a restart would drop
Overdrive's traffic and is never part of a Subrosa step. A reload re-reads every imported file, so the secret needs no
restart.

1. Lead, before the CVM deploy (no owner input; nothing is typed or shown), on this Mac:
   `SUBROSA_SSH=<the server's root ssh alias> /bin/bash app/hosting/owner/make-edge-secret.sh`
   On the server it writes a random 32-byte secret straight into the Caddy import file `/etc/caddy/subrosa-edge.caddy`
   (owner root, group caddy, mode 640, one directive `header_up x-subrosa-edge "..."`). Caddy runs as user caddy and
   `systemctl reload caddy` adapts the config as that user, so the caddy group must read it and nobody else may. It
   touches no unit, no env file and no systemd drop-in, and reloads nothing. Only the sha256 comes back, appended as
   `ENCLAVE_EDGE_SECRET_SHA256` to `~/.subrosa/phala/99901.operator.env` (mode 600). It refuses if either side already
   has one, and stops if the box has no caddy group.
2. Install the rendered api blocks (app/scripts/deploy/README.md, launch day step 3): backup, the snippet is already
   written (step 1), swap the two api blocks, `caddy validate --config /etc/caddy/Caddyfile`, `systemctl reload caddy`.
   Check without showing it: `stat -c '%U:%G %a' /etc/caddy/subrosa-edge.caddy` prints `root:caddy 640` and
   `sudo -u caddy test -r /etc/caddy/subrosa-edge.caddy && echo readable` prints `readable` (validate as root passes
   even when the caddy user cannot read the file; the reload would then fail and keep the old config).
3. Proof from outside: a direct unsigned
   `curl -sS -X POST -H 'content-type: application/json' -H 'CF-IPCountry: DE' -d '{"venue":"hl-tradexyz"}' <enclaveUrl>/v1/masters/0x0000000000000000000000000000000000000000/agents`
   answers 403 `{"allowed":false,...}` (the forged country is ignored); the same request through
   `https://api.subrosa-agents.com` from an allowed country does not answer that 403.

If the import file is missing, `caddy validate` fails and the old config keeps serving (restore the backup); the
enclave never sees an empty header from the new blocks. Exits are unaffected either way. Rotate: back up
`/etc/caddy/subrosa-edge.caddy`, remove it and the `ENCLAVE_EDGE_SECRET_SHA256` line, run step 1 again, seal the new
hash into the running CVM's env (`phala envs encrypt` then `phala envs update --encrypted-env`, as
`phala-deploy.sh --apply` does; `--apply` itself refuses an existing CVM), then `caddy validate --config
/etc/caddy/Caddyfile` and `systemctl reload caddy`. Between the two steps new seats are refused; exits are not.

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
