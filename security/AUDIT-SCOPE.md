# Audit scope

Facts only: nothing here is deployed. This file lists what an external review should cover. The commit to audit is
named when the review is booked, and a signed tag will mark it. Paths are relative to the repository root.

## Tier 1: on-chain code (funds and authority)

Solidity 0.8.28, evm_version cancun, no upgradeability. Third-party and in-house helper provenance is in
`THIRD_PARTY.md`.

### contracts/src (excluding mocks)

- `contracts/src/AgentRegistry.sol`
- `contracts/src/AgentVault.sol`
- `contracts/src/AgentVaultFactory.sol`
- `contracts/src/ReceiptBoard.sol`
- `contracts/src/SubscriptionRouter.sol`
- `contracts/src/adapters/AdapterLib.sol`
- `contracts/src/adapters/LifiAdapter.sol`
- `contracts/src/adapters/UniswapV3Adapter.sol`
- `contracts/src/adapters/UniswapV4Adapter.sol`
- `contracts/src/adapters/ZeroExAdapter.sol`
- `contracts/src/adapters/interfaces/ISwapRouter02.sol`
- `contracts/src/adapters/interfaces/IUniswapV4.sol`
- `contracts/src/interfaces/IERC20.sol`
- `contracts/src/interfaces/IPriceSource.sol`
- `contracts/src/interfaces/IPyth.sol`
- `contracts/src/libraries/AgentTypes.sol`
- `contracts/src/libraries/ECDSA.sol`
- `contracts/src/libraries/SafeTransferLib.sol`
- `contracts/src/prices/PythPriceSource.sol`
- `contracts/src/utils/EIP712.sol`
- `contracts/src/utils/Owned2Step.sol`

## Tier 2: deploy and exit tooling (owner-run, bash 3.2)

### Deploy script (Solidity)

- `contracts/script/Apply.s.sol`
- `contracts/script/Deploy.s.sol`

### Shell and TypeScript tooling

- `.github/scripts/check-invariants-rows.sh`
- `.github/scripts/ci-local.sh`
- `app/scripts/deploy/apply-listings.sh`
- `app/scripts/deploy/check-deploy.sh`
- `app/scripts/deploy/deploy.sh`
- `app/scripts/deploy/doctor.sh`
- `app/scripts/deploy/gen-contracts.ts`
- `app/scripts/deploy/lib.sh`
- `app/scripts/deploy/queue-listings.sh`
- `app/scripts/exit/derive.sh`
- `app/scripts/exit/exit.sh`
- `app/scripts/exit/lib.sh`
- `app/scripts/exit/signer.ts`
- `app/scripts/monitor/events.ts`
- `app/scripts/monitor/watch.ts`
- `app/scripts/timelock/apply.sh`
- `app/scripts/timelock/ledger.sh`
- `app/scripts/timelock/lib.sh`
- `app/scripts/timelock/rehearse.sh`
- `app/scripts/timelock/safe-batch.sh`
- `app/scripts/timelock/status.sh`
- `app/scripts/wallets/make-pack.sh`

## Tier 3: off-chain services and clients

Keys held by the enclave are trade-only on every venue. The relayer pays gas for exits and never gates them. The
public MCP server (`app/src/mcp/`, hosting files `app/hosting/subrosa-mcp.service` and `app/hosting/mcp.Caddyfile`) is
keyless, unauthenticated and open to any origin; it reads the chain and prepares unsigned transactions for the owner's
wallet, and is not on the exit path. Review its limits (DR2-L1) and the untrusted text it returns (DR2-L2).

### app/src

