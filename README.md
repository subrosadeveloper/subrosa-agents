# Subrosa

Private AI agents for stock and RWA perps. Built for Elysium (Kinetiq's chain on HyperEVM, chain ID 99901, testnet
99801; gas is HYPE, the vault holds USDC) and Hyperliquid perps and HIP-3 markets. You write a plain-language mandate, a template parser turns it into rules, and an agent
key trades inside those rules. The agent can never withdraw: only the owner can take funds out, at any time.

Status: pre-launch. Not deployed to Elysium (99901) and not audited. Contracts, services and the web app are tested
locally and on forks.

## Layout

```
contracts/   Foundry project: vault, factory, registry, subscription router, receipt board, adapters, gateways
sdk/         TypeScript package (@subrosa-agents/sdk, not published): derivation, policy, hashing, receipts, venues
app/         Bun services: enclave runner, relayer, statements, Telegram bot, region check, price feed
web/         React + Vite app (phone first)
scripts/     deploy/ (owner scripts) and exit/ (take everything out with no website running)
```

## Components

| Component | Path | What it does |
|---|---|---|
| AgentVault | `contracts/src/AgentVault.sol` | One vault per owner and strategy. The agent key can only swap listed assets within caps and fund the owner's own venue account. The owner withdraws anything at any time. |
| AgentVaultFactory | `contracts/src/AgentVaultFactory.sol` | Deterministic vaults and owner-signed actions any relayer can submit. |
| AgentRegistry | `contracts/src/AgentRegistry.sol` | Listed assets, price feeds, adapters and venues. Adding waits out a timelock; removing is instant. |
| SubscriptionRouter | `contracts/src/SubscriptionRouter.sol` | Flat plans paid in USDC, split 80/10/5/5 in the same call. Keyed by an opaque account tag. |
| ReceiptBoard | `contracts/src/ReceiptBoard.sol` | One commitment per epoch from the attested reporter key; each holder can check their own statement. |
| Adapters | `contracts/src/adapters/` | Uniswap v3, Uniswap v4, 0x and LI.FI swap adapters. |
| SDK | `sdk/src/` | Account derivation, policy, receipts, geofence, Hyperliquid helpers. |
| Enclave | `app/src/enclave/` | Runs mandates and holds agent keys; developed against the dstack simulator. |
| Relayer | `app/src/relayer/` | Submits owner-signed calls so a fresh account needs no gas of its own. Exit calls are never gated. |
| Statements | `app/src/statements/` | Builds and verifies the per-epoch statements. |
| Bot | `app/src/bot/` | Telegram: read-only status, statements and expiry pushes; actions are link-only. |
| Region | `app/src/region/` | Region check (unknown is closed). |
| Prices | `app/src/prices/` | Keyless live price feed; new risk fails closed. |
| Web | `web/src/` | Mandate setup, status, statements, exit always visible. |
| Exit scripts | `scripts/exit/` | Derive your accounts and withdraw with no website, relayer or enclave running. |

## Trust model

Layers, strongest first. Each one is useful even if the ones below it fail.

1. Your wallet. It derives the accounts, approves and revokes agents and withdraws. Nothing is gated on anyone else,
   and the exit has no pause, no registry check and no delay of ours. Moving funds from Elysium back to HyperEVM over
   the canonical bridge takes about 24 hours; that is the bridge's challenge period, not a Subrosa step.
2. Hyperliquid's own agent limits. W1 trades Hyperliquid perps and HIP-3 markets with a Hyperliquid agent key. The
   protocol does not let an agent key withdraw or send funds out of your account. It can move funds between your own
   Hyperliquid balances and stake; our signer refuses both. Margin there is funded by you, directly.
3. Your vault on Elysium. It holds USDC within your per-trade and per-day caps. The agent cannot withdraw, pick a
   destination or raise its own limits. Registry additions wait out a timelock; removals are instant. Vault swaps stay
   off until an on-chain price source exists on Elysium.
4. The enclave. It protects the strategy and keys from a remote or dishonest operator. It does not protect against
   someone with physical access to the server, so safety does not rest on it.

