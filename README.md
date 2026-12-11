# Subrosa Backend

Smart contracts and backend services for Subrosa: private AI agents for Hyperliquid perps and HIP-3 RWA perps, run from
Elysium (Kinetiq's chain on HyperEVM, chain ID `99901`, testnet `99801`). Elysium spot is off at launch: the launch
registry lists USDC only, at a fixed $1, and no swap adapter, so no tokenized stock is listed.

You pick a mandate template (weekend hedge, protect, quiet dip, or on Plus a custom set of them), a strict parser turns
it into rules, and an agent key trades inside those rules from an enclave. The plain-language path (one sentence turned
into a template by a model in the enclave) is built, but no model provider is chosen in this build, so it answers
`llm_provider_unset` and you pick a template. The agent key can never withdraw: only the owner takes funds out, at any time, with one signature and
no pause, registry check or delay of ours. Deployed on Elysium on 2026-12-07 (addresses below, verified on Sourcify);
opens 2026-12-14 19:00 UTC. No external audit has been done.

If Elysium's sequencer will not take your exit transactions, there is a slower route around it through the HyperEVM
delayed inbox (forced inclusion, about 24 hours): see SECURITY.md "If Elysium will not take your transactions", or run
`/bin/bash app/scripts/exit/exit.sh --forced-inclusion` to print it.

## Layout

```
contracts/   Solidity contracts (Foundry): vault, factory, registry, subscription router, receipt board, adapters
app/         Bun services: enclave runner, relayer, statements, Telegram bot, price feed; operator scripts
web/         React + Vite app (phone first)
sdk/         TypeScript package (@subrosa-agents/sdk, not published): derivation, policy, hashing, receipts, venues
site/        Landing site (Next.js static export)
security/    Threat model, incident runbook, invariants, audit scope, pause ledger, review history
.audit-grade/  Audit-grade scoring: the latest report, evidence and proofs of concept
```

Reference documents: [SECURITY.md](SECURITY.md) (keys, roles, accepted risks) and the [security/](security/) folder:
[THREAT-MODEL.md](security/THREAT-MODEL.md) (assets, actors, trust boundaries, each threat and its test),
[INCIDENT-RUNBOOK.md](security/INCIDENT-RUNBOOK.md) (pause, reopen, key rotation, owner exit steps),
[INVARIANTS.md](security/INVARIANTS.md) (each invariant and its test), [AUDIT-SCOPE.md](security/AUDIT-SCOPE.md)
(files for a reviewer), [PAUSE-LEDGER.md](security/PAUSE-LEDGER.md) (append-only pause record; the timelock steps are
linked from SECURITY.md), [THIRD_PARTY.md](security/THIRD_PARTY.md) (provenance of helper code),
[AUDITS.md](security/AUDITS.md) (internal reviews; no external audit yet), [CHANGELOG.md](CHANGELOG.md).

### Contracts (`contracts/src`)

| Contract | What it does |
| --- | --- |
| `AgentVault` | One vault per owner and strategy. The agent key can only swap listed assets within caps and fund the owner's own venue account. The owner withdraws anything at any time |
| `AgentVaultFactory` | Deterministic vaults (EIP-1167 clones of one implementation) and owner-signed actions any relayer can submit |
| `AgentRegistry` | Listed assets, price sources, adapters and venues. Adding waits out a 2-day timelock; removing is instant |
| `SubscriptionRouter` | Flat plans paid in USDC, split 80/10/5/5 in the same call (operations, treasury, holder perks, buy and burn), keyed by an opaque account tag. The 5% burn share is held in the burn escrow Safe `0xd6db303D4EDA9407353306BE58EB31bd16268f6b` (2 of 3, the owner Safe's signers) until the project token and a pool exist, then used to buy and burn (D74) |
| `ReceiptBoard` | One commitment per epoch from the attested reporter key; each holder can check their own statement |
| `PythPriceSource` | Prices a fixed token set from a Pyth contract; no owner, nothing changes after construction |
| `UniswapV3Adapter`, `UniswapV4Adapter`, `ZeroExAdapter`, `LifiAdapter` | Swap adapters the vault calls for listed assets |

No contract is upgradeable: vaults are minimal clones of a fixed implementation, and the registry and router change only
through their timelocked queues, owned by a Safe. There are no external Solidity libraries: the small helpers in
`contracts/src/libraries` and `contracts/src/utils` are part of this repository (see `security/THIRD_PARTY.md`).

### Deployment

<!-- contracts:99901:start -->
| Chain | Contract | Address | Explorer | Sourcify |
|---|---|---|---|---|
| Elysium (99901) | `AgentRegistry` | `0xA8e9B4760239E427DC04EBf8Bd8169c18353A3a0` | [explorer](https://elysium.kinetiq.xyz/explorer/address/0xA8e9B4760239E427DC04EBf8Bd8169c18353A3a0) | [Sourcify](https://repo.sourcify.dev/99901/0xA8e9B4760239E427DC04EBf8Bd8169c18353A3a0) |
| Elysium (99901) | `AgentVaultFactory` | `0x4405a152EA6c833C7Cc3cF04B6F91fb8372a9db1` | [explorer](https://elysium.kinetiq.xyz/explorer/address/0x4405a152EA6c833C7Cc3cF04B6F91fb8372a9db1) | [Sourcify](https://repo.sourcify.dev/99901/0x4405a152EA6c833C7Cc3cF04B6F91fb8372a9db1) |
| Elysium (99901) | `AgentVaultImplementation` | `0xe4EFb5f4e5D03FC7e89f362C0044b4fe77bECF89` | [explorer](https://elysium.kinetiq.xyz/explorer/address/0xe4EFb5f4e5D03FC7e89f362C0044b4fe77bECF89) | [Sourcify](https://repo.sourcify.dev/99901/0xe4EFb5f4e5D03FC7e89f362C0044b4fe77bECF89) |
| Elysium (99901) | `ReceiptBoard` | `0x521b69654607731258FD9e2A90479211bdcb514D` | [explorer](https://elysium.kinetiq.xyz/explorer/address/0x521b69654607731258FD9e2A90479211bdcb514D) | [Sourcify](https://repo.sourcify.dev/99901/0x521b69654607731258FD9e2A90479211bdcb514D) |
| Elysium (99901) | `SubscriptionRouter` | `0xC4d29176A0cB8771b184e0ec95BDbc194Dd0a456` | [explorer](https://elysium.kinetiq.xyz/explorer/address/0xC4d29176A0cB8771b184e0ec95BDbc194Dd0a456) | [Sourcify](https://repo.sourcify.dev/99901/0xC4d29176A0cB8771b184e0ec95BDbc194Dd0a456) |
| Elysium (99901) | `UniswapV4Adapter` | `0xd113A5b537618543118F317067EF15a2f96904F4` | [explorer](https://elysium.kinetiq.xyz/explorer/address/0xd113A5b537618543118F317067EF15a2f96904F4) | [Sourcify](https://repo.sourcify.dev/99901/0xd113A5b537618543118F317067EF15a2f96904F4) |
| Elysium (99901) | `UniswapV3Adapter` | `0x93d6AcF12a5e3416E12697b98c14f4D0317ab4c6` | [explorer](https://elysium.kinetiq.xyz/explorer/address/0x93d6AcF12a5e3416E12697b98c14f4D0317ab4c6) | [Sourcify](https://repo.sourcify.dev/99901/0x93d6AcF12a5e3416E12697b98c14f4D0317ab4c6) |
<!-- contracts:99901:end -->

Generated from `app/deployments/<chainId>.json` by `python3 .github/scripts/readme-deployments.py --write`; CI checks they agree.

### Services (`app/src`)

| Service | Entry | What it does |
| --- | --- | --- |
| Enclave | `bin/enclave.ts` | Runs mandates and holds agent keys in a dstack confidential VM (the image entry point); developed against the dstack simulator |
| Relayer | `bin/relayer.ts` | Submits owner-signed calls so a fresh account needs no gas of its own. Exit calls are never gated |
| Statements | `bin/statements.ts` | Builds the per-epoch statements and posts their commitment to `ReceiptBoard` |
| Bot | `bin/bot.ts` | Telegram: read-only status, statements and expiry pushes; actions are link-only |
| Verify statement | `bin/verify-statement.ts` | Checks a published statement against the chain |
| Usage | `bin/usage.ts` | Read-only usage report for the operator (`app/scripts/usage/`) |
| MCP server | `bin/mcp.ts` | Keyless server for AI agents: chain and vault reads, unsigned owner transactions. Holds no key |

Other folders: `enclave/` (engine, runner, sealers, seats), `mandate/` (template parser and rules), `prices/`
(keyless price feed; new risk fails closed), `venues/` (Hyperliquid), `relayer/`, `statements/`, `bot/`, `usage/`,
`generated/` (contract addresses copied from the deployment record). `app/scripts/` holds the owner and operator
scripts: `deploy/` ([README](app/scripts/deploy/README.md)), `enclave/` ([README](app/scripts/enclave/README.md)),
`exit/` ([README](app/scripts/exit/README.md): take everything out with no website, relayer or enclave running),
`fork/`, `testnet/`, `timelock/`, `monitor/`, `usage/`, `token-ca/`, `videos/`, `wallets/`.

## Requirements

- [Bun](https://bun.sh) 1.4.4 for `app/`, `sdk/` and `web/` (pinned in each `package.json`; installs use `--frozen-lockfile`)
- [Foundry](https://getfoundry.sh) (solc 0.8.28 and evm_version cancun are set in `contracts/foundry.toml`)
- Node 26 for `site/` and the SDK contract compile step
- Postgres 16 for the statements service and the bot store
- Docker with buildx for the enclave image (`app/Dockerfile`)

## Contracts

```sh
cd contracts
forge build
forge test
RHC_RPC_URL=<rpc> forge test --match-test fork   # fork tests; they skip without an RPC URL
```

## Services

```sh
cd sdk && bun install --frozen-lockfile && cd ..   # app imports sdk/src
cd app
bun install --frozen-lockfile
bun run enclave
bun run relayer
bun run statements
bun run bot
MCP_PUBLIC=1 bun run mcp
```

Each service reads an env file; `app/env/*.env.example` lists every key with a safe value
(`bun --env-file=<file> run <service>`). The enclave image is built and pinned by digest with
`bash app/scripts/enclave/build.sh --pin` (see `app/scripts/enclave/README.md`).

### MCP server for AI agents

`app/src/mcp/` (entry `app/src/bin/mcp.ts`) is a JSON-RPC (MCP, streamable HTTP) server for AI agents. It is built for one mode: hosted, public
and keyless (`MCP_PUBLIC=1`). It refuses to start if any key, keystore, password, mnemonic or secret variable is set,
holds no key, signs nothing and sends nothing.

- 11 tools (`sbr_` is short for Subrosa, not a ticker). Five reads: `sbr_version`, `sbr_chain`, `sbr_vault`,
  `sbr_receipts`, `sbr_status`. Six prepare tools that return unsigned transactions, each simulated as its signer
  first. Five are for the vault owner's wallet: `sbr_prepare_open_vault`, `sbr_prepare_set_policy` (binds or replaces
  the agent), `sbr_prepare_revoke_agent`, `sbr_prepare_withdraw` and `sbr_prepare_set_venue_account` (sets the one
  account a listed venue gateway may pay margin into, per venue). One is for the vault's agent key:
  `sbr_prepare_fund_venue` (vault `fundVenue`: margin through a venue gateway listed in the registry, only into the
  account the owner set for that venue, within the policy expiry, counted toward the per-trade and day caps).
- The limit on an agent is the AgentVault policy on chain (day cap, per-trade cap, slippage, `agentUntil`, revoke),
  not this server. The owner's withdraw needs neither the agent nor this server.
- There is no submit tool: the relayer takes owner-signed typed data for four kinds, not signed transactions, so
  the signer the tool names (the owner's wallet, or the agent key for `sbr_prepare_fund_venue`) sends what a prepare
  tool returns.
- Addresses come from the pin in `app/src/mcp/pin.ts`, kept equal to `app/deployments/99901.json` by a test.
  Until that record exists, deployment tools answer `NOT_DEPLOYED`; if the chain disagrees with the pin they answer
  `DEPLOYMENT_MISMATCH`. A revert is reported by the contract's own error name.
- Limits: 60 tool calls a minute per caller (IPv4 address or IPv6 /64, from the proxy header on loopback only),
  240 a minute per IPv6 /48, 32 tool calls in flight (`BUSY` past that), 32 chain reads per tool call (`RPC_BUDGET`),
  up to 5 tokens per `sbr_vault`, 64 KB per request, 20 messages per batch, no sessions, `GET /mcp` for an event
  stream answers 405. The MCP reads the chain through its own `MCP_RPC_URL` (the public RPC by default), never the
  relayer's. Token symbols are untrusted contract text: only a plain ticker of up to 16 characters is shown.
- Run: `cd app && MCP_PUBLIC=1 bun run mcp` (template `app/env/mcp.env.example`); tests `bun test ./test/mcp/`.
  Hosting files: `app/hosting/subrosa-mcp.service` and `app/hosting/mcp.Caddyfile`.

### Configuration

All config comes from environment variables. `app/src/config.ts` is the one place that reads them; each service
validates its slice with zod at startup and refuses to start on a bad value, and logs only `safeConfigSummary()`
(secrets show as `set`).

| Variable | Default | Notes |
| --- | --- | --- |
| `NET` | - | Enclave: `testnet` or `mainnet`. Required |
| `ENCLAVE_PORT` | `8787` | Enclave API port |
| `ENCLAVE_HOST` | `127.0.0.1` | Enclave bind address (`0.0.0.0` in the image) |
| `ENCLAVE_DATA_DIR` | - | Sealed data directory. Required |
| `ENCLAVE_SEALER` | - | `dstack` (the only sealer in the image) or `dev` (tests). Required |
| `ENCLAVE_VENUES` | - | Comma list of venue ids the enclave gives seats for. Required |
| `ENCLAVE_JOBS` | `api,runner` | Which jobs this process runs |
| `ENCLAVE_MAINNET_PROOFS` | - | Proof file a venue needs before it runs on `NET=mainnet` |
| `ENCLAVE_OPERATOR_TOKEN_SHA256` | - | sha256 of the operator token (kill switch) |
| `ENCLAVE_BOT_TOKEN_SHA256` | - | sha256 of the bot's token |
| `ENCLAVE_TICK_MS` | `60000` | Runner tick |
| `ENCLAVE_SEATS_MAX` | `10000` | Seat limit |
| `ENCLAVE_VERSION` | `0.1.0` | Reported by `/v1/health` |
| `ENCLAVE_HL_DEXES` | `core,xyz,mkts` | Hyperliquid dexes the runner reads |
| `ENCLAVE_CORS_ORIGINS` | - | Comma list of allowed browser origins |
| `PRICES_FEED` | - | `live` starts the price feed; anything else leaves it off |
| `PRICES_POLL_MS` | `15000` | Price feed poll interval |
| `LLM_PROPOSER` | `off` | Optional mandate proposer; needs its API key variable and `LLM_SPEND_CAP_USD` (`app/src/mandate/proposer.ts`) |
| `LLM_SPEND_CAP_USD` | - | Spend cap for the optional proposer, above 0 |
| `RELAYER_PORT` | `8788` | Relayer port |
| `RELAYER_HOST` | `127.0.0.1` | Relayer bind address |
| `RELAYER_RPC_URL` | - | Chain RPC. Required |
| `CHAIN_ID` | - | Must equal the RPC's chain id. Required |
| `RELAYER_KEYSTORE`, `RELAYER_PASSWORD_FILE` | - | Foundry keystore and its password file for the hot wallet (paths only, never logged) |
| `MAX_FEE_GWEI` | - | Fee cap per transaction. Required |
| `RELAYER_OPEN_QUEUE_MAX` | `1000` | Queued vault opens |
| `RELAYER_GUIDE_URL` | - | Link shown in relayer errors |
| `RELAYER_CORS_ORIGINS` | - | Comma list of allowed browser origins |
| `OPS_ALERT_URL` | - | Webhook for operator alerts |
| `RELAYER_EXIT_PER_IP_MIN`, `RELAYER_EXIT_PER_VAULT_MIN`, `RELAYER_EXIT_PER_48_MIN`, `RELAYER_EXIT_UNKNOWN_MIN` | `60`, `20`, `240`, `60` | Relayed exits per minute (spam limits on the relayer only; a vault owner can always send the exit directly) |
| `RELAYER_OPEN_PER_IP_MIN`, `RELAYER_OPEN_PER_OWNER_MIN` | `6`, `4` | Relayed opens per minute |
| `RELAYER_EXIT_PENDING_MAX`, `RELAYER_OPEN_PENDING_MAX` | `8`, `3` | Pending relayed calls |
| `RELAYER_BODY_MAX_BYTES` | `8192` | Request body limit |
| `RELAYER_GAS_PER_HOUR_M`, `RELAYER_GAS_PER_DAY_M` | `60`, `600` | Gas budget, millions of gas |
| `RELAYER_ALLOWANCE_GAS_PER_DAY_M`, `RELAYER_ALLOWANCE_MIN_PERMILLE`, `RELAYER_ALLOWANCE_FRESH_PCT` | `300`, `100`, `50` | Gas allowance for fresh accounts |
| `RELAYER_VALUE_TOKENS` | empty | Tokens that count as value for relayed opens; empty means opens are not relayed |
| `STATEMENTS_RPC_URL` | - | Chain RPC. Required |
| `STATEMENTS_CHAIN_ID` | - | Required |
| `STATEMENTS_BOOK_ID` | - | bytes32 book id. Required |
| `STATEMENTS_BOOK_OPENED` | - | UTC day the book opened, `YYYY-MM-DD`. Required |
| `STATEMENTS_DATA_DIR` | - | Sealed data directory. Required |
| `STATEMENTS_SEALER` | - | `dstack` or `dev`. Required |
| `STATEMENTS_DATABASE_URL` | - | `postgres://` URL. Required |
| `STATEMENTS_PORT` | `8790` | Statements API port |
| `STATEMENTS_HOST` | `127.0.0.1` | Bind address |
| `STATEMENTS_NET` | `testnet` | `testnet` or `mainnet` |
| `STATEMENTS_HL_DEX` | `xyz` | Hyperliquid dex read for statements |
| `STATEMENTS_VENUE_READS` | `on` | `off` skips venue reads (tests) |
| `STATEMENTS_DEPLOYMENTS_DIR` | `app/deployments` | Where the deployment record is read |
| `STATEMENTS_API_URL` | - | Public URL printed in statements |
| `STATEMENTS_CORS_ORIGINS` | - | Comma list of allowed browser origins |
| `STATEMENTS_WEEKLY_BOOK_ID` | - | Plus weekly attestation book (bytes32, its own book); unset = weekly off |
| `STATEMENTS_WEEKLY_BOOK_OPENED` | - | UTC day the weekly book opened, YYYY-MM-DD (set with the book id) |
| `BOT_TOKEN` | - | Telegram bot token |
| `BOT_WEB_ORIGIN` | - | https origin of the web app. Required |
| `BOT_GUIDE_URL` | - | https guide link. Required |
| `BOT_ENCLAVE_URL`, `BOT_ENCLAVE_TOKEN` | - | Enclave API and the bot's token |
| `BOT_STATEMENTS_URL` | - | Statements API |
| `BOT_DATABASE_URL` | - | Postgres store; in memory when unset |
| `BOT_POLL_MS` | `2000` | Long-poll interval |
| `BOT_DRY_RUN` | `0` | `1` replays a recorded update file against a stub enclave |
| `USAGE_DATABASE_URL`, `USAGE_RPC_URL` | - | Sources for the usage report (each optional) |
| `USAGE_CHAIN_ID` | `99801` | Chain the usage report reads |
| `USAGE_FACTORY`, `USAGE_ROUTER` | from `app/src/generated/contracts.json` | Contract addresses for the usage report |
| `USAGE_LOG_CHUNK` | `10000` | Blocks per log query |
| `USAGE_OWN_IPS`, `USAGE_TEAM_WALLETS`, `USAGE_TEAM_CHATS` | - | Comma lists left out of the usage counts |
| `DSTACK_SIMULATOR_ENDPOINT` | `/var/run/dstack.sock` | dstack guest agent socket or simulator endpoint |
| `NODE_ENV` | - | `production` makes the dev sealer refuse to start |

Never commit `.env` files or keys; they are ignored by `.gitignore`.

### Deployment file

`app/scripts/deploy/deploy.sh <chainId> <rpcUrl>` writes `app/deployments/<chainId>.json` (`chainId`, `addresses`
by contract name, and the token address once it exists); it is the one committed deployment record.
`app/scripts/deploy/gen-contracts.ts` copies the addresses into `app/src/generated/contracts.json` and
`web/src/generated/contracts.json`; the SDK and the statements service read `app/deployments/` directly
(`STATEMENTS_DEPLOYMENTS_DIR`). Deploy inputs are `contracts/script/config/<chainId>.json` and
`contracts/script/listings/<chainId>.json`. The README Deployment section is generated from the record and CI checks
that they agree.

## API

All routes are versioned under `/v1`.

| Route | |
| --- | --- |
| `GET /v1/health` | Enclave and relayer: service status (the enclave also reports its compose hash) |
| `POST /v1/masters/:master/agents` | Enclave: derive an agent key and answer the approval to sign |
| `POST /v1/masters/:master/agents/active` | Enclave: activate an approved agent (takes a seat) |
| `POST /v1/masters/:master/mandate` | Enclave: set the mandate |
| `POST /v1/masters/:master/reduce-only` | Enclave: the brake (reduce-only) |
| `GET /v1/masters/:master/status` | Enclave: seat and mandate status |
| `POST /v1/masters/:master/tg-link` | Enclave: make a Telegram link code |
| `POST /v1/links/redeem` | Enclave (bot token): redeem a link code |
| `GET /v1/links/:linkId/status` | Enclave (bot token): status for a linked chat |
| `DELETE /v1/links/:linkId` | Enclave (bot token): unlink |
| `POST /v1/admin/kill` | Enclave (operator token): stop the runner |
| `POST /v1/relay` | Relayer: submit an owner-signed call |
| `GET /v1/relay/:id` | Relayer: status of a relayed call |
| `GET /metrics` | Relayer: counters, no user data |
| `GET /v1/epochs/latest` | Statements: the latest epoch |
| `GET /v1/epochs/:epoch/bundle` | Statements: one epoch's statement bundle |
| `GET /v1/weekly/epochs/latest` | Statements: the latest Plus weekly attestation epoch (when the weekly book is set) |
| `GET /v1/weekly/epochs/:epoch/bundle` | Statements: one weekly attestation bundle |

## Checks

```sh
cd app
bun run typecheck
bun test
cd ..
bash .github/scripts/ci-local.sh   # every CI step on this machine: suites, slither, semgrep, gitleaks, hygiene
```

## License

[MIT](LICENSE)
