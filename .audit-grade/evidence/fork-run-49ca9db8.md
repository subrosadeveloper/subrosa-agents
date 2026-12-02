# Subrosa fork run, 2026-12-02

Commit: private main `49ca9db8` (worktree for the release gate rescore). Paths are shown relative to the worktree.

**121 of 121 passed.** Started 2026-12-02 18:42 UTC, ended 2026-12-02 18:44 UTC.

- Fork: anvil, Elysium mainnet (99901) state at block 15612501, run as chain id 31337 with --hardfork cancun.
- Deployed with the repo's own app/scripts/deploy/deploy.sh, queue-listings.sh and apply-listings.sh (config = config/99901.json
  with fresh impersonated Safe/payees; listings = listings/99901.json, USDC only, with verifiedBy "fork-run" and a receipt book).
- Real contracts used: bridged USDC (0xb47c...0B65), the Uniswap v4 PoolManager and v3 SwapRouter02 the adapters are built
  against (deployed, not listed: D45). USDC: bridge-minted by the token's own L2 gateway (impersonated), as a deposit would arrive.
- Senders: fresh impersonated addresses and throwaway keys made for this run. Anvil's default accounts are never used.
- Expected-failure rows are eth_call checks (no transaction): their tx and gas columns are empty.

## Setup

| Step | Tx | Gas | Result |
|---|---|---|---|
| fork up: chain 31337, 99901 state at block 15612501 | - | - | pass USDC (6 decimals), PoolManager, Multicall3 have code; pid 84972, http://127.0.0.1:49801 |
| deploy.sh (repo script, whole contract set) | - | 9119285 | pass 7 contracts deployed; registry + router owned by the Safe, delay 172800 s |
| deploy.sh re-run | - | - | pass every stage skip, 0 transactions |
| queue-listings.sh | - | - | pass summary: 0 skipped, 0 differ, 2 to queue |
| Safe batch: queueAsset USDC 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65 | `1e544fbc49…` | 92206 | pass queued |
| Safe batch: openBook subrosa-receipts-v1 | `80802ff18c…` | 114808 | pass queued |
| apply-listings.sh before eta | - | - | pass done: nothing due (1 waiting) |
| apply-listings.sh after +2 days | - | - | pass done: 1 applied, 0 waiting (log <worktree>/app/scripts/fork/out/deploy-out/logs/apply-31337-20261202T184319Z.log) |
| registry state after apply | - | - | pass USDC listed at a fixed 1 USD; the v4 and v3 adapters are deployed but not listed (D45) |
| receipt book opened by the Safe | - | - | pass reporter set, rotation delay 7 days |

## Funding (real USDC, fresh holders)

| Step | Tx | Gas | Result |
|---|---|---|---|
| the USDC gateway bridge-mints 161,000 USDC to a fresh holder (as a HyperEVM deposit would) | `ea212151b1…` | 63477 | pass gateway 0x5DC84e4Cb0F9082246E92a5585C5395592B1aF1f; symbol "USDC" |
| USDC 100,000 from the holder to owner A | `c227abe42a…` | 61568 | pass owner A holds 100,000 USDC |
| USDC 1,000 from the holder to owner B | `4d8d9255d5…` | 61556 | pass ok |
| USDC 60,000 from the holder to owner C | `a95f224032…` | 56768 | pass ok |

## Vault create

| Step | Tx | Gas | Result |
|---|---|---|---|
| open (direct, owner pays gas) | `87f4cc05f7…` | 230871 | pass vault 0x7ed4eD351059D46EAC97DBfEedb8DED05C6Bc615 at the predicted address, agent live |
| open same salt again | - | - | pass reverts exists (expected) |
| openBySig (relayer EOA pays gas, chain 31337 domain) | `5ec53d303f…` | 263816 | pass vault 0x50e36ad55700E6bACDF56b3Bac0A3A6e5D246B6E owned by B; B nonce 1 |
| openBySig replayed | - | - | pass reverts BadSigner (expected) |
| openBySig past deadline | - | - | pass reverts Expired (expected) |
| open with slippage above 20% | - | - | pass reverts BadPolicy (expected) |

