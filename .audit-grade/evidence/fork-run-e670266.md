# Subrosa fork run, 2026-11-28

**117 of 117 passed.** Started 2026-11-28 01:09 UTC, ended 2026-11-28 01:11 UTC.

- Fork: anvil, Elysium mainnet (99901) state at block 11892562, run as chain id 31337 with --hardfork cancun.
- Deployed with the repo's own scripts/deploy/deploy.sh, queue-listings.sh and apply-listings.sh (config = config/99901.json
  with fresh impersonated Safe/payees; listings = listings/99901.json, USDC only, with verifiedBy "fork-run" and a receipt book).
- Real contracts used: bridged USDC (0xb47c...0B65), the Uniswap v4 PoolManager and v3 SwapRouter02 the adapters are built
  against (deployed, not listed: D45). USDC: bridge-minted by the token's own L2 gateway (impersonated), as a deposit would arrive.
- Senders: fresh impersonated addresses and throwaway keys made for this run. Anvil's default accounts are never used.
- Expected-failure rows are eth_call checks (no transaction): their tx and gas columns are empty.

## Setup

| Step | Tx | Gas | Result |
|---|---|---|---|
| fork up: chain 31337, 99901 state at block 11892562 | - | - | pass USDC (6 decimals), PoolManager, Multicall3 have code; pid 28081, http://127.0.0.1:49710 |
| deploy.sh (repo script, whole contract set) | - | 8278848 | pass 7 contracts deployed; registry + router owned by the Safe, delay 172800 s |
| deploy.sh re-run | - | - | pass every stage skip, 0 transactions |
| queue-listings.sh | - | - | pass summary: 0 skipped, 0 differ, 2 to queue |
| Safe batch: queueAsset USDC 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65 | `664d8a1500…` | 92194 | pass queued |
| Safe batch: openBook subrosa-receipts-v1 | `0c2239d78f…` | 114808 | pass queued |
| apply-listings.sh before eta | - | - | pass done: nothing due (1 waiting) |
| apply-listings.sh after +2 days | - | - | pass done: 1 applied, 0 waiting (log <repo>/scripts/fork/out/deploy-out/logs/apply-31337-20261128T011020Z.log) |
| registry state after apply | - | - | pass USDC listed at a fixed 1 USD; the v4 and v3 adapters are deployed but not listed (D45) |
| receipt book opened by the Safe | - | - | pass reporter set, rotation delay 7 days |

## Funding (real USDC, fresh holders)

| Step | Tx | Gas | Result |
|---|---|---|---|
| the USDC gateway bridge-mints 161,000 USDC to a fresh holder (as a HyperEVM deposit would) | `b9208033a3…` | 63477 | pass gateway 0x5DC84e4Cb0F9082246E92a5585C5395592B1aF1f; symbol "USDC" |
| USDC 100,000 from the holder to owner A | `09151633da…` | 61568 | pass owner A holds 100,000 USDC |
| USDC 1,000 from the holder to owner B | `4755895e28…` | 61556 | pass ok |
| USDC 60,000 from the holder to owner C | `dcbd8911e5…` | 56768 | pass ok |

## Vault create

| Step | Tx | Gas | Result |
|---|---|---|---|
| open (direct, owner pays gas) | `fb4b17ffde…` | 230871 | pass vault 0xdd7763806636Fbd4BFE3F57A7FD32c81cCa40cFe at the predicted address, agent live |
| open same salt again | - | - | pass reverts exists (expected) |
| openBySig (relayer EOA pays gas, chain 31337 domain) | `8c1f717518…` | 263818 | pass vault 0xEAC58F068265206eb199193d24649D6075ACa8Db owned by B; B nonce 1 |
| openBySig replayed | - | - | pass reverts BadSigner (expected) |
| openBySig past deadline | - | - | pass reverts Expired (expected) |
| open with slippage above 20% | - | - | pass reverts BadPolicy (expected) |

## First money

