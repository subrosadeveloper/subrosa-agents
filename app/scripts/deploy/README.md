# Deploy from a fresh clone

Deployed to Elysium 99901 on 2026-12-07 (record: app/deployments/99901.json). These steps are what the owner scripts do; run them first against a local anvil
(chain 31337), where they always broadcast. Requirements: Foundry (`~/.foundry/bin/forge` and `cast`), `jq`, `/bin/bash`.

1. Fill the config. `contracts/script/config/<chainId>.json` needs `safe`, `usdc` and the four `payees` (ops, treasury,
   perks, burn), plus the venue addresses; a missing or zero field stops the script. `registryDelaySecs` is 172800 (2 days).
   On 99901 it also needs `safeThreshold` (2 or more) and `safeOwners` (the Safe's signers); the committed file has
   them, and `safe` stays the zero address until the Safe is created (the file's `_note` says how).
   `payees.burn` is the burn escrow Safe (D74): `burnEscrow` `0xd6db303D4EDA9407353306BE58EB31bd16268f6b` with `burnEscrowSaltNonce` 1, the owner
   Safe's signers and threshold (the owner Safe uses saltNonce 0). The 5% burn share is held there until the project token and a
   pool exist, then used to buy and burn. Deploy.s.sol creates it before the router when it has no code yet and stops
   unless its address, threshold and signers equal the config; deploy.sh refuses a dead or zero burn payee on 99901.
   `contracts/script/listings/<chainId>.json` is the list of assets, adapters and venues to queue.
2. Dry run. `/bin/bash app/scripts/deploy/deploy.sh <chainId> <rpcUrl>` simulates against the live chain, sends nothing and
   ends with `DRY RUN`. It checks the chain id, the config and that the Safe has code.
3. Arm. Off 31337 nothing is broadcast unless `SUBROSA_ARM=<chainId>` is set. On 99901 the chain id is typed again at a
   prompt. A mismatched value stops with nothing sent. The signer is the Foundry keystore account `subrosa-deployer`;
   forge asks for its password at a hidden prompt.
   On testnet 99801 use `SUBROSA_ACCOUNT=subrosa-testnet-deployer` (keystore linked into `~/.foundry/keystores`).
   Before arming, `/bin/bash app/scripts/deploy/doctor.sh` (or `doctor.sh mainnet`) checks the testnet wallets read-only: each keystore and its
   password file exist with mode 600, each opens to the address in the private wallet runbook (or `SUBROSA_WALLETS_ENV`,
   lines `<role>=0x<address>`), and each balance on 99801. It never signs or sends.
4. Deploy. With the arm set, the same command deploys every contract that is not already live and writes
   `app/deployments/<chainId>.json`. Re-running skips a stage only when its recorded address still holds code and its recorded init-code digest equals this build's creation code plus constructor arguments, so a code or config change deploys that stage again. It then
   checks that the registry and router are owned by the Safe, with no pending owner, and that the delay matches the config.
   The deployer key never owns a contract. Afterwards, `/bin/bash app/scripts/deploy/check-deploy.sh <chainId> <rpcUrl>` reads the chain (no
   transaction) and fails on any mismatch in bytecode hashes, owners, delays, links or immutables.
5. Queue listings. `/bin/bash app/scripts/deploy/queue-listings.sh <chainId> <rpcUrl>` reads the chain, leaves out what is
   already listed or pending, and writes a Safe Transaction Builder batch to
   `app/scripts/deploy/out/<chainId>/queue-batch.json` (also `queue-calls.txt`, one call per line). It sends nothing; the
   Safe signers sign and execute the batch. The batch holds only `queueAsset`, `queueAdapter`, `queueVenue` and `openBook`
   calls. A listed asset whose on-chain config differs from the file is
   reported, not re-queued. On 99901 the listings file names both receipt books (`book`, the daily one, and
   `weeklyBook`); their reporters are filled together at launch, and a file with one filled and one empty is refused.
   For launch, `/bin/bash app/scripts/deploy/launch-batch.sh <chainId> <rpcUrl>` runs queue-listings.sh and
   queue-plans.sh (queuePlan for each plan in the config) and joins both into ONE batch,
   `app/scripts/deploy/out/<chainId>/launch-batch.json` (and `launch-calls.txt`), so the Safe signs once.
6. Apply listings and plans. After the delay, `/bin/bash app/scripts/deploy/apply-listings.sh <chainId> <rpcUrl>` applies every queued
   item whose eta has passed (the apply calls are permissionless) and prints the UTC eta of any that must still wait;
   then `/bin/bash app/scripts/timelock/apply.sh <chainId> <rpcUrl> plan <ID>` for each plan.
   They are armed the same way as step 3, and stop before the prompt when nothing is due. An armed deploy.sh re-run
   with nothing left to deploy also asks no chain id and uses no signer (it ends "nothing sent").

Checks that run in the test suite: `app/scripts/deploy/test/` (owners are the Safe, unarmed is a dry run, a re-run skips,
the batch holds only queue calls, apply waits for the eta, the wallet doctor). Local public CI steps: `bash .github/scripts/ci-local.sh`.

## Enclave on Phala Cloud (launch day, after the owner's "go")

`/bin/bash app/scripts/deploy/phala-deploy.sh` puts the enclave (`app/compose.yaml`) on a Phala Cloud TDX CVM for 99901. The
Phala CLI is pinned (`npx -y phala@1.2.7`, published 2026-11-12); tdx.medium costs $0.116 an hour (about $84.68 a month).

Before it, the owner (once, in his own Terminal): signs up at Phala Cloud, tops up the balance, and runs
`/opt/homebrew/bin/npx -y phala@1.2.7 login` (device flow; the CLI keeps the login on this Mac, no token is handled here).

Inputs:
- `app/deployments/99901.json` (the deploy record, step 4) and `app/deployments/99901.books.env` (`book-env.sh 99901 <rpcUrl>`).
- `~/.subrosa/phala/99901.operator.env`, mode 600, one `KEY=value` per line: `ENCLAVE_OPERATOR_TOKEN_SHA256`,
  `ENCLAVE_BOT_TOKEN_SHA256`, `ENCLAVE_EDGE_SECRET_SHA256` (D84, required on mainnet: written by
  `app/hosting/owner/make-edge-secret.sh`, runbook in app/hosting/README.md), the `REGION_*` values, `STATEMENTS_RPC_URL`, `STATEMENTS_DATABASE_URL`,
  `ENCLAVE_MAINNET_PROOFS_JSON` (the agent-cannot-withdraw flags as one line of compact JSON, e.g.
  `{"hl-tradexyz":"VERIFIED","hl-kinetiq":"VERIFIED"}`, sealed with the rest; `ENCLAVE_MAINNET_PROOFS`, a path inside
  the CVM, is the other option, never both), optionally `ENCLAVE_CORS_ORIGINS` and `STATEMENTS_CORS_ORIGINS`
  (both compose defaults are `https://subrosa-agents.com,https://www.subrosa-agents.com`; never `*`). Only keys the compose forwards
  are accepted; `NET`, the chain id and the four book keys (daily and weekly, from `99901.books.env`) are derived.
- `PHALA_IMAGE_REPO`: the registry path of the linux/amd64 image (the digest stays the one in `app/compose.yaml`).

Still open on launch day (the 2026-12-01 dry run found them; nothing here closes them):
- The mainnet proofs: closed 2026-12-01 by `ENCLAVE_MAINNET_PROOFS_JSON` (inline, sealed by the encrypted env; nothing
  can place a file inside the CVM, whose root fs is read-only and whose `/data` is the sealed volume).
- Holder registration: the route exists since 2026-12-01 (`POST /v1/holders`, app/src/statements/register.ts; the web
  Statements page opts in). Reachable since D83: the reporter publishes port 8790 in `app/compose.yaml` (bound to
  0.0.0.0 in its container), the Phala gateway serves it at `https://<app_id>-8790.<gateway>`, and the api host Caddy
  proxies the statements paths there once rendered and installed (launch-day order below).
- The linux/amd64 pin: `app/compose.yaml` still names the digest pinned before 2026-12-01. On this Mac (colima,
  arm64, no amd64 emulation installed) `DOCKER_DEFAULT_PLATFORM=linux/amd64 bash app/scripts/enclave/build.sh --pin`
  stops at the first RUN step (exit 255). Run it on an amd64 docker host, commit `app/compose.yaml` and
  `app/app-compose.json`, then push that image to the registry named by `PHALA_IMAGE_REPO`.
- Compose hash after the 2026-12-01 forwards, the inline proofs key, the D83 reporter port and the D84 forwards
  (`ENCLAVE_EDGE_SECRET_SHA256` to the enclave, `STATEMENTS_CORS_ORIGINS` to the reporter), before that pin:
  `b493bed931be5b1a01b3814f9fcf86dfded4b968749b57948363872d92c3ab0e` (`bash app/scripts/enclave/app-compose.sh --check`;
  was `8a7ffc4d...` before D84, `5626014a...` before D83).
- Pinned 2026-12-07: image `ghcr.io/subrosadeveloper/subrosa-enclave@sha256:a9c4068fd04eaef3fa2828d14771e1ee376d84fcb3925bc5a76e4489c1999fae`,
  built linux/amd64 by `.github/workflows/enclave-image.yml` on the public repo (run 47852689531, public commit 69ef06f,
  the sync of private 0a1ec146; the image holds app/package.json, bun.lock, tsconfig, app/src, sdk/src and
  app/deployments). Compose hash after the pin: `c890f961e86c60c742934975bf042c42d54d6f128be2b54c945e47c66df14bd4`.
  A local amd64 build of the same tree gives a different digest: the pin always comes from this workflow.
  Before: 977b7890 (2026-12-01, public 868ab1c), compose hash a5b2779d.
  `PHALA_IMAGE_REPO=ghcr.io/subrosadeveloper/subrosa-enclave`.

Steps:
1. Dry run (default): `PHALA_IMAGE_REPO=<registry>/subrosa-enclave /bin/bash app/scripts/deploy/phala-deploy.sh`. It checks
   the CLI is logged in (`phala status`, read-only), writes the CVM compose to `app/scripts/deploy/out/99901/phala-compose.yaml`
   (every image `<registry>/subrosa-enclave@sha256:<digest>`), writes the sealed env to `~/.subrosa/phala/99901.sealed.env`
   (mode 600), prints the plan and the hourly cost, and sends nothing. Any missing input is listed by variable name, never
   by value. The compose forwards, each to its own container only: `ENCLAVE_MAINNET_PROOFS_JSON`, `ENCLAVE_MAINNET_PROOFS`,
   `ENCLAVE_CORS_ORIGINS` and `ENCLAVE_EDGE_SECRET_SHA256` to the trading enclave, `STATEMENTS_WEEKLY_BOOK_ID`,
   `STATEMENTS_WEEKLY_BOOK_OPENED` (sealed from `99901.books.env` like the daily pair) and `STATEMENTS_CORS_ORIGINS` to
   the reporter. On mainnet the dry run refuses a missing or malformed `ENCLAVE_EDGE_SECRET_SHA256` (D84). A NET=mainnet enclave still refuses to boot unless exactly one of the inline proofs or the
   proofs path is set and it names every enabled venue VERIFIED, known venue ids only (app/src/enclave/config.ts
   mainnetGuard); the dry run applies the same check to the inline JSON.
2. Apply: the same command with `--apply`. It refuses without the deploy record or a passing dry run of the same inputs,
   and refuses if a CVM of that name exists. It runs `phala deploy` (tdx.medium, 20G, `--no-public-logs`, `--secure-time`,
   `--wait`, no env on that call), then seals the env with `phala envs encrypt` and pushes only the ciphertext
   (`phala envs update --encrypted-env`). From `phala cvms get --json` it reads the compose hash and the gateway URL of
   each published port (D83; the Phala pattern `https://<app_id>-<port>.<gateway>`: the `public_urls` entry for that
   port, else built from `app_id` and `gateway_domain`): 8787 is the enclave api, 8790 the statements service. It
   requires `<enclaveUrl>/v1/health` to report that composeHash and the app version and
   `<statementsUrl>/v1/epochs/latest` to name the sealed daily book, saves `phala cvms attestation` to
   `app/scripts/deploy/out/99901/attestation.json` (must name the compose hash), and writes
   `app/deployments/99901.enclave.json` (`enclaveUrl`, `statementsUrl`, `url` = `enclaveUrl`, composeHash). A missing,
   plain-http or malformed URL, or a health mismatch, writes no record. CLI output goes to `~/.subrosa/phala/logs/`.
2b. Launch split (2026-12-07, used on 99901): the books need the reporter address (`reporter/v1`, derived only inside
   the CVM) and the reporter needs the books, so the CVM goes first. `--stage1` (dry run) and `--stage1-apply` need no
   books env: the reporter is sealed a sentinel book id (`0x0...01`, never a keccak output), logs
   `statements reporter=<address>` (statements/main.ts, before any chain read) and refuses. Apply checks the enclave
   health only, reads that line from `phala cvms logs` (exactly one address), saves the attestation and writes the
   enclave record with `stage: 1`, `reporter` and `composeHash`, then prints the Safe command
   (`docs/launch/owner/04-safe-books.sh <reporter> <composeHash>`: openBook daily and weekly in one Safe transaction).
   After it, `book-env.sh 99901 <rpc>`, then `--books` (dry run) and `--books-apply`: the real books env goes to the
   same CVM (`envs update`, then `cvms restart`; refused if the compose hash moved), the daily and the weekly book ids
   must answer at the statements URL, and the record moves to `stage: 2`. Test: `test/test_phala_deploy_stages.sh`.
3. Teardown: `--teardown` prints `npx -y phala@1.2.7 cvms delete subrosa-enclave` for the owner; it runs nothing. Users'
   exits never depend on the enclave.
4. Upgrade (D86 enclave batches; the release runner runs it, see app/scripts/release/README.md "Enclave batches"):
   `--upgrade` moves the LINKED CVM (the `cvm` named in `99901.enclave.json`; anything else is refused) to the image
   pinned in the compose. It needs the record and a logged-in CLI, never the operator env: it reads the CVM with
   `phala cvms get` (no CVM = refused, it never creates one), then sends `phala deploy --cvm-id <app_id> -c <compose>
   --wait` only: no `-e` (the encrypted env stays as stored), no create-only flag, never `--confirm-data-wipe` (the
   sealed `/data` volume stays), never a delete. phala 1.2.7 marks `cvms upgrade` deprecated in favour of
   `deploy --cvm-id` (read from the 1.2.7 package, 2026-12-01). Checks: the CVM's compose hash changed, `/v1/health`
   reports it and the `app/package.json` version, the statements book is the one served before, the attestation names
   the hash; then the record gets `composeHash`, `previousComposeHash`, `image`, `version`, `upgradedAt` and the last
   line is `UPGRADED composeHash=<hash> digest=sha256:<digest>`. Exit 1: stopped before sending (old CVM untouched).
   Exit 3: sent and a check failed (the runner sends the previous compose back the same way). Log:
   `$SUBROSA_PHALA_DIR/logs/upgrade-*.log`. On the runner box the owner logs the CLI in once as the runner user at
   launch: `sudo -u subrosa-release -H /opt/subrosa/bin/npx -y phala@1.2.7 login` (device flow; the runner never sees
   a token value).

### Launch day in order (D83: statements and the enclave api run in the CVM, the api host reaches them)

0. The edge secret (D84, app/hosting/README.md "Runbook: the edge secret"):
   `SUBROSA_SSH=<the server's root ssh alias> /bin/bash app/hosting/owner/make-edge-secret.sh` (the secret goes into the
   Caddy import file `/etc/caddy/subrosa-edge.caddy`, root:caddy 640, on the box; its sha256 into the operator env;
   neither shown; it reloads nothing).
1. Deploy the CVM: dry run, then `--apply` (above). It writes `app/deployments/99901.enclave.json` with `enclaveUrl`
   and `statementsUrl`; commit it.
2. Render the api host Caddyfile on this Mac: `/bin/bash app/hosting/render-api-caddy.sh` (reads that record, writes
   `app/hosting/out/api.Caddyfile`; never install the template `app/hosting/api.Caddyfile` itself). `/v1/epochs/*`,
   `/v1/weekly/epochs/*` and `/v1/holders` go to the statements gateway URL, `/v1/masters/*` and `/v1/links/*` to the
   enclave gateway URL (https, the gateway host as TLS server name and Host header); `/v1/relay*`, `/v1/health` and
   `/v1/region` stay on the box; anything else is 404. Test: `python3 -I app/hosting/test_render_api_caddy.py`.
3. Install it on the box (lead, root session; the box layout is docs/runbooks/server-isolation.md section 10: the api
   blocks live in `/etc/caddy/conf.d/subrosa.caddy` after the mcp blocks, with the Cloudflare ranges pasted in place of
   `{$CLOUDFLARE_RANGES}`). The box Caddy is shared with Overdrive: reload only, never a restart (a restart drops
   Overdrive's traffic). A reload re-reads the edge secret import file, so step 0 needs nothing more.
   a. Backup: `cp -a /etc/caddy/conf.d/subrosa.caddy /root/subrosa-api-caddy-backup-$(date -u +%Y%m%dT%H%M%SZ)`.
   b. The snippet: step 0 wrote `/etc/caddy/subrosa-edge.caddy`. Check without showing it:
      `stat -c '%U:%G %a' /etc/caddy/subrosa-edge.caddy` prints `root:caddy 640` and
      `sudo -u caddy test -r /etc/caddy/subrosa-edge.caddy && echo readable` prints `readable`.
   c. Swap: copy the rendered file to the box, paste the same Cloudflare ranges the live file holds into its two
      `{$CLOUDFLARE_RANGES}` fields, and replace only the two `api.subrosa-agents.com` blocks (https and
      `http://`) of `conf.d/subrosa.caddy` with it. The mcp blocks stay byte for byte (`diff` the backup: only the api
      upstream lines, the `@enclave` matcher and its proxy, and the two `import /etc/caddy/subrosa-edge.caddy` lines change).
   d. Validate: `caddy validate --config /etc/caddy/Caddyfile`; on a failure restore the backup and stop. Then
      `chown caddy:caddy /var/log/caddy/subrosa-api.log` (validate as root can recreate it root-owned and break the reload).
   e. `systemctl reload caddy`, then `journalctl -u caddy -n 50 --no-pager`: no TLS, upstream or import errors. If the
      reload fails, Caddy keeps the old config: restore the backup, validate and reload again.
4. Check from outside (any network, through Cloudflare): `curl -sS https://api.subrosa-agents.com/v1/epochs/latest`
   names the daily book id (same as `99901.books.env`); `/v1/weekly/epochs/latest` answers 200 or the not-mounted 404
   from the statements service (JSON), never Caddy's empty 404; `curl -sS -X POST https://api.subrosa-agents.com/v1/holders`
   with an empty body answers the statements service's JSON refusal; `/v1/masters/0x0000000000000000000000000000000000000000/status`
   answers the enclave's JSON (an auth refusal is fine); `/v1/health` still answers the relayer's health; `/metrics` and
   `/v1/admin/kill` answer 404. A 502 means the gateway host or SNI is wrong: restore the backup, validate and reload. The Overdrive site on the
   same box answers as before (api.get-overdrive.com/health 200).
5. Then the bot and site env (below).

What the lead does next:
- Commit `app/deployments/99901.enclave.json`.
- Point the services at the enclave: the relayer holds no enclave URL (`app/env/relayer.env.example`); the Telegram bot
  does (`BOT_ENCLAVE_URL` in the bot env, `app/env/bot.env.example`). Set it on the server and restart that one service,
  watching its log for 60 seconds.
- Point the web app at it: `VITE_ENCLAVE_URL` (`web/env.example`) in the Vercel env, redeploy, and check the live page
  calls the same URL as `99901.enclave.json` and that `<url>/v1/health` reports its composeHash. The compose lets
  `https://subrosa-agents.com` and `https://www.subrosa-agents.com` call the API from a browser (`ENCLAVE_CORS_ORIGINS`
  default); another origin goes in the operator env.

Test: `app/scripts/deploy/test/test_phala_deploy.sh` (stub CLI and curl; nothing reaches Phala Cloud), including
`--upgrade`: refusals send nothing, the exact compose-only argv, the record update, and exit 3 on a failed send,
health hash, version, statements book or attestation.
