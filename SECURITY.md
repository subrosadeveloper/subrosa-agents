# Security

Subrosa is pre-launch and unaudited. Nothing is deployed to Robinhood Chain mainnet (4663) yet.

## Report a vulnerability

Report privately. Use GitHub's "Report a vulnerability" button on the Security tab of this repository (private
vulnerability reporting). Do not open a public issue or pull request for a security bug. Include the affected file or
contract, the steps to reproduce and the impact. We will acknowledge the report and agree a disclosure date with you.

## Trust assumptions

- The owner's wallet is the root of trust. It derives the accounts and can approve, revoke and withdraw.
- Agent keys are trade-only on every venue. Any change that could gate or delay the owner's exit is treated as a bug.
- Contracts are not upgradeable. Registry additions (assets, adapters, venues) wait out a timelock; removals are instant.
- Price checks use on-chain oracle feeds. Stale or missing prices stop new risk; they never stop an exit.
- The enclave protects the strategy and keys from a remote or dishonest operator. It does not protect against someone
  with physical access to the server (published attacks on trusted execution hardware exist). Safety therefore rests on
  the vault and venue rules, and enclave guarantees come second.
- The enclave's brake (reduce-only) is a convenience. The owner can always revoke the agent at the venue or on chain
  from their own wallet; that path never passes through the enclave and nothing in it can gate or delay it.

## What each key can and cannot do

| Key | Can | Cannot |
|---|---|---|
| Owner wallet | Derive accounts, set the policy, revoke the agent, withdraw any token to any address, at any time | Nothing is gated on another party |
| Agent key on the vault | Swap listed assets through listed adapters within per-trade and per-day caps and the oracle slippage bound; fund the owner's own venue account | Withdraw, choose a destination, raise its own limits, add assets or adapters |
| Agent key on Hyperliquid | Place, cancel and modify orders; set leverage; expires | Withdraw. Sending to a foreign address is not yet proven refused by the venue (see below) |
| Agent key on Arcus | Trade one sub-account | Touch another sub-account |
| Registry admin (a Safe) | Queue additions (public delay); remove assets, adapters and venues instantly | Add anything without the delay; touch vault funds or the exit |
| Relayer | Submit owner-signed calls and pay gas | Change a signed call (any change fails the signature check); gate an exit |
| Reporter key (enclave) | Post one commitment per epoch to the receipt board | Move funds; read other holders' statements |
| Subscription router owner (the Safe, set in the constructor) | Queue a new or changed plan and new payees (each applies only after the 2-day `DELAY`, by anyone); cancel a queued change; deactivate a plan at once; hand ownership to a new owner in two steps | Move a payer's funds; change a past payment or time already paid for; skip the 2-day delay; touch any vault, agent or venue |
| Receipt board book admin (the Safe opens the book) | Queue a new reporter key and attestation for its own book, which takes effect only after the book's public `rotationDelay` | Post or rewrite a statement root (only the reporter posts, epochs are strictly sequential with no rewrites); open or change another book; move funds |

## Accepted risks

1. Arcus gateway is unlisted. `ArcusGateway` calls an Arcus entry point that is not in Arcus's public documentation,
   because the documented deposit only accepts the owner. Refunds provably go only to the owner, but crediting is not
   proven. Reason: it stays out of the registry until one small owner deposit through it is seen credited. First-wave
   Arcus margin goes direct from the owner's account instead.
2. Hyperliquid `agentSendAsset` is unproven at the venue. Venue documentation suggests an agent key may be allowed to
   send an asset to a named destination. Our signer refuses it by allow-list. If the venue accepts it from an agent key,
   a leaked agent key could move Hyperliquid balances to another address. Reason: this is open until a testnet proof
   shows the venue rejects it. Until then, do not rely on "agent keys cannot send" on Hyperliquid, and keep Hyperliquid
   margin small.
3. Arcus API exit rules. Arcus's API is allow-listed and may refuse some countries, so a user who moves could be unable
   to withdraw from Arcus through its API. Arcus has an on-chain emergency settlement, but only after its inbox has been
   stale for 14 days (admin-changeable). It freezes all of Arcus, takes a haircut on margin and is blocked while
   withdrawals are paused. It does not help a user the API refuses while Arcus is running. Mitigations: a per-user cap on
   Arcus margin and idle margin swept back to the owner's account. Exits from the vault and Hyperliquid do not depend on
   Arcus.
4. Lighter withdrawals. The payout and amount unit of Lighter's withdrawal are not yet proven with a real account.
5. Enclave physical access. Someone with physical access to the enclave host can defeat the hardware guarantees. This is
   why the vault and venue rules, not the enclave, carry the safety claim.
