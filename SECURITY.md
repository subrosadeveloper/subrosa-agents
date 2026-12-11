# Security

Subrosa is deployed on Elysium since 2026-12-07 (opens 2026-12-11 19:00 UTC) and has no external audit. It runs on Elysium (chain 99901, testnet 99801; gas in HYPE, the
vault holds USDC) and trades Hyperliquid perps and HIP-3 markets.

Trust layers, strongest first: your wallet (the exit is never gated); Hyperliquid's own agent limits (an agent key
cannot withdraw or send funds out of your account); the vault's caps on Elysium; then the enclave. Moving funds from
Elysium back to HyperEVM over the canonical bridge takes about 24 hours (the bridge's challenge period).

More in [security/](security/): the [threat model](security/THREAT-MODEL.md), the
[incident runbook](security/INCIDENT-RUNBOOK.md), the [invariants and their tests](security/INVARIANTS.md), the
[timelock and pause run sheet](security/RUNBOOK-TIMELOCK.md), the [pause ledger](security/PAUSE-LEDGER.md), the
[review scope](security/AUDIT-SCOPE.md), [third-party code](security/THIRD_PARTY.md) and the
[review history](security/AUDITS.md) (internal reviews only; no external audit).

## Report a vulnerability

Please report privately through GitHub's private vulnerability reporting on this repository (the "Report a
vulnerability" button on its Security tab). There is no security email. Do not open a public issue or pull request for a security bug. Include the affected file or
contract, the steps to reproduce and the impact. We will acknowledge the report and agree a disclosure date with you.

## Trust assumptions

- The owner's wallet is the root of trust. It derives the accounts and can approve, revoke and withdraw.
- Agent keys are trade-only on every venue. Any change that could gate or delay the owner's exit is treated as a bug.
- The public MCP server for AI agents (`app/src/mcp/`, `https://mcp.subrosa-agents.com/mcp`) holds no key and is not
  on the exit path. It is unauthenticated and open to any origin, so it gives a caller nothing a plain RPC client
  would not have: chain reads (a vault's policy and balances, receipt-board roots) and UNSIGNED transactions. Five of
  its six prepare tools are for the vault owner's wallet (open a vault, set the policy, revoke the agent, withdraw,
  set a venue account). One, `sbr_prepare_fund_venue`, is for the vault's agent key: it can move margin only through a
  venue gateway listed in the registry and only into the account the owner set for that venue, within the policy
  expiry and caps; the agent cannot choose the destination. It refuses to start with any key, keystore, password,
  mnemonic or secret variable or any 64-hex value. Limits: 60 tool calls a minute per IPv4 address or IPv6 /64, 240
  per IPv6 /48, 32 tool calls in flight, 32 upstream RPC requests per call, 5 tokens per `sbr_vault`, 64 KB per
  request, 20 messages per batch; it reads the chain through its own `MCP_RPC_URL`, never the relayer's. Token symbols
  are untrusted text chosen by each token's contract: only a plain ticker of up to 16 characters is returned, else
  null. An agent should never act on text found in a tool result without the owner's say.
- Contracts are not upgradeable. Registry additions (assets, adapters and venue gateways: `queueAsset`/`applyAsset`,
  `queueAdapter`/`applyAdapter`, `queueVenue`/`applyVenue`) wait out a timelock; removals (`delistAsset`,
  `removeAdapter`, `removeVenue`) are instant.
- Prices: Elysium has no on-chain price yet, so W1 lists USDC only, at a fixed $1, and no adapter (accepted risk 6). A
  priced asset added later is priced only by its listed price source; a source that refuses, answers zero or is stale
  stops new risk and never stops an exit.
- A price source is only as honest as the contract it reads. A `PythPriceSource` trusts the `pyth` address it was
  built with: if that is not the official Pyth contract for the chain, whoever deployed it sets every price. Pyth has
  no contract on Elysium today, so no Pyth source can be listed yet; when one is, the Safe signers check during the
  listing delay that its `pyth()` is the address Pyth publishes for Elysium, and the listing's `verifiedBy` names that
  check.
- USDC on Elysium is the canonical-bridge token: a beacon proxy whose bridge owner can upgrade it (a fee, a hook, a
  blocklist), minted only by the bridge gateway against USDC escrowed on HyperEVM. We hold it at a fixed $1: if it
  lost its peg, every cap and price floor would be sized wrong once an adapter is listed (none is in W1). The
  subscription router charges the payer exactly the quote and holds nothing; if the token ever took a fee on
  transfer, the payees would receive less (tested in `SubscriptionRouterToken.t.sol`). Its exit path depends on the
  bridge working; ours adds no other gate.
- Not applicable on Elysium, with the reason: market-hours and trading-session guards (lesson ORC-6), because no
  tokenized stock is listed on Elysium and USDC has no session; an L2 sequencer-uptime feed and its grace period
  (ORC-7), because Elysium publishes no such feed and no on-chain price is read at all in W1. Both come back for
  review with the first priced listing.
- Signed actions and held signatures. Every owner action can be signed and relayed (`*BySig` on the factory); all of
  them share one nonce per owner, so landing any of them kills every other signature made at that nonce. A direct
  call from the owner's wallet (`revoke`, `setPolicy`, `bindHyperCoreAccount`, `withdraw`) does not use the nonce:
  after a direct `revoke` a bind or policy signature handed out earlier still lands until its deadline. To kill held
  signatures too, revoke with `revokeBySig`, or call `invalidateNonce()` on the factory once after the direct revoke.
  The exit script's `--direct` mode does that last step for you: after a direct revoke and after every withdrawal of
  that master, the master calls `invalidateNonce()` (a failure there only prints a note; the withdrawals never wait).
  The contract does not burn the nonce on a direct revoke on purpose: a withdraw signature already on its way through
  the relayer must still land (tested in `HeldSignatures.t.sol`).
- The HyperCore binding (`bindHyperCoreAccount`) is store-only and owner-asserted: `(hlAccount, registrar)` is what the
  owner says, never proof that the HyperCore account is theirs; it moves no funds and changes no policy. Binding with
  no live agent is allowed on purpose (set up before the agent). Both are set or both are zero, and a revoke clears
  it. Privacy: the `HyperCoreAccountBound` event is public, so it links the vault (and its owner) to that HyperCore
  account and its positions. When the bound account is the vault owner's own address (the strategy's fresh master)
  the event adds no new link, since that address is already public on both sides; when it names another account it
  publishes a new one. W1 does not use the binding, so an owner who does not want that link leaves it unset. Whether
  W1.5 accepts this link or makes the event carry less is an open owner decision.