If Elysium's sequencer will not take your exit transactions, there is a slower route around it through the HyperEVM
delayed inbox (forced inclusion, about 24 hours): see SECURITY.md "If Elysium will not take your transactions", or run
`/bin/bash scripts/exit/exit.sh --forced-inclusion` to print it.

See SECURITY.md for what each key can and cannot do and for the accepted risks.

## Requirements

- Foundry (solc 0.8.28, evm_version cancun). Test helpers are vendored; nothing to install.
- Bun 1.4.4 for `sdk/`, `app/` and `web/` (pinned in each `package.json`; installs use `--frozen-lockfile`).
- Node for the SDK contract compile step.

## Run each suite

| Suite | Command |
|---|---|
| Contracts (unit, fuzz, invariant; fork tests skip) | `cd contracts && forge test` |
| Contracts, fork tests | `cd contracts && RHC_RPC_URL=<rpc> forge test --match-test fork` |
| SDK | `cd sdk && bun test && bunx tsc --noEmit` |
| Services | `cd app && bun test && bunx tsc --noEmit` |
| Web unit tests | `cd web && bunx vitest run` |
| Web build | `cd web && bun run build` |
| Web phone e2e (390 px) | `cd web && bunx playwright test` |
| Pre-commit guard | `.githooks/public-guard.sh` |
| All CI steps on this machine (suites, slither, semgrep, gitleaks) | `bash scripts/ci-local.sh` |
| Enclave on the dstack simulator (build, attest check, smoke) | see "Run the enclave on the simulator" |
| Every transaction on a local mainnet fork (report + "N of N passed") | `/bin/bash scripts/fork/run.sh [--stop]` |

`scripts/fork/run.sh` starts anvil on a free port from 18545 as a copy of Elysium mainnet (chain id 31337, so nothing
signed there replays on 99901), deploys with `scripts/deploy/*.sh`, then runs every user and admin transaction against
the real bridged USDC, plus the relayer service and `scripts/exit/exit.sh`. Senders are impersonated fresh addresses,
never anvil's default keys. The fork stays up after the run (`--again` re-runs on it from the post-deploy snapshot);
`scripts/fork/down.sh` stops it by its recorded pid. The report is written to `scripts/fork/out/` (or `--report-dir DIR`).

`scripts/testnet/run.sh setup | exercise | report [dir]` does the same on Elysium testnet (99801) with the encrypted
testnet keystores (paths only; it never reads a key or password, checks the chain id before every send and refuses
anything but 99801). Testnet USDC comes from the deployment record (a stand-in on testnet). Every `apply*` step
(1 to 2 day contract minimums) is proven on the fork instead.

## Usage and gas runway (read-only)

Two scripts answer "has anyone used it?" and "how long does the gas last?" from measured numbers only. Neither signs
nor sends; a missing source prints `unknown (why)` instead of a guess.

- Server: `/bin/bash scripts/usage/usage_report.sh --env-file <server env> --since <ISO UTC> --relayer-log <file>
  --access-log <file>` prints the owner's six lines (visitors, users, vaults, agents, trades, relayed txs). It reads
  `bot_links` and `epoch_bundles` in a READ ONLY transaction (`USAGE_DATABASE_URL`), the relayer's JSON log lines
  (save them with `docker logs --timestamps`), API access lines, and vault, agent, swap and subscription events with
  `eth_getLogs` (`USAGE_RPC_URL`, `USAGE_CHAIN_ID`; factory from `app/src/generated/contracts.json`). Our own IPs,
  team wallets and team Telegram chats are left out through `USAGE_OWN_IPS`, `USAGE_TEAM_WALLETS` and
  `USAGE_TEAM_CHATS` in the server's env file. Our services log no IP, so visitors are counted only from a proxy log
  that has one. Venue fills are sealed in statements and are not counted.
- Mac: `/bin/bash scripts/usage/gas_runway.sh [99801|99901] [rpc]` reads each wallet's balance and nonce with
  `~/.foundry/bin/cast` and stores one reading per wallet in `~/.subrosa/usage/gas-readings-<chain>.tsv`. Burn per day
  and days of runway come from the newest stored reading at least an hour old (public RPCs keep no old state), or
  from a planned figure until then. Wallets come from `USAGE_WALLETS_FILE`, `SUBROSA_WALLETS_ENV` or the private
  runbook table, never from this repo.