- `app/src/bot/config.ts`
- `app/src/bot/copy.ts`
- `app/src/bot/core.ts`
- `app/src/bot/enclaveClient.ts`
- `app/src/bin/` (one entry per process: bot, enclave, mcp, region, relayer, statements, usage, verify-statement)
- `app/src/config.ts` (the one place env vars are read)
- `app/src/bot/push.ts`
- `app/src/bot/store.ts`
- `app/src/bot/tg.ts`
- `app/src/bot/types.ts`
- `app/src/cors.ts`
- `app/src/enclave/api.ts`
- `app/src/enclave/canon.ts`
- `app/src/enclave/config.ts`
- `app/src/enclave/engine.ts`
- `app/src/enclave/limits.ts`
- `app/src/enclave/main.ts`
- `app/src/enclave/records.ts`
- `app/src/enclave/replay.ts`
- `app/src/enclave/runner.ts`
- `app/src/enclave/schema.ts`
- `app/src/enclave/sealer-dev.ts`
- `app/src/enclave/sealer.ts`
- `app/src/enclave/seats.ts`
- `app/src/enclave/vault.ts`
- `app/src/mandate/index.ts`
- `app/src/mandate/keccak.ts`
- `app/src/mandate/markets.ts`
- `app/src/mandate/parse.ts`
- `app/src/mandate/proposer.ts`
- `app/src/mandate/rules.ts`
- `app/src/mandate/time.ts`
- `app/src/mcp/abi.ts`
- `app/src/mcp/config.ts` (keyless refusal, limits, its own `MCP_RPC_URL`)
- `app/src/mcp/http.ts` (JSON-RPC over HTTP: body, batch, per-/64 and per-/48 limits, in-flight cap)
- `app/src/mcp/landing.ts`
- `app/src/mcp/limits.ts`
- `app/src/mcp/pin.ts`
- `app/src/mcp/tools.ts` (read and prepare tools, per-call RPC ceiling, untrusted token text)
- `app/src/prices/book.ts`
- `app/src/prices/feed.ts`
- `app/src/prices/http.ts`
- `app/src/prices/index.ts`
- `app/src/prices/market.ts`
- `app/src/prices/sources.ts`
- `app/src/prices/types.ts`
- `app/src/relayer/calls.ts`
- `app/src/relayer/env.ts`
- `app/src/relayer/keystore.ts`
- `app/src/relayer/log.ts`
- `app/src/relayer/nonce.ts`
- `app/src/relayer/ratelimit.ts`
- `app/src/relayer/runway.ts`
- `app/src/relayer/service.ts`
- `app/src/statements/build.ts`
- `app/src/statements/chain.ts`
- `app/src/statements/config.ts`
- `app/src/statements/content.ts`
- `app/src/statements/holders.ts`
- `app/src/statements/http.ts`
- `app/src/statements/job.ts`
- `app/src/statements/main.ts`
- `app/src/statements/store.ts`
- `app/src/statements/types.ts`
- `app/src/statements/verify.ts`
- `app/src/usage/main.ts`
- `app/src/usage/report.ts`
- `app/src/venues/hyperliquid/adapter.ts`
- `app/src/venues/hyperliquid/approval.ts`
- `app/src/venues/hyperliquid/budget.ts`
- `app/src/venues/hyperliquid/config.ts`
- `app/src/venues/hyperliquid/http.ts`
- `app/src/venues/hyperliquid/index.ts`
- `app/src/venues/hyperliquid/nonce.ts`
- `app/src/venues/hyperliquid/signing.ts`
- `app/src/venues/hyperliquid/sizing.ts`
- `app/src/venues/types.ts`

### sdk/src

- `sdk/src/brand.ts`
- `sdk/src/brands/active.ts`
- `sdk/src/brands/subrosa.config.ts`
- `sdk/src/calendar.ts`
- `sdk/src/deployments.ts`
- `sdk/src/derive.ts`
- `sdk/src/exec.ts`
- `sdk/src/hash.ts`
- `sdk/src/index.ts`
- `sdk/src/policy.ts`
- `sdk/src/receipts.ts`
- `sdk/src/rng.ts`
- `sdk/src/sig.ts`
- `sdk/src/statementkey.ts`
- `sdk/src/vault.ts`
- `sdk/src/venues/hyperliquid.ts`

### web/src

- `web/src/App.tsx`
- `web/src/components/Layout.tsx`
- `web/src/components/LinkTelegram.tsx`
- `web/src/copy.ts`
- `web/src/format.ts`
- `web/src/funding.ts`
- `web/src/limits.ts`
- `web/src/linkTelegram.ts`
- `web/src/main.tsx`
- `web/src/markets.ts`
- `web/src/mocks/index.ts`
- `web/src/pages/Accounts.tsx`
- `web/src/pages/Agents.tsx`
- `web/src/pages/Connect.tsx`
- `web/src/pages/Exit.tsx`
- `web/src/pages/Fund.tsx`
- `web/src/pages/Home.tsx`
- `web/src/pages/Mandate.tsx`
- `web/src/pages/Statements.tsx`
- `web/src/pages/Status.tsx`
- `web/src/sdk.ts`
- `web/src/setup.ts`
- `web/src/types.ts`
- `web/src/wiring/actions.tsx`
- `web/src/wiring/approvals.ts`
- `web/src/wiring/auth.ts`
- `web/src/wiring/chains.ts`
- `web/src/wiring/contracts.ts`
- `web/src/wiring/env.ts`
- `web/src/wiring/exit.ts`
- `web/src/wiring/factory.ts`
- `web/src/wiring/hooks.ts`
- `web/src/wiring/index.ts`
- `web/src/wiring/live.tsx`
- `web/src/wiring/relayer.ts`
- `web/src/wiring/session.ts`
- `web/src/wiring/statements.ts`
- `web/src/wiring/typed.ts`
- `web/src/wiring/vault.ts`
- `web/src/wiring/wallet.ts`

## Out of scope

- `contracts/src/mocks/` (test doubles, never deployed):
  - `contracts/src/mocks/MockERC20.sol`
  - `contracts/src/mocks/MockPriceSource.sol`
  - `contracts/src/mocks/MockSwapAdapter.sol`
  - `contracts/src/mocks/MockUSDC.sol`
- All tests, fixtures and recorded quotes (`contracts/test/`, `*/test/`, `web/tests/`, `web/e2e/`, `app/test/support/`).
- Third-party services: Hyperliquid, Uniswap, 0x, LI.FI, Pyth, Elysium itself and its canonical bridge (and the bridged
  USDC token).
- The dstack runtime and the hardware attestation behind the enclave (the enclave protects the strategy and keys from a
  remote or dishonest operator; safety does not rest on it, see `SECURITY.md`).

## Known gaps to read first

See `SECURITY.md` (trust assumptions, accepted risks and the venue rules not yet proven) and `INVARIANTS.md` (what is tested and how).
