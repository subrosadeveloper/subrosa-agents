# Subrosa

Private AI agents for tokenized stocks and RWA perps. Built for Robinhood Chain (chain ID 4663, testnet 46630) and
Hyperliquid HIP-3 markets. You write a plain-language mandate, a template parser turns it into rules, and an agent
key trades inside those rules. The agent can never withdraw: only the owner can take funds out, at any time.

Status: pre-launch. Nothing is deployed to Robinhood Chain mainnet (4663) yet. Contracts, services and the web app are
tested locally and on forks.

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
| SubscriptionRouter | `contracts/src/SubscriptionRouter.sol` | Flat plans paid in USDG, split 80/10/5/5 in the same call. Keyed by an opaque account tag. |
| ReceiptBoard | `contracts/src/ReceiptBoard.sol` | One commitment per epoch from the attested reporter key; each holder can check their own statement. |
| Adapters | `contracts/src/adapters/` | Uniswap v3, Uniswap v4, 0x and LI.FI swap adapters. |
| Gateways | `contracts/src/gateways/` | Arcus and Lighter venue gateways (see SECURITY.md before listing either). |
| SDK | `sdk/src/` | Account derivation, policy, receipts, geofence, Hyperliquid and Arcus helpers. |
| Enclave | `app/src/enclave/` | Runs mandates and holds agent keys; developed against the dstack simulator. |
| Relayer | `app/src/relayer/` | Submits owner-signed calls so a fresh account needs no gas of its own. Exit calls are never gated. |
| Statements | `app/src/statements/` | Builds and verifies the per-epoch statements. |
| Bot | `app/src/bot/` | Telegram: read-only status, statements and expiry pushes; actions are link-only. |
| Region | `app/src/region/` | Region check (unknown is closed). |
| Prices | `app/src/prices/` | Keyless live price feed; new risk fails closed. |
| Web | `web/src/` | Mandate setup, status, statements, exit always visible. |
| Exit scripts | `scripts/exit/` | Derive your accounts and withdraw with no website, relayer or enclave running. |

## Trust model

Four layers, strongest first. Each one is useful even if the ones below it fail.

1. Your wallet. It derives the accounts, approves and revokes agents and withdraws. Nothing is gated on anyone else,
   and the exit has no pause, no registry check and no delay.
2. Your vault on Robinhood Chain. The agent can swap only assets and routers on the registry list, within your
   per-trade and per-day caps, at no worse than the oracle price minus your slippage bound. It cannot withdraw, pick a
   destination or raise its own limits. Registry additions wait out a timelock; removals are instant.
3. Venue rules. Agent keys on the venues are meant to be trade-only. Not every venue rule is proven yet; the open items
   are listed in SECURITY.md.
4. The enclave. It protects the strategy and keys from a remote or dishonest operator. It does not protect against
   someone with physical access to the server, so safety does not rest on it.

See SECURITY.md for what each key can and cannot do and for the accepted risks.

## Requirements

- Foundry (solc 0.8.28, evm_version cancun). Test helpers are vendored; nothing to install.
- Bun for `sdk/`, `app/` and `web/`.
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

Each service reads its own env file; copy the matching example from `app/env/` and `web/env.example`. Nothing secret is
committed.

## Networks

| Network | Chain ID | Status |
|---|---|---|
| Robinhood Chain mainnet | 4663 | Not deployed |
| Robinhood Chain testnet | 46630 | Used for read-only checks; no Subrosa contracts committed |
| Local (anvil) | 31337 | Full deploy and test target |

Hyperliquid and Arcus are reached through their own APIs. Hyperliquid testnet `xyz` stands in for the mainnet deployer in
tests only.

## Limits

- Launch caps: 2,500 USDG per order and 25,000 gross per user.
- Weekend: the 24/5 equity feeds go stale over the weekend, so spot swaps pause then. Exits are unaffected.
- Region: closed unless the region is on the allowed list; unknown is closed.
- Arcus margin and Lighter withdrawals follow those venues' own rules.
- Not audited. An external audit of the vault and registry has not been done.

## License

MIT. See `LICENSE`.