- Tests (fixtures, no network): `cd app && bun test ./test/usage/report.test.ts` and
  `/bin/bash scripts/usage/test/run.sh`.

## Monitoring watcher (read-only)

`scripts/monitor/watch.ts` follows the deployed contracts of one chain (`contracts/deployments/<chain>.json`, assets
and feeds from `contracts/script/listings/<chain>.json`) and prints one plain line per event: owner changes and
waiting 2-step transfers, every timelock queue, apply and cancel, delists and relists, receipt-board reporter
rotations, large or unusual vault outflows, price feeds stale past the listing's `maxStale`, the relayer's allowance
ceiling and a low or empty relayer HYPE balance (both from its `/metrics`) and a change of the enclave's `/v1/health` digest. It never signs, sends or pauses
anything. What each line means and who acts: [SECURITY.md](SECURITY.md) "Contacts and monitoring".

- Once, from the deploy block: `bun scripts/monitor/watch.ts --chain 99801 --once --from deploy --verbose`
- Continuously: `bun scripts/monitor/watch.ts --chain 99901 --interval 60` (`--rpc` or `MONITOR_RPC_URL` for another
  RPC). The state file (`~/.subrosa/monitor/state-<chain>.json`, or `--state`) keeps the last block and open
  conditions, so a restart does not alert twice.
- Config: copy `scripts/monitor/config.example.json` outside the repo and set `MONITOR_CONFIG` (outflow line in USD,
  burst count and window, security contact, relayer metrics and enclave health URLs; the last three can also come
  from `MONITOR_SECURITY_CONTACT`, `MONITOR_RELAYER_METRICS_URL`, `MONITOR_ENCLAVE_URL`).
- Telegram: set `MONITOR_TELEGRAM_BOT_TOKEN` and `MONITOR_TELEGRAM_CHAT_ID` in the environment only. ACT and NOTE
  lines are sent, INFO lines stay in the log, and a catch-up pass with many lines sends one summary.
- Tests (recorded testnet logs, network off): `cd scripts/monitor && bun test`. The replay fixture is still the earlier
  testnet recording (with its own deployment and listing beside it); after the first Elysium testnet run, record a new
  one with `--chain 99801 --once --from deploy --record scripts/monitor/test/fixtures/testnet-99801.json` (hashes are
  stored without `0x` for the commit guard).

## Run the enclave on the simulator

The enclave service is built to run in a dstack confidential VM. Until a real TDX host is rented it runs on the free
dstack simulator: the official guest-agent simulator, built from the dstack source at one pinned commit. Needs Docker
with buildx (`brew install docker-buildx`) and python3. Everything is local: two containers, one loopback port, test
keys only.

| Step | Command |
|---|---|
| Build the enclave image and prove the build is reproducible | `bash scripts/enclave/build.sh --prove` |
| Check that this tree builds the digest pinned in `app/compose.yaml` | `bash scripts/enclave/build.sh --check` |
| Build the simulator image (first time: 10 to 20 minutes) | `bash scripts/enclave/sim-build.sh` |
| Start the simulator and the enclave | `bash scripts/enclave/sim-up.sh` |
| Compare a fresh quote with the measurement this repo expects | `bash scripts/enclave/attest-check.sh` |
| Smoke test through the running enclave | `bash scripts/enclave/smoke.sh` |
| Stop and remove both containers, the network and the volumes | `bash scripts/enclave/sim-down.sh` |

What runs: containers `subrosa-dstack-sim` (no network, read-only, uid 1000) and `subrosa-enclave-sim` (the image
exactly as `app/compose.yaml` pins it), compose project `subrosa-enclave-sim`, API on `127.0.0.1:48787`
(`SUBROSA_SIM_PORT` changes it). `app/compose.sim.yaml` is a simulator-only overlay: it is not measured and never
deployed.

How the measurement is built, and what `attest-check.sh` recomputes from the repo:

1. Image digest. `app/Dockerfile` pins its base image by digest, installs from the frozen lockfile with no package
   scripts, and is built with a fixed `SOURCE_DATE_EPOCH` and rewritten layer timestamps, so the same sources give the
   same digest (`build.sh --prove` builds twice with no cache and compares).