6. Weekend prices. The 24/5 equity feeds go stale at weekends. Spot swaps stop; exits are unaffected.
7. No external audit yet.
8. Relayer allowance ceiling (pre-funded vaults). All relayer-paid exits share one daily gas ceiling. Vaults that held a
   listed token before 00:00 UTC count as established, so an attacker who parks real tokens in many vaults can use up
   the ceiling for a day. Cost to the attacker: the parked capital; the ceiling and an alert bound it. When it is used up,
   honest users get "send this signature yourself" (the same signature works from their own wallet) and a revoke of a
   live agent is still always relayed. No funds can be taken or locked.
9. Enclave state rollback. Whoever runs the enclave host can restore an older copy of its sealed state (there is no
   monotonic counter yet). This can replay an older agent state, link record or request-key index (an older key works
   again); it cannot move funds (agent keys cannot withdraw, and the vault and venue limits still apply). Planned fix:
   a monotonic counter in the dstack key service.
10. Enclave image digests. Closed as far as the simulator goes: the enclave image is built reproducibly (base image by
   digest, frozen lockfile, no package scripts, fixed timestamps) and `app/compose.yaml` names it by digest, so the
   compose hash that dstack measures fixes the exact image; `scripts/enclave/attest-check.sh` recomputes both and
   compares them with a quote. Still open until a real TDX host exists: the pinned digest is the `linux/arm64` build
   under a local name, with no registry; the `linux/amd64` image must be built, pushed and re-pinned (which changes the
   compose hash), and a real quote's signature, collateral and OS measurements must be verified. A simulator quote
   proves none of that and is never published as an attestation. An unpinned build is never given keys.

## Contacts and monitoring

- Security contact: private vulnerability reporting on this repository (above). The deployment's security email is set
  in the watcher's config or `MONITOR_SECURITY_CONTACT` (the committed example holds the placeholder
  `security@example.invalid`), and the watcher prints it at start.
- Watcher: `scripts/monitor/watch.ts` follows the deployed contracts named in `contracts/deployments/<chain>.json`. It
  is read-only: it reads logs and views, the relayer's `/metrics` and the enclave's `/v1/health`; it never signs,
  sends a transaction or pauses anything. A stale or odd reading is reported to people, who decide. It keeps a state
  file so a restart does not alert twice, and sends to Telegram only when the token and chat id are in its environment.
- What it watches, and what each line asks of the team (ACT: someone must look now; NOTE: a change took effect;
  INFO: log only):

| Watched | Source | Line |
|---|---|---|
| Owner change started, owner changed, owner change still waiting | `OwnershipTransferStarted`, `OwnershipTransferred`, `pendingOwner()` on the registry and the subscription router | ACT |
| Every timelock queue | `AssetQueued`, `AdapterQueued`, `VenueQueued`, `DelayQueued`, `PlanQueued`, `PayeesQueued`, `RotationQueued` (our book) | ACT |
| Every apply and cancel | `AssetSet`, `AdapterSet`, `VenueSet`, `DelaySet`, `DelayCancelled`, `PlanSet`, `PlanCancelled`, `PayeesSet`, `PayeesCancelled`, `ReporterRotated` | NOTE |
| Asset, adapter or venue delist and relist | `AssetDelisted`, `AdapterSet(false)`, `VenueSet(false)`, then a later set (named a relist) | NOTE |
| Large or unusual vault outflow | `Withdrawn`, `VenueFunded` from vaults found through `VaultOpened`: at or above the configured USD line, an unlisted token, or more than the configured count from one vault in a window | ACT |
| Price feed stale past the listing's `maxStale` | `latestRoundData()` per listed feed, next to the registry's own `priceUsd18` | ACT when the market is open, INFO when closed |
| Relayer allowance ceiling reached | relayer `/metrics` (`relayer_allowance_gas_used`, `relayer_allowance_gas_ceiling`), once per UTC day | ACT |
| Enclave digest changed | enclave `/v1/health` (version and compose hash) | ACT |

- Stale inputs: a stale price feed is a warning, never a pause. The registry already refuses new risk on a stale price
  and never blocks an exit, so the line says "nothing to pause"; when the watcher and the registry disagree about
  staleness, the line says so and suggests a clock or RPC problem.
- Who acts: the Safe signers. Owner changes, timelock queues and reporter rotations follow
  [RUNBOOK-TIMELOCK.md](RUNBOOK-TIMELOCK.md) (an unplanned queue is removed or cancelled by the Safe; removals are
  instant). Relayer ceiling lines follow the relayer runbook. A large outflow is an owner's right; the team checks
  it matches a known user and never touches the vault.