| Step | Tx | Gas | Result |
|---|---|---|---|
| (a) plain transfer of 1 USDC into the EMPTY predicted vault address | `1aa4c9e93b…` | 61556 | pass no code yet, 1 USDC held |
| (a) open on top of the early money | `2ae81b8d66…` | 230883 | pass 1 USDC kept, headroom untouched at 5,000 |
| (a) tiny deposit: 1 unit (0.000001 USDC) | `588bae8237…` | 44432 | pass balance 1.000001 |
| (a) large deposit: 50,000 USDC | `5eb38d05a2…` | 44468 | pass balance 50,001.000001; headroom unchanged |
| (a) owner withdraws everything (max) incl. the pre-open money | `a56afa1336…` | 55643 | pass all 50,001.000001 back, to the unit |
| (b) first deposit only: 1,000 USDC into vault A | `877d52df71…` | 61556 | pass vault A 1,000 USDC |
| deposit 500 USDC into vault B | `2b637501b0…` | 61556 | pass ok |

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
| owner binds a HyperCore account (direct) | `585a7024cc…` | 55905 | pass bound, HyperCoreAccountBound emitted, no funds moved |
| bind with only the account set | - | - | pass reverts BadBinding (expected) |
| bind with only the registrar set | - | - | pass reverts BadBinding (expected) |
| stranger binds | - | - | pass reverts NotOwner (expected) |
| agent binds | - | - | pass reverts NotOwner (expected) |
| bindHyperCoreAccountBySig (relayed, the owner's shared nonce) | `23c41466e2…` | 78392 | pass bound; owner B nonce 1 -> 2 |
| bindHyperCoreAccountBySig replayed | - | - | pass reverts BadSigner (expected) |
| bindHyperCoreAccountBySig signed by another key | - | - | pass reverts BadSigner (expected) |
| bindHyperCoreAccountBySig past deadline | - | - | pass reverts Expired (expected) |
| a withdraw signed after the binding uses the next shared nonce | `75dc2f5915…` | 80641 | pass owner B nonce 3 |

## Withdraw

| Step | Tx | Gas | Result |
|---|---|---|---|
| owner withdraws 100 USDC (direct) | `2b7ce1ca59…` | 58071 | pass ok |
| withdrawBySig 200 USDC (relayed) | `8a63a7f31f…` | 80633 | pass ok |
| stranger withdraws | - | - | pass reverts NotOwner (expected) |
| withdrawBySig signed by another key | - | - | pass reverts BadSigner (expected) |

## Revoke, agent add, close

| Step | Tx | Gas | Result |
|---|---|---|---|
| owner revokes the agent (direct); the HyperCore binding is cleared | `e6d219de02…` | 34969 | pass agent zero, not live; hlAccount and hlRegistrar zero |
| revoked agent tries a swap | - | - | pass reverts NotAgent (expected) |
| revokeBySig (relayed); the HyperCore binding is cleared | `c5a2415b31…` | 56247 | pass agent zero; binding cleared |
| owner adds a new agent, live for 1 hour | `c0b34e5de5…` | 56627 | pass agent 2 live |
| new agent passes the agent check (stops at the unlisted adapter) | - | - | pass reverts NotAdapter (expected) |
| old agent stays out | - | - | pass reverts NotAgent (expected) |
| owner binds again after the revoke | `f5f9b88c66…` | 55905 | pass ok |
| owner clears the binding with (0, 0) | `77fa824289…` | 33525 | pass cleared |
| agent key dead after agentUntil (+1 h) | - | - | pass reverts AgentExpired (expected) |
| close: withdraw all USDC (max) | `efdfe2e32a…` | 55643 | pass 900000000 units back |
| close: revoke | `e3ad4870dc…` | 29226 | pass vault A empty, no agent |
| withdraw on an empty vault (max) is a no-op, not a revert | `d59f2cc3d4…` | 54843 | pass ok |

## App: relayer service (app/src/relayer) on the fork

| Step | Tx | Gas | Result |
|---|---|---|---|
| relayer up (real createRelayer, fresh in-memory hot wallet) | - | - | pass chain 31337, signer mounted |
| first money for the relayed open: 10 USDC into the predicted vault | `6238a626f4…` | 61556 | pass ok |
| relayed open (POST /v1/relay kind open) | `b9354e22cc…` | 263806 | pass relayer mined it; vault 0xaF4121bC55C9E14b64913Be552c9834C92b685F3 |
| relayed withdraw 4 USDC | `9c91bef957…` | 80633 | pass relayer mined it; ok |
| relayed bind (POST /v1/relay kind bind) | `70aaa58e81…` | 78372 | pass relayer mined it; bound by bindHyperCoreAccountBySig |
| relayed revoke | `c37587c6da…` | 56227 | pass relayer mined it; ok |
| relayer: replayed revoke signature | - | - | pass answered without a new send: {"id":"190a356fe18002024cd0acddaf603e03675f1a8a71cf115fca0693ef66c34534","state":"mined" |

## App: exit script (scripts/exit/exit.sh) on the fork

| Step | Tx | Gas | Result |
|---|---|---|---|
| exit vaults for derived masters 0 and 1 funded with real USDC | `1da9bf3a1d…` | 63453 | pass ok |
| exit.sh dry run (master 0) | - | - | pass 9 lines, nothing sent |
| exit.sh --execute --self-submit (master 0) | - | - | pass 30 USDC to the destination, agent revoked |
| exit.sh run again (master 0) | - | - | pass nothing left |
| exit.sh --execute --relayer (master 1, through the fork relayer) | - | - | pass 12 USDC out, agent revoked |

## Receipts

| Step | Tx | Gas | Result |
|---|---|---|---|
| post by a non-reporter | - | - | pass reverts NotReporter (expected) |
| post skipping an epoch | - | - | pass reverts BadEpoch (expected) |
| reporter posts receipt root, epoch 1 (2 leaves) | `35e34f1670…` | 102417 | pass proof for leaf A verifies; a wrong payload does not |
| Safe queues a reporter rotation (7 day notice) | `7537a6b651…` | 96035 | pass queued |
| apply rotation early | - | - | pass reverts TooEarly (expected) |
| stranger queues a rotation | - | - | pass reverts NotAdmin (expected) |
| anyone applies the rotation after 7 days | `75009c220f…` | 41333 | pass new reporter |
| old reporter posts after rotation | - | - | pass reverts NotReporter (expected) |
| new reporter posts epoch 2 | `8b6ab6483d…` | 102417 | pass ok |

## Subscriptions

| Step | Tx | Gas | Result |
|---|---|---|---|
| Safe queues plan 1 (20 USDC / 30 days) | `45039f9e74…` | 72711 | pass queued |
| Safe queues plan 2 (to be cancelled) | `a7cbde2784…` | 72723 | pass queued |
| apply plan before 2 days | - | - | pass reverts TooEarly (expected) |
| Safe cancels queued plan 2 | `9fc0b1f5af…` | 28157 | pass cancelled |
| stranger queues a plan | - | - | pass reverts NotOwner (expected) |
| Safe queues new payees | `74f8f3fea9…` | 116732 | pass queued |
| anyone applies plan 1 after 2 days | `9de01830e4…` | 47087 | pass plan 1 active |
| apply cancelled plan 2 | - | - | pass reverts NotQueued (expected) |
| anyone applies the new payees | `a13affd1eb…` | 44796 | pass ok |
| the router pays in USDC | - | - | pass router.usdc() = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65 |
| subscriber approves the router (USDC) | `d1dd434396…` | 56350 | pass ok |
| subscribe: pay plan 1 x 2 periods (40 USDC) | `fe603d1611…` | 200638 | pass split 32 / 4 / 2 / 2 USDC; paid 60 days |
| pay 13 periods | - | - | pass reverts BadPeriods (expected) |
| Safe deactivates plan 1 (subscription closed for new payments) | `f7230c0a23…` | 35618 | pass ok |
| pay a deactivated plan | - | - | pass reverts BadPlan (expected) |

## Delays (registry timelock)

| Step | Tx | Gas | Result |
|---|---|---|---|
| queueDelay below 1 day | - | - | pass reverts BadDelay (expected) |
| Safe queues registry delay 3 days | `08f33705cb…` | 49852 | pass eta +2 days |
| apply delay early | - | - | pass reverts TooEarly (expected) |
| Safe queues the v4 adapter (removed below) | `55c658e611…` | 49893 | pass queued |
| anyone applies the delay after eta | `8dbecf9975…` | 28059 | pass delay 3 days |
| Safe queues delay 2 days again | `4428919cff…` | 49840 | pass queued |
| Safe cancels the queued delay | `c917a5e0c1…` | 24846 | pass ok |
| apply a cancelled delay | - | - | pass reverts NotQueued (expected) |
| Safe removes the queued v4 adapter (instant) | `2fc27e70c5…` | 27952 | pass removal is instant |
| apply a removed adapter | - | - | pass reverts NotQueued (expected) |
| Safe delists USDC (instant) | `4092645fe9…` | 29960 | pass USDC no longer listed |
| owner withdraws after the delist (exit never gated) | `fd4e25000e…` | 55643 | pass 299999999 units back with USDC delisted |

## Ownership 2-step

| Step | Tx | Gas | Result |
|---|---|---|---|
| Safe starts transfer of AgentRegistry | `0a15341bf1…` | 30659 | pass owner unchanged until accept |
| stranger accepts AgentRegistry | - | - | pass reverts NotPendingOwner (expected) |
| new Safe accepts AgentRegistry | `13f1272c93…` | 33103 | pass ok |
| old Safe is out of AgentRegistry | - | - | pass reverts NotOwner (expected) |
| Safe starts transfer of SubscriptionRouter | `8b66648fe1…` | 47781 | pass owner unchanged until accept |
| stranger accepts SubscriptionRouter | - | - | pass reverts NotPendingOwner (expected) |
| new Safe accepts SubscriptionRouter | `5522d4001b…` | 28302 | pass ok |
| old Safe is out of SubscriptionRouter | - | - | pass reverts NotOwner (expected) |
| new Safe starts a transfer it will cancel | `fd15f6118a…` | 30659 | pass ok |
| new Safe cancels it (transferOwnership(0)) | `d186a22569…` | 30419 | pass pending cleared, owner unchanged |
| cancelled pending owner accepts | - | - | pass reverts NotPendingOwner (expected) |

## Failures

None.

Tx hashes are shortened (without 0x) so the file passes the public guard; full hashes are in scripts/fork/out/rows.tsv.