- The owner Safe must be a plain Safe 1.4.1 (L2 or not): `app/scripts/deploy/lib.sh` `assert_safe` refuses an owner with
  a module enabled (a module acts as the Safe with no signatures, bypassing the threshold), a guard (it can block the
  Safe's transactions, cancels included), a fallback handler other than none or the 1.4.1
  `CompatibilityFallbackHandler`, or code other than the SafeProxy 1.4.1 runtime over a Safe 1.4.1 singleton.
  `check-deploy.sh` checks the same after deploy, and the watcher alerts on any change.
- The enclave protects the strategy and keys from a remote or dishonest operator. It does not protect against someone
  with physical access to the server (published attacks on trusted execution hardware exist). Safety therefore rests on
  the vault and venue rules, and enclave guarantees come second.
- The enclave's brake (reduce-only) is a convenience. The owner can always revoke the agent at the venue or on chain
  from their own wallet; that path never passes through the enclave and nothing in it can gate or delay it.

## What each key can and cannot do

| Key | Can | Cannot |
|---|---|---|
| Owner wallet | Derive accounts, set the policy, revoke the agent, withdraw any token to any address, at any time | Nothing is gated on another party |
| Agent key on the vault | Swap listed assets through listed adapters within per-trade and per-day caps and the owner's slippage bound (default 1%, at most 20% by spec, `MAX_SLIPPAGE_BPS = 2000`); fund a listed venue gateway (`fundVenue`) only into the account the owner set for that venue (`venueAccount`), inside the same caps (W1 lists USDC only and no venue gateway, so neither runs until a price source and a gateway are listed on Elysium) | Withdraw, choose a destination (the venue account is owner-set), raise its own limits, add assets, adapters or venue gateways |
| Agent key on Hyperliquid | Place, cancel and modify orders; set leverage; expires | Withdraw or send funds out of the account (protocol rule). It could move funds between the owner's own Hyperliquid balances or stake; our signer refuses both |
| Registry admin (a Safe) | Queue additions (public delay); remove assets, adapters and venue gateways instantly | Add anything without the delay; pick the account a venue gateway credits; touch vault funds or the exit |
| Relayer | Submit owner-signed calls and pay gas | Change a signed call (any change fails the signature check); gate an exit |
| Public MCP server (keyless) | Read the chain; prepare unsigned transactions for the vault owner's wallet (five tools) and for the vault's agent key (`sbr_prepare_fund_venue`) | Sign or send anything; hold a key (start is refused); gate or delay an exit (an exit never calls it) |
| Reporter key (enclave) | Post one commitment per epoch to the receipt board | Move funds; read other holders' statements |
| Keeper key (enclave, own derivation path `keeper/v1`) | Sign a `KeeperIntent` under the "Subrosa Keeper" domain, nothing else (W1 defines it and uses it nowhere) | Sign a trade, an approval, an order, a board post, a message or a transaction; move funds; reach a venue |
| Keeper registrar (an address the owner names in `bindHyperCoreAccount`) | Be recorded on the vault as the registrar for the strategy's HyperCore account (store-only; W1 reads it nowhere) | Call the vault, move funds, change the policy or gate the exit; it is cleared by a revoke and the owner can change or clear it at any time |
| Subscription router owner (the Safe, set in the constructor) | Queue a new or changed plan and new payees (each applies only after the 2-day `DELAY`, by anyone, and dies if not applied within the 14-day `GRACE` after that); cancel a queued change; deactivate a plan at once; hand ownership to a new owner in two steps | Move a payer's funds; change a past payment or time already paid for; skip the 2-day delay; apply a queued change after its grace window; touch any vault, agent or venue |
| Burn escrow Safe `0xd6db303D4EDA9407353306BE58EB31bd16268f6b` (2 of 3, the owner Safe's three signers; the router's burn payee) | Hold the 5% burn share of each subscription payment until the project token and a pool exist, then use it to buy and burn (D74); any 2 of its 3 signers move it | Touch a payer's funds, a vault or the exit; change the 80/10/5/5 split; be swapped out as payee without the router's 2-day queue (`queuePayees`) |
| Receipt board book admin (the Safe opens the book) | Queue a new reporter key and attestation for its own book, which takes effect only after the book's public `rotationDelay` | Post or rewrite a statement root (only the reporter posts, epochs are strictly sequential with no rewrites); open or change another book; move funds |

## If Elysium will not take your transactions (forced inclusion)

Elysium is an Arbitrum Orbit chain on HyperEVM. Its sequencer (the operator that orders transactions) could refuse
your exit calls or stop. There is a slower route around it that needs no one's permission. Use it only if sending on
Elysium (`withdraw`, `withdrawBySig`, `revoke`) has failed for hours. Addresses are on HyperEVM (chain 999), read
2026-11-27 from the Elysium Rollup's own getters:

| Contract on HyperEVM | Address |
|---|---|
| Inbox (the delayed inbox) | `0xce59f8B65ad41C9DAE4c07A0571a39824bD92cff` |
| SequencerInbox | `0x7f3Ff53aecB87261206ad3bDc27A88b6D8420fa6` |
| Rollup | `0x508C173dFe5F737B3493195Bf785d71fA76fD217` |

1. Make the Elysium transaction as usual, but sign it and do not send it: `cast mktx ... --chain 99901` for a call
   from your wallet (for example `withdrawBySig` with a signature the exit script printed), or the exit script's
   offline signer for a call from the strategy account.
2. On HyperEVM, from any wallet with a little HYPE, put it in the Elysium delayed inbox (`0x04` marks a signed
   transaction):
   `cast send 0xce59f8B65ad41C9DAE4c07A0571a39824bD92cff 'sendL2Message(bytes)' 0x04<signed tx without 0x> --rpc-url https://rpc.hyperliquid.xyz/evm`
3. The sequencer normally takes delayed messages in soon after. If it does not, anyone can force the message in once
   it is 86,400 seconds (about 24 hours) and 69,120 HyperEVM blocks old: call `forceInclusion` on the SequencerInbox
   `0x7f3Ff53aecB87261206ad3bDc27A88b6D8420fa6` (the delay is its `maxTimeVariation`; check it with
   `cast call 0x7f3Ff53aecB87261206ad3bDc27A88b6D8420fa6 'maxTimeVariation()(uint256,uint256,uint256,uint256)' --rpc-url https://rpc.hyperliquid.xyz/evm`).
   The Arbitrum SDK's `InboxTools.forceInclude` builds that call for you.
4. Run the exit script again (dry run) to check what is left.

Nothing of ours is on this route: no website, relayer or enclave. The same text is printed by
`/bin/bash app/scripts/exit/exit.sh --forced-inclusion`.

## Accepted risks

1. Retired with the move to Elysium (was: an unlisted Arcus gateway). Numbers below are kept so references stay valid.
2. Hyperliquid `agentSendAsset` and staking by an agent key. Hyperliquid documents `agentSendAsset` as signable by an
   agent with the destination equal to the source, so it moves collateral between the owner's own perp dexes and spot
   but not out of the account; an agent can also deposit into staking. Our signer refuses both by allow-list. A leaked
   agent key could therefore move or stake funds inside the owner's account, never send them out. Keep Hyperliquid
   margin to what the mandate needs.
3. Retired with the move to Elysium (was: Arcus API exit rules).
4. Retired with the move to Elysium (was: Lighter withdrawals).
5. Enclave physical access. Someone with physical access to the enclave host can defeat the hardware guarantees. This is
   why the vault and venue rules, not the enclave, carry the safety claim.
6. No on-chain price on Elysium yet (no Pyth, no Chainlink, no HyperCore price precompile). The vault lists only USDC
   at a fixed $1 and swaps stay off until a real price source is listed through the timelock. Exits are unaffected.
7. No external audit yet.
   Also: the canonical exit from Elysium back to HyperEVM takes about 24 hours. Nothing of ours can shorten or block it.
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
   compose hash that dstack measures fixes the exact image; `app/scripts/enclave/attest-check.sh` recomputes both and
   compares them with a quote. Still open until a real TDX host exists: the pinned digest is the `linux/arm64` build
   under a local name, with no registry; the `linux/amd64` image must be built, pushed and re-pinned (which changes the
   compose hash), and a real quote's signature, collateral and OS measurements must be verified. A simulator quote
   proves none of that and is never published as an attestation. An unpinned build is never given keys.
11. Enclave admission: what a stranger can cost, and what stays shared. The enclave gives a master a **seat** when
   Hyperliquid accepts its agent approval, which needs a funded account there. Everything is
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
       ticket checks and one signature recovery, and it is refused (401) only where a stranger with the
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
   - Venues: a seat comes from a Hyperliquid venue id only. The vault's policy agent on Elysium has no venue to
     confirm an approval, so it **yields no seat**: activation for it is refused until an on-chain read of the
     vault policy naming the agent is wired, and it is off in the shipped configuration
     (`ENCLAVE_VENUES=hl-tradexyz`).
   - The full list of loops a request can reach, with sizes, is the "Complexity audit" comment in
     `app/src/enclave/limits.ts`. Two single files still grow with use (the Telegram link index and the operator's
     brake list); neither can be written from a master's route.
   The admission model (`app/test/enclave/admission-model.ts`) checks these as six properties after every step of
   seeded runs with owners, strangers, funded strangers, the operator and the clock.

## Static-analysis exceptions

Slither runs in CI with no detector excluded (`slither . --fail-high`). The deployed source carries exactly six inline
`slither-disable-next-line` comments, listed here with the reason each finding does not apply.
`.github/scripts/check-slither-exceptions.sh` (ci-local and ci.yml) fails when a comment in `contracts/src` has no row here, or a
row has no comment.

| Id | File | Function | Detector | Why it does not apply |
| --- | --- | --- | --- | --- |
| SA-1 | `AgentVault.sol` | `swap` (the `OverPull` check) | `reentrancy-balance` | Slither flags a balance read before an external call and compared after it. That comparison is the point: `inBefore` and `inAfter` are read on each side of the adapter call to measure what the adapter really took. `swap` is `nonReentrant`, so the adapter cannot re-enter any vault function to move the balance in between; the allowance is set to exactly `amountIn` before the call and reset to 0 straight after, so nothing can be pulled later. More taken than `amountIn` reverts (`OverPull`), more handed back reverts (`OverReturn`). Tests: `test_adapter_cannot_reenter_or_steal`, `test_0x_rejects_overpull`. |
| SA-2 | `AgentVault.sol` | `swap` (the `Slippage` check) | `reentrancy-balance` | Same pattern for the output: `got` is the `tokenOut` balance after the call minus `outBefore`, re-read under the same `nonReentrant` lock, and is checked against the vault's own `minOut` (set from the oracle and the owner's slippage bound, not by the agent). Tests: the `Slippage` cases in `AgentVault.t.sol`, `test_adapter_cannot_reenter_or_steal`. |
| SA-7 | `AgentVault.sol` | `fundVenue` (the `OverPull` check) | `reentrancy-balance` | Same pattern as SA-1 for venue funding: the token balance is read on each side of the gateway call, under `nonReentrant`, with the approval exactly `amount` and reset to 0 after, to measure what the gateway really took; a gateway that pulls more reverts (`test_venue_greedy_gateway_reverts`). |
| SA-3 | `AgentVault.sol` | `_spend` (clearing skipped buckets) | `weak-prng` | `b % SLOTS` is the index into the 9-slot ring of 3-hour spend buckets, derived from `block.timestamp / BUCKET`. It is not used as randomness; a block producer nudging the timestamp by seconds can at most move a spend into the neighbouring bucket, and the cap check sums the whole 24-hour window. Tests: `test_day_cap_rolls_and_cannot_double_at_midnight`, `testFuzz_any_24h_stays_inside_the_day_cap`. |
| SA-4 | `AgentVault.sol` | `_spend` (recording the spend) | `weak-prng` | Same ring index (`cur % SLOTS`) for the current bucket. Tests: `test_trade_and_day_caps`, `testFuzz_day_cap_holds`. |
| SA-5 | `AgentVault.sol` | `_windowUsed` | `weak-prng` | Same ring index, read side: the sum of the buckets still inside the window. Tests: `testFuzz_any_24h_stays_inside_the_day_cap`. |
| SA-6 | `prices/PythPriceSource.sol` | `priceUsd18` | `pyth-unchecked-confidence` | The detector looks for a confidence check right after `getPriceUnsafe`; this function checks it a few lines later (`conf * 10_000 > price * maxConfBps` reverts `Uncertain`), after the staleness and exponent checks. Test: `test_refuses_wide_confidence`. Not deployed on Elysium in W1 (no Pyth there yet, accepted risk 6). |