## First money

| Step | Tx | Gas | Result |
|---|---|---|---|
| (a) plain transfer of 1 USDC into the EMPTY predicted vault address | `126dde2901…` | 61556 | pass no code yet, 1 USDC held |
| (a) open on top of the early money | `b542607b29…` | 230883 | pass 1 USDC kept, headroom untouched at 5,000 |
| (a) tiny deposit: 1 unit (0.000001 USDC) | `3379a4f3a1…` | 44432 | pass balance 1.000001 |
| (a) large deposit: 50,000 USDC | `5193b040ed…` | 44468 | pass balance 50,001.000001; headroom unchanged |
| (a) owner withdraws everything (max) incl. the pre-open money | `6d655f3427…` | 55621 | pass all 50,001.000001 back, to the unit |
| (b) first deposit only: 1,000 USDC into vault A | `9fb60a285d…` | 61556 | pass vault A 1,000 USDC |
| deposit 500 USDC into vault B | `224bc143ab…` | 61544 | pass ok |

## Agent limits (W1: no adapter listed, D45)

| Step | Tx | Gas | Result |
|---|---|---|---|
| stranger calls swap | - | - | pass reverts NotAgent (expected) |
| agent swaps through the deployed, unlisted v4 adapter | - | - | pass reverts NotAdapter (expected) |
| agent swaps through the deployed, unlisted v3 adapter | - | - | pass reverts NotAdapter (expected) |
| agent withdraws | - | - | pass reverts NotOwner (expected) |

## HyperCore binding (store-only, D47)