2. Compose hash. `app/compose.yaml` names that image by digest. `scripts/enclave/app-compose.sh` embeds the compose
   file byte for byte in `app/app-compose.json`; the compose hash is the sha256 of that file. A change to any enclave
   source changes the image digest, so `build.sh --pin` and a commit of both files are part of every enclave release.
3. Quote. dstack puts the compose hash in MRCONFIGID and extends RTMR3 with the events `app-id` and `compose-hash`
   before the app starts. The script asks the guest agent for a quote over fresh report data, replays the event log
   against RTMR0-3, and compares MRCONFIGID, the two events, the agent's `Info` and `/v1/health` with the expected
   values. It also checks that the running container is the pinned digest.

A simulator quote is not a TDX attestation, and the script prints that every time. The simulator replays a recorded
quote: no hardware measures anything, the signature is not valid and is not checked, the firmware and OS measurements
are the recording's, and its keys come from public test keys, so data sealed on the simulator is not confidential.
`sim-up.sh` writes this repo's compose hash and app id into the recording the way a dstack host would at launch (the
stock recording names another app); what the check proves is the chain from sources to image digest to compose hash to
the fields of a quote, and that the script reads a quote correctly.

The smoke test uses a fresh throwaway wallet per run, kept in `~/.subrosa/enclave-test/sim` (mode 600, never printed),
and sends nothing to any chain or venue, so its wallet never gets a seat (a seat needs a venue to accept an agent
approval). It checks what a master with no seat can see: health; a signed `/agents` call that derives an agent key and
answers the approval and a ticket, storing nothing; that a forged ticket and a wrong approval are refused before any
venue call; that the brake, status, mandate and Telegram link routes answer 401 without a seat; and, after a container
restart, that a ticket from before it is still the enclave's own (the root the keys derive from comes from the key
service, not from a file). The enclave serves no statements; those come from the statements service.

The venue the enclave gives a seat for: `hl-tradexyz` (Hyperliquid perps and the trade.xyz HIP-3 dex). The vault's
policy agent on Elysium yields no seat: nothing confirms its approval yet (an on-chain read of the
vault policy is not wired), so its activation is refused and it is left out of `ENCLAVE_VENUES` by default. See
SECURITY.md, accepted risk 11.

Left for a real TDX host (nothing here is a claim about one):

- Build the image for `linux/amd64` on the release machine (a digest is per platform; a build on Apple silicon gives
  the `linux/arm64` one), push it to a registry and name it `<registry>/subrosa-enclave@sha256:...` in
  `app/compose.yaml`. That changes the compose hash. Repeat the two-build proof on a second machine.
- Verify the quote signature and Intel collateral (DCAP), and the TCB status. `attest-check.sh` does not do this.
- Compare MRTD, RTMR0-2 and the `os-image-hash` and `key-provider` events with the published dstack OS image and the
  key service in use.
- The app id on a real deployment may be an app contract address rather than the first 20 bytes of the compose hash;
  the compose hash must then be allow-listed there, and published where users can compare it.
- Serve the quote to users (today the check reads it from inside the container) with report data bound to a value
  the user picks or to the enclave's own public key.

If Docker reports `docker-credential-desktop: executable file not found`, point `DOCKER_CONFIG` at a directory whose
`config.json` has no `credsStore` (every image here is public or local).

## Deploy from a fresh clone

Nothing is deployed to mainnet. These steps are what the owner scripts do; run them first against a local anvil
(chain 31337), where they always broadcast. Requirements: Foundry (`~/.foundry/bin/forge` and `cast`), `jq`, `/bin/bash`.