## Contacts and monitoring

- Security contact: report privately through GitHub's private vulnerability reporting on this repository (above). The
  watcher prints the contact from its config or `MONITOR_SECURITY_CONTACT` at start; the committed example holds that
  same line.
- Watcher: `app/scripts/monitor/watch.ts` follows the deployed contracts named in `app/deployments/<chain>.json`. It
  is read-only: it reads logs and views, the relayer's `/metrics` and the enclave's `/v1/health`; it never signs,
  sends a transaction or pauses anything. A stale or odd reading is reported to people, who decide. It keeps a state
  file so a restart does not alert twice, and sends to Telegram only when the token and chat id are in its environment.
- What it watches, and what each line asks of the team (ACT: someone must look now; NOTE: a change took effect;
  INFO: log only):

| Watched | Source | Line |
|---|---|---|
| Owner change started, owner changed, owner change still waiting | `OwnershipTransferStarted`, `OwnershipTransferred`, `pendingOwner()` on the registry and the subscription router | ACT |
| Every timelock queue | `AssetQueued`, `AdapterQueued`, `DelayQueued`, `PlanQueued`, `PayeesQueued`, `RotationQueued` (our book) | ACT |
| Every apply and cancel | `AssetSet`, `AdapterSet`, `DelaySet`, `DelayCancelled`, `PlanSet`, `PlanCancelled`, `PayeesSet`, `PayeesCancelled`, `ReporterRotated` | NOTE |
| Asset or adapter delist and relist | `AssetDelisted`, `AdapterSet(false)`, then a later set (named a relist) | NOTE |
| Large or unusual vault outflow | `Withdrawn` from vaults found through `VaultOpened`: at or above the configured USD line, an unlisted token, or more than the configured count from one vault in a window | ACT |
| A priced asset's value | the registry's own `priceUsd18`, read each pass for the outflow lines (W1 has none); a failed read is a note | INFO |
| The owner Safe's module, guard or fallback handler | `EnabledModule`, `ExecutionFromModuleSuccess`, `ChangedGuard`, `ChangedFallbackHandler` (a handler other than none or the 1.4.1 one) on the registry and router owner, and `getModulesPaginated` / `getStorageAt` read each pass (a state that was already there is seen too) | ACT (`DisabledModule`, a guard removed or a known handler: NOTE) |
| The owner Safe's signers | `AddedOwner`, `RemovedOwner`, `ChangedThreshold` | ACT |
| Relayer allowance ceiling reached | relayer `/metrics` (`relayer_allowance_gas_used`, `relayer_allowance_gas_ceiling`), once per UTC day | ACT |
| Relayer HYPE balance low or empty | relayer `/metrics` (`relayer_balance_hype`, `relayer_runway_low`, `relayer_runway_days`, `relayer_topup_hype`), one line when it starts and one when it recovers | ACT |
| Enclave digest changed | enclave `/v1/health` (version and compose hash) | ACT |

- Stale inputs: a price the registry refuses is a note, never a pause. The registry already refuses new risk on a
  stale or refused price and never blocks an exit.
- Not watched yet: the bridged USDC beacon's `Upgraded` event (who upgrades the token); check it by hand before each
  release until the watcher reads it.
- Who acts: the Safe signers. Owner changes, timelock queues and reporter rotations follow
  [security/RUNBOOK-TIMELOCK.md](security/RUNBOOK-TIMELOCK.md) (an unplanned queue is removed or cancelled by the Safe; removals are
  instant). Relayer ceiling and relayer balance lines follow the relayer runbook (a low balance is topped up with
  HYPE by the owner; the watcher never sends funds). A large outflow is an owner's right; the team checks
  it matches a known user and never touches the vault.