| Step | Tx | Gas | Result |
|---|---|---|---|
| BIND_TYPEHASH is BindHyperCore(address vault,address hlAccount,address registrar,uint256 nonce,uint256 deadline) | - | - | pass ok |
| owner binds a HyperCore account (direct) | `cb4e9faac5…` | 55905 | pass bound, HyperCoreAccountBound emitted, no funds moved |
| bind with only the account set | - | - | pass reverts BadBinding (expected) |
| bind with only the registrar set | - | - | pass reverts BadBinding (expected) |
| stranger binds | - | - | pass reverts NotOwner (expected) |
| agent binds | - | - | pass reverts NotOwner (expected) |
| bindHyperCoreAccountBySig (relayed, the owner's shared nonce) | `23b6d8983f…` | 78336 | pass bound; owner B nonce 1 -> 2 |
| bindHyperCoreAccountBySig replayed | - | - | pass reverts BadSigner (expected) |
| bindHyperCoreAccountBySig signed by another key | - | - | pass reverts BadSigner (expected) |
| bindHyperCoreAccountBySig past deadline | - | - | pass reverts Expired (expected) |
| a withdraw signed after the binding uses the next shared nonce | `a4f7f40c46…` | 80607 | pass owner B nonce 3 |

## Withdraw

| Step | Tx | Gas | Result |
|---|---|---|---|
| owner withdraws 100 USDC (direct) | `c0b1ed882d…` | 58049 | pass ok |
| withdrawBySig 200 USDC (relayed) | `82d3d5a528…` | 80631 | pass ok |
| stranger withdraws | - | - | pass reverts NotOwner (expected) |
| withdrawBySig signed by another key | - | - | pass reverts BadSigner (expected) |

## Revoke, agent add, close

| Step | Tx | Gas | Result |
|---|---|---|---|
| owner revokes the agent (direct); the HyperCore binding is cleared | `b89f66f49e…` | 34969 | pass agent zero, not live; hlAccount and hlRegistrar zero |
| revoked agent tries a swap | - | - | pass reverts NotAgent (expected) |
| revokeBySig (relayed); the HyperCore binding is cleared | `e1f257cc58…` | 56213 | pass agent zero; binding cleared |
| owner adds a new agent, live for 1 hour | `2044a45860…` | 56627 | pass agent 2 live |
| new agent passes the agent check (stops at the unlisted adapter) | - | - | pass reverts NotAdapter (expected) |
| old agent stays out | - | - | pass reverts NotAgent (expected) |
| owner binds again after the revoke | `8f05e1dbf0…` | 55905 | pass ok |
| owner clears the binding with (0, 0) | `c1f25b50ed…` | 33525 | pass cleared |
| agent key dead after agentUntil (+1 h) | - | - | pass reverts AgentExpired (expected) |
| close: withdraw all USDC (max) | `e6af9b1284…` | 55621 | pass 900000000 units back |
| close: revoke | `f1960be944…` | 29226 | pass vault A empty, no agent |
| withdraw on an empty vault (max) is a no-op, not a revert | `bd8bc2d5f3…` | 54821 | pass ok |

## App: relayer service (app/src/relayer) on the fork

| Step | Tx | Gas | Result |
|---|---|---|---|
| relayer up (real createRelayer, fresh in-memory hot wallet) | - | - | pass chain 31337, signer mounted |
| first money for the relayed open: 10 USDC into the predicted vault | `a00f7f38d8…` | 61556 | pass ok |
| relayed open (POST /v1/relay kind open) | `ee37d1a2ae…` | 263784 | pass relayer mined it; vault 0xEb27D22908DF801B4D26b2c8DAbFE5a3b4b1A3DE |
| relayed withdraw 4 USDC | `9b226e58bb…` | 80631 | pass relayer mined it; ok |
| relayed bind (POST /v1/relay kind bind) | `2918067831…` | 78360 | pass relayer mined it; bound by bindHyperCoreAccountBySig |
| relayed revoke | `f5cc2191d6…` | 56225 | pass relayer mined it; ok |
| relayer: replayed revoke signature | - | - | pass answered without a new send: {"id":"9d1126024b7772434266a7d4626ef1436aca2cf3577148c53b81d425d9545e8f","state":"mined" |

## App: exit script (app/scripts/exit/exit.sh) on the fork

| Step | Tx | Gas | Result |
|---|---|---|---|
| exit vaults for derived masters 0 and 1 funded with real USDC | `73e2072a90…` | 63453 | pass ok |
| exit.sh dry run (master 0) | - | - | pass 9 lines, nothing sent |
| exit.sh --execute --self-submit (master 0) | - | - | pass 30 USDC to the destination, agent revoked |
| exit.sh run again (master 0) | - | - | pass nothing left |
| exit.sh --execute --relayer (master 1, through the fork relayer) | - | - | pass 12 USDC out, agent revoked |

## Receipts

| Step | Tx | Gas | Result |
|---|---|---|---|
| post by a non-reporter | - | - | pass reverts NotReporter (expected) |
| post skipping an epoch | - | - | pass reverts BadEpoch (expected) |
| reporter posts receipt root, epoch 1 (2 leaves) | `4e96adba56…` | 102429 | pass proof for leaf A verifies; a wrong payload does not |
| Safe queues a reporter rotation (7 day notice) | `3e1cc01bd9…` | 96035 | pass queued |
| apply rotation early | - | - | pass reverts TooEarly (expected) |
| stranger queues a rotation | - | - | pass reverts NotAdmin (expected) |
| anyone applies the rotation after 7 days | `ddf6e2ad66…` | 41333 | pass new reporter |
| anyone applies the USDC listing after the delay | `eb8fab1a4f…` | 46742 | pass USDC listed again at a fixed 1 USD |
| old reporter posts after rotation | - | - | pass reverts NotReporter (expected) |
| new reporter posts epoch 2 | `48ba84c48a…` | 102429 | pass ok |

## Subscriptions

| Step | Tx | Gas | Result |
|---|---|---|---|
| Safe queues plan 1 (20 USDC / 30 days) | `acefa8ccfc…` | 72711 | pass queued |
| Safe queues plan 2 (to be cancelled) | `74cb1b287f…` | 72723 | pass queued |
| apply plan before 2 days | - | - | pass reverts TooEarly (expected) |
| Safe cancels queued plan 2 | `4342592f0f…` | 28157 | pass cancelled |
| stranger queues a plan | - | - | pass reverts NotOwner (expected) |
| Safe queues new payees | `92ea333290…` | 116732 | pass queued |
| anyone applies plan 1 after 2 days | `c6328f3acb…` | 47278 | pass plan 1 active |
| apply cancelled plan 2 | - | - | pass reverts NotQueued (expected) |
| anyone applies the new payees | `4f41a8516c…` | 44943 | pass ok |
| the router pays in USDC | - | - | pass router.usdc() = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65 |
| subscriber approves the router (USDC) | `d4c66056be…` | 56350 | pass ok |
| subscribe: pay plan 1 x 2 periods (40 USDC) | `bf24d95da0…` | 200638 | pass split 32 / 4 / 2 / 2 USDC; paid 60 days |
| pay 13 periods | - | - | pass reverts BadPeriods (expected) |
| Safe deactivates plan 1 (subscription closed for new payments) | `a7163e367c…` | 35618 | pass ok |
| pay a deactivated plan | - | - | pass reverts BadPlan (expected) |

## Delays (registry timelock)

| Step | Tx | Gas | Result |
|---|---|---|---|
| queueDelay below 1 day | - | - | pass reverts BadDelay (expected) |
| Safe queues registry delay 3 days | `d29a50b6e4…` | 49886 | pass eta +2 days |
| apply delay early | - | - | pass reverts TooEarly (expected) |
| Safe queues the v4 adapter (removed below) | `ee8e28645a…` | 49972 | pass queued |
| anyone applies the delay after eta | `eddcc5fb6b…` | 28059 | pass delay 3 days |
| Safe queues delay 2 days again | `14f0ffe48c…` | 49874 | pass queued |
| Safe cancels the queued delay | `74bafd17bb…` | 24868 | pass ok |
| apply a cancelled delay | - | - | pass reverts NotQueued (expected) |
| Safe removes the queued v4 adapter (instant) | `d36e104202…` | 27998 | pass removal is instant |
| apply a removed adapter | - | - | pass reverts NotQueued (expected) |
| Safe delists USDC (instant) | `0edc32db83…` | 29994 | pass USDC no longer listed |
| owner withdraws after the delist (exit never gated) | `af89ca4628…` | 55621 | pass 299999999 units back with USDC delisted |
| a delisted asset cannot be listed again instantly | - | - | pass reverts NotQueued (expected) |
| Safe queues USDC again (listing waits the registry delay) | `a7868b3ad3…` | 92206 | pass queued, due in 3 days |
| apply the USDC listing early | - | - | pass reverts TooEarly (expected) |

## Ownership 2-step

| Step | Tx | Gas | Result |
|---|---|---|---|
| Safe starts transfer of AgentRegistry | `074975fa8e…` | 30681 | pass owner unchanged until accept |
| stranger accepts AgentRegistry | - | - | pass reverts NotPendingOwner (expected) |
| new Safe accepts AgentRegistry | `51eea705d8…` | 33103 | pass ok |
| old Safe is out of AgentRegistry | - | - | pass reverts NotOwner (expected) |
| Safe starts transfer of SubscriptionRouter | `7c312e231a…` | 47781 | pass owner unchanged until accept |
| stranger accepts SubscriptionRouter | - | - | pass reverts NotPendingOwner (expected) |
| new Safe accepts SubscriptionRouter | `8112a8d900…` | 28302 | pass ok |
| old Safe is out of SubscriptionRouter | - | - | pass reverts NotOwner (expected) |
| new Safe starts a transfer it will cancel | `19f6b87b0d…` | 30681 | pass ok |
| new Safe cancels it (transferOwnership(0)) | `9d234bf429…` | 30441 | pass pending cleared, owner unchanged |
| cancelled pending owner accepts | - | - | pass reverts NotPendingOwner (expected) |

## Failures

None.

Tx hashes are shortened (without 0x) so the file passes the public guard; full hashes are in app/scripts/fork/out/rows.tsv.