1. Fill the config. `contracts/script/config/<chainId>.json` needs `safe`, `usdc` and the four `payees` (ops, treasury,
   perks, burn), plus the venue addresses; a missing or zero field stops the script. `registryDelaySecs` is 172800 (2 days).
   On 99901 it also needs `safeThreshold` (2 or more) and `safeOwners` (the Safe's signers); the committed file has
   them, and `safe` stays the zero address until the Safe is created (the file's `_note` says how).
   `contracts/script/listings/<chainId>.json` is the list of assets, adapters and venues to queue.
2. Dry run. `/bin/bash scripts/deploy/deploy.sh <chainId> <rpcUrl>` simulates against the live chain, sends nothing and
   ends with `DRY RUN`. It checks the chain id, the config and that the Safe has code.
3. Arm. Off 31337 nothing is broadcast unless `SUBROSA_ARM=<chainId>` is set. On 99901 the chain id is typed again at a
   prompt. A mismatched value stops with nothing sent. The signer is the Foundry keystore account `subrosa-deployer`;
   forge asks for its password at a hidden prompt.
   On testnet 99801 use `SUBROSA_ACCOUNT=subrosa-testnet-deployer` (keystore linked into `~/.foundry/keystores`).
   Before arming, `/bin/bash scripts/deploy/doctor.sh` (or `doctor.sh mainnet`, see "Mainnet wallet pack") checks the testnet wallets read-only: each keystore and its
   password file exist with mode 600, each opens to the address in the private wallet runbook (or `SUBROSA_WALLETS_ENV`,
   lines `<role>=0x<address>`), and each balance on 99801. It never signs or sends.
4. Deploy. With the arm set, the same command deploys every contract that is not already live and writes
   `contracts/deployments/<chainId>.json`. Re-running skips a stage only when its recorded address still holds code and its recorded init-code digest equals this build's creation code plus constructor arguments, so a code or config change deploys that stage again. It then
   checks that the registry and router are owned by the Safe, with no pending owner, and that the delay matches the config.
   The deployer key never owns a contract. Afterwards, `/bin/bash scripts/deploy/check-deploy.sh <chainId> <rpcUrl>` reads the chain (no
   transaction) and fails on any mismatch in bytecode hashes, owners, delays, links or immutables.
5. Queue listings. `/bin/bash scripts/deploy/queue-listings.sh <chainId> <rpcUrl>` reads the chain, leaves out what is
   already listed or pending, and writes a Safe Transaction Builder batch to
   `scripts/deploy/out/<chainId>/queue-batch.json` (also `queue-calls.txt`, one call per line). It sends nothing; the
   Safe signers sign and execute the batch. The batch holds only `queueAsset`, `queueAdapter`, `queueVenue` and `openBook`
   calls. A listed asset whose on-chain config differs from the file is
   reported, not re-queued.
6. Apply listings. After the delay, `/bin/bash scripts/deploy/apply-listings.sh <chainId> <rpcUrl>` applies every queued
   item whose eta has passed (the apply calls are permissionless) and prints the UTC eta of any that must still wait.
   It is armed the same way as step 3.

Checks that run in the test suite: `scripts/deploy/test/` (owners are the Safe, unarmed is a dry run, a re-run skips,
the batch holds only queue calls, apply waits for the eta, the wallet doctor). Local public CI steps: `bash scripts/ci-local.sh`.

## Mainnet wallet pack

The owner makes the mainnet wallets once, on his own machine. Nothing here signs, sends or reads a chain.

```bash
~/.foundry/bin/cast gas-price --rpc-url https://rpc.elysium.kinetiq.xyz   # wei; divide by 1e9 for gwei
/bin/bash scripts/wallets/make-pack.sh --gas-gwei 0.02 --save-password relayer
```

- One encrypted Foundry keystore per role in `~/.subrosa/mainnet-keystores/` (dir 700, files 600): deployer,
  safe-signer-1/2/3, relayer, ops, treasury, perks. Each password is typed twice at a hidden prompt and reaches `cast`
  only through `CAST_PASSWORD` for that call. It is written to disk only for the roles named in `--save-password`
  (`subrosa-mainnet-<role>.password`, mode 600; the relayer service reads it as `RELAYER_PASSWORD_FILE`). Safe signers
  cannot be saved that way. An existing keystore is never touched; a re-run makes only the missing ones.
- The screen shows role and address only. `~/Subrosa-Wallet-Pack-<date>/` gets `wallets.md` (role, address, what it pays
  for, HYPE to fund), `wallets.pdf` when Chrome or `cupsfilter` is present, `safe-owners.txt` (the three signers of the
  2-of-3 Safe) and `addresses.env`. None of them holds a key or password.
- Funding: `scripts/wallets/gas-plan.txt` lists each cost as a count times a step's gas in the fork run report. HYPE is
  gas x `--gas-gwei` x `--margin` (default 3, for a data fee a fork does not charge), rounded up, at least `--floor`
  (default 0.002) for any wallet that sends.
- The statement reporter key is made inside the enclave (`reporter/v1`); the pack lists its funding line only.
- Check it: `/bin/bash scripts/deploy/doctor.sh mainnet` (modes, the saved-password roles open to their address,
  balances on 99901; a missing safe-signer-2/3 keystore is a warning once it has moved to its holder).
- Test: `/bin/bash scripts/wallets/test/test_make_pack.sh` runs it in a throwaway HOME with piped test passwords and
  checks that no password or 32-byte hex value reaches stdout, stderr, the pack files or the PDF text.

## Publishing the public copy

The public repository receives copies only. `python3 scripts/sync/sync-public.py` turns each new commit on the private
`main` (first-parent) into one commit in a local bare mirror: same tree minus the private paths in
`scripts/sync/public-manifest.json`, same message and date, author and committer set to the project identity, signed with
the project's SSH key. Every message, path and file of every copied tree is checked for AI tool names, the words in the
owner's forbidden-words file, the private repo's own identities and URL, home paths and the public-guard denylist. Any hit
that the owner's scrub rules do not remove stops the run before anything is written. A state file records the last synced
pair, so a re-run copies only new commits. `--dry-run` prints the plan and writes nothing.

The script never pushes and never adds a remote. It ends by printing the push command, which the owner runs:

```
SYNC_PUBLIC_NAME=<name> SYNC_PUBLIC_EMAIL=<email> SYNC_SIGNING_KEY=<key.pub path> SYNC_MIRROR=<mirror path> \
SYNC_PUBLIC_URL=<public ssh url> python3 scripts/sync/sync-public.py --dry-run   # then again without --dry-run
git -C <mirror path> push <public ssh url> main:main
```

The forbidden-words file, scrub rules and state live outside this repository (default `../docs/sync/`). Tests:
`python3 scripts/sync/test_sync_public.py`.

## Networks

| Network | Chain ID | Status |
|---|---|---|
| Elysium | 99901 | Not deployed |
| Elysium testnet | 99801 | Not deployed yet; stand-in USDC and test wallets only once it is |
| Local (anvil) | 31337 | Full deploy and test target |

Hyperliquid is reached through its own API. Hyperliquid testnet `xyz` stands in for the mainnet deployer in tests
only. The earlier Robinhood Chain records are archived outside this repository.

## Limits

- Launch caps: 2,500 USDC per order and 25,000 gross per user.
- Exit time: vault and Hyperliquid withdrawals take one signature; Elysium to HyperEVM over the canonical bridge then
  takes about 24 hours.
- Region: closed unless the region is on the allowed list; unknown is closed.
- Hyperliquid withdrawals follow Hyperliquid's own rules.
- Not audited. An external audit of the vault and registry has not been done.

## Demo videos

`/bin/bash scripts/videos/record.sh` records the main flows of the real web app (production build) against a local fork
of Elysium: connect and sign, open a vault and deposit, approve an agent key and pick a mandate, read a
statement, brake and exit. Desktop (1920x1080) and phone (390 CSS px at 3x, touch) clips with captions and a stand-in
wallet confirm sheet. It copies mainnet with `scripts/fork/run.sh` (chain id 31337, every contract deployed), runs the real
relayer, region service and enclave API (behind a network fence: no venue receives an approval), then Playwright
(`web/videos/`). Test keys are made in memory for the run; no real funds; nothing is sent to a real network. Clips and a
clip list go to `docs/videos/` beside this repo (not committed). `--only REGEX` re-records some clips. The fork run's
deployment is saved once and loaded onto a fresh fork of the latest block for every recording; `--fresh-fork` redoes
the fork run first.

## More documents

`SECURITY.md` (keys, accepted risks), `INVARIANTS.md` (each invariant and its test), `AUDIT-SCOPE.md` (files for a reviewer),
`THIRD_PARTY.md` (provenance of helper code), `CHANGELOG.md`.

## License

MIT. See `LICENSE`.
