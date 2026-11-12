# Subrosa

## Contracts

Foundry project in `contracts/` (solc 0.8.28, optimizer 200 runs, evm_version cancun). No dependencies to install:
the test helpers are vendored in `contracts/test/utils/`.

| Command | What it runs |
|---|---|
| `cd contracts && forge test` | unit, fuzz and invariant tests; fork tests skip |
| `RHC_RPC_URL=<rpc> forge test --match-test fork` | fork tests against Robinhood Chain mainnet state (an `anvil --fork-url` or an RPC) |

| Contract | Role |
|---|---|
| `AgentVault` | one vault per owner and strategy; the agent key can only swap listed assets and fund the owner's own venue account; the owner withdraws everything at any time |
| `AgentVaultFactory` | deterministic vaults and owner-signed actions any relayer can submit |
| `AgentRegistry` | listed assets, price feeds, adapters and venues; adding waits out a timelock, removing is instant |
| `SubscriptionRouter` | flat plans paid in USDG (direct or EIP-3009), split 80/10/5/5 to ops, treasury, perks and burn in the same call; keyed by an opaque account tag, no link to vaults |
| `ReceiptBoard` | public, private-by-default statements: one commitment per epoch from the attested reporter key |

Mocks live in `contracts/src/mocks/` and are never deployed by scripts.
