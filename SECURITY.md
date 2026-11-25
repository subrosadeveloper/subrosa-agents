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
   monotonic counter yet), or remove single files: the state is one sealed record per master (`seat/<master>`,
   `runner/<master>`, `book/<master>`). This can bring back an older seat (an older request key works again, an older
   agent is the current one), mandate, brake or link record. It cannot move funds (agent keys cannot withdraw, and the
   vault and venue limits still apply), and it cannot bring back an agent key by itself: agent keys are not stored,
   they are derived from a root that the dstack key service gives the measured image. The same person can set the
   clock back; an agent can be activated twice only if the clock goes back further than a seat is kept (7 days after
   its last agent expired). Planned fix: a monotonic counter in the dstack key service.
10. Enclave image digests. Closed as far as the simulator goes: the enclave image is built reproducibly (base image by
   digest, frozen lockfile, no package scripts, fixed timestamps) and `app/compose.yaml` names it by digest, so the
   compose hash that dstack measures fixes the exact image; `scripts/enclave/attest-check.sh` recomputes both and
   compares them with a quote. Still open until a real TDX host exists: the pinned digest is the `linux/arm64` build
   under a local name, with no registry; the `linux/amd64` image must be built, pushed and re-pinned (which changes the
   compose hash), and a real quote's signature, collateral and OS measurements must be verified. A simulator quote
   proves none of that and is never published as an attestation. An unpinned build is never given keys.
11. Enclave admission: what a stranger can cost, and what stays shared. The enclave gives a master a **seat** when
   a venue (Hyperliquid or Arcus) accepts its agent approval, which needs a funded account there. Everything is
   decided by one lookup: does this master have a seat.
   - A master with no seat (every stranger) can call two routes, to ask for an agent key and to activate it. Both are
     signed by the master, paid from one global bucket before anything else is done, and store nothing: the agent key
     is derived, and the answer carries a ticket the client brings back. On every other route it is answered 401 with
     no cryptography run. **State a stranger can create: zero bytes, sealed or in memory**, apart from the request
     being served (at most 8 KB).
   - A master with a seat (an owner) is authenticated by a MAC under its own request key, never by a signature
     recovery. Its request reads its own seat, the clock and its body, and nothing another party can write. Its
     limits are fields of its seat: 20 requests a minute, of which 6 state changes; 4 renewals a day; engaging the
     brake is never counted. A stranger with funded accounts is an owner of its own seats and can spend only those.
   - Work a stranger can cause: at most 6,000 signature recoveries and key derivations a minute (burst 100), plus 84
     a minute for every seat's renewals: 6,084 a minute, 4.5% of one core. Measured: 6,090 in the minute that starts
     with a full burst. The longest strangers can hold the event loop is the burst, 44 ms; an owner's brake and
     status together were measured at 27.6 ms at worst during it (budget 100 ms each).
   - State owners create, at the default capacity of 10,000 seats: one seat record each, at most 1,024 bytes sealed
     (measured 426 bytes, 4.06 MB in all; bound 10 MB) and 2 KB of memory (measured 1,910 bytes with a full 64-entry
     replay ring, 18.2 MB; bound 20 MB); one runner record each, at most 4,096 bytes sealed (measured 482), which
     is the only thing an owner's request rewrites; one trading book each, at most 32,768 bytes sealed (measured
     6,134 for a master trading 7 symbols), written by the runner only. Starting up reads the seat records: measured
     269 ms at 10,000 seats on the file sealer (budget 2 s).
   - What expires: a ticket after 10 minutes (it was never stored); a seat 7 days after its last agent expired. Only
     while the enclave is full, the once-a-minute reaper also frees a seat whose venue accounts hold under 10 USD,
     with no position, no order and nothing the runner still owes. It never frees a seat within 10 minutes of its
     newest approval, visits at most 256 seats a run, and has no part in any exit.
   - What stays shared, by design (not fixed, bounded and alerted):
     - New masters share the global bucket and 30 venue approvals a minute. The bucket is paid before the body is
       parsed or a signature is read, so no key and no signature is needed to spend it: about 50 requests a second,
       even empty ones, turn every other new master away for as long as they are sent (429 with a retry time, one
       alert line a minute). Owners are not affected: they never read those counters. Accepted (rescore 10, ADM-1):
       checking the signature first would make each junk request cost a recovery, which is the work the bucket bounds.
     - A caller with no key gets the same answers on the two agents routes whether or not the address has a seat. A
       seated address whose owner check fails is served on the stranger's whole path: the same units, body parse,
       region gate, ticket checks and one signature recovery, and it is refused (401) only where a stranger with the
       master's valid signature would go on. Only the key holder can reach that point (rescore 10 and 11, ADM-2, fixed).
     - Seat capacity is one operator setting (`ENCLAVE_SEATS_MAX`, default 10,000). When it is reached a new master
       is refused (503 `at_capacity`) before anything is posted to a venue; there is an alert at 80% and on
       refusals. Holding a seat costs a funded venue account, not a fee: 10,000 accounts above 10 USD fill the
       default capacity. Owners keep their seats and their limits.
     - Not built (phase C note): the rule "the agent is no longer approved at the venue" for freeing a seat while
       full. The runner has no venue read that says whether an agent is still approved (it reads positions and
       equity), and such a read is not proven for either venue, so only the under-10-USD rule above runs. A seat
       whose owner revoked its agent at the venue but left funds there keeps its seat until its agent expires
       (at most 30 days) plus 7 days.
     - In the first minute after a restart, or with a clock that is behind, an owner's first request is answered 401
       `stale_ts` with the enclave's time and epoch; the client sends it once more and it is accepted.
   - Venues: a seat comes from `hl-tradexyz` or `arcus` only. `rhc-spot` (the vault's policy agent) has no venue to
     confirm an approval, so it **yields no seat**: activation for it is refused until an on-chain read of the
     vault policy naming the agent is wired, and it is off in the shipped configuration
     (`ENCLAVE_VENUES=hl-tradexyz,arcus`).
   - The full list of loops a request can reach, with sizes, is the "Complexity audit" comment in
     `app/src/enclave/limits.ts`. Two single files still grow with use (the Telegram link index and the operator's
     brake list); neither can be written from a master's route.
   The admission model (`app/test/enclave/admission-model.ts`) checks these as six properties after every step of
   seeded runs with owners, strangers, funded strangers, the operator and the clock.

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
