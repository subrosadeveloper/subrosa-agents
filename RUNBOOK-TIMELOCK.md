# Timelock and pause run sheet

Every action that waits out a public delay, every owner-only action, how to pause and reopen, and what can never be
paused. Scripts: `scripts/timelock/`. Pause history: `PAUSE-LEDGER.md`. The contracts are not upgradeable: there is no
proxy and no implementation slot. A "fix" to a live contract means deploying a new contract and moving power to it
through the steps below (queue the new adapter or venue, remove the old one).

## 1. The rule and who signs

Adding power waits out a public delay; removing power is instant. Nothing on this sheet can touch a vault balance or
block an owner's exit (section 6).

| Role | Who | Signs |
|---|---|---|
| Safe | brand Safe (owner of AgentRegistry and SubscriptionRouter, admin of the receipt book) | every queue, cancel and instant removal; ownership step 1 |
| New Safe | the receiving Safe in an ownership move | ownership step 2 (accept) |
| Anyone | any funded key; by habit the deployer keystore `subrosa-deployer` | every apply (they are permissionless) |
| Operator | holder of the enclave operator token | the off-chain kill switch (reduce-only) only |

| Delay | Where it comes from | Value |
|---|---|---|
| Registry: assets, adapters, venues, the delay itself | `AgentRegistry.delay()` (read it: never assume) | 172,800 s at deploy; bounds 1 to 30 days |
| Subscription plans and payees | `SubscriptionRouter.DELAY` (constant) | 172,800 s (2 days) |
| Receipt book reporter rotation | the book's `rotationDelay`, fixed at `openBook` | 604,800 s in the 4663 listings (minimum 1 day) |
| Ownership (Owned2Step) | no delay; two steps | the new owner must accept |

A change to the registry delay waits out the CURRENT delay, in both directions.

## 2. The procedure every delayed action follows

The agent preparing the sheet never signs and never broadcasts. Each command below is run by the owner in his own
Terminal; a keystore password goes only into the hidden prompt.

1. **Read.** `/bin/bash scripts/timelock/status.sh <chainId> <rpcUrl>`: owners, delay, payees, plans, listed items and
   every pending change with its ready time in UTC and the owner's zone.
2. **Build the Safe batch.** `/bin/bash scripts/timelock/safe-batch.sh <chainId> <rpcUrl> <action> [args]`. It reads
   the chain, says "nothing to do" when the chain is already there, simulates the call from the Safe and writes
   `scripts/timelock/out/<chainId>/<stamp>-<action>.json` (Safe Transaction Builder format) plus a `.txt` with one
   `to data # what` line. It sends nothing and needs no key.
3. **Safe signers.** Safe app, Transaction Builder, drag in the JSON, compare the `what` line, sign, execute.
4. **Verify the queue.** `status.sh` again: the item is listed under `pending ... waiting <ready time>`. Write the
   transaction hash and the ready time into the day's sheet (section 8) and, for a pause or reopen, the ledger.
5. **Wait.** `apply.sh` before the ready time prints `wait: ... is ready <UTC> (<owner zone>)` and sends nothing.
6. **Apply.** `/bin/bash scripts/timelock/apply.sh <chainId> <rpcUrl> <item> [arg]`. Unarmed it simulates only and
   ends `DRY RUN`. To send: `SUBROSA_ARM=<chainId>` (on 4663 the chain id is typed again at a prompt); cast asks the
   keystore password itself. It reads the change back and prints `applied: ... read-back ok`.
7. **Verify.** The read-only `cast call` in the table below, then `status.sh` shows `pending none` for that item.
8. **Cancel instead** at any time before the apply: the matching `cancel-*` batch (step 2 and 3).

## 3. Run sheet: every delayed or owner-only action

`R` = AgentRegistry, `S` = SubscriptionRouter, `B` = ReceiptBoard addresses from `contracts/deployments/<chainId>.json`;
`$RPC` = the chain's RPC; `C` = `~/.foundry/bin/cast`.

| Action | Kind | Signer | Build (`safe-batch.sh ... <action>`) | Apply (`apply.sh ... <item>`) | What users see | Verify after (read-only) |
|---|---|---|---|---|---|---|
| List an asset | queue, wait `delay()`, apply | Safe, then anyone | `scripts/deploy/queue-listings.sh <chainId> <rpcUrl>` (from the listings file) | `asset NAME` or `scripts/deploy/apply-listings.sh` | `AssetQueued` in public for the whole delay; then agents may trade it | `C call R 'asset(address)((bool,bool,bool,bool,uint8,uint32,uint32,address))' TOKEN --rpc-url $RPC` starts `(true,` |
| Change a listed asset's config | queue, wait, apply | Safe, then anyone | by hand: `C calldata 'queueAsset(address,(bool,bool,bool,bool,uint8,uint32,uint32,address))' ...`, simulate with `C call --from SAFE R <data>` | `asset NAME` | old config stays live until the apply | same call shows the new tuple |
| Cancel a pending asset | instant | Safe | `cancel-asset NAME` (refuses if the asset is live) | none | nothing: it never went live | `C call R 'pendingAsset(address)(...)' TOKEN` eta 0 |
| Add an adapter | queue, wait, apply | Safe, then anyone | `queue-adapter NAME` (needs its fork proof first; ArcusGateway refused) | `adapter NAME` | `AdapterQueued` for the delay; then swaps may route through it | `C call R 'isAdapter(address)(bool)' ADDR` = true |
| Cancel a pending adapter | instant | Safe | `cancel-adapter NAME` (refuses if live) | none | nothing | `C call R 'pendingAdapter(address)(uint64)' ADDR` = 0 |
| Add a venue | queue, wait, apply | Safe, then anyone | `queue-venue NAME` | `venue NAME` | `VenueQueued`; then agents may fund the owner's account there | `C call R 'isVenue(address)(bool)' ADDR` = true |
| Cancel a pending venue | instant | Safe | `cancel-venue NAME` (refuses if live) | none | nothing | `C call R 'pendingVenue(address)(uint64)' ADDR` = 0 |
| Change the registry delay | queue, wait the CURRENT delay, apply | Safe, then anyone | `queue-delay SECONDS` (86,400 to 2,592,000) | `delay` | `DelayQueued`; future queues use the new delay | `C call R 'delay()(uint64)'` |
| Cancel a delay change | instant | Safe | `cancel-delay` | none | nothing | `C call R 'pendingDelayEta()(uint64)'` = 0 |
| New, repriced or retimed plan | queue, wait 2 days, apply | Safe, then anyone | `queue-plan ID PRICE_USD6 PERIOD_SECS` | `plan ID` | `PlanQueued` for 2 days; old price holds until the apply; time already paid never changes | `C call S 'plans(uint8)(uint96,uint32,bool)' ID` |
| Cancel a queued plan change | instant | Safe | `cancel-plan ID` | none | nothing | `C call S 'pendingPlan(uint8)((uint96,uint32,bool),uint64)' ID` eta 0 |
| New payees | queue, wait 2 days, apply | Safe, then anyone | `queue-payees OPS TREASURY PERKS BURN` | `payees` | `PayeesQueued`; payments keep the old split until the apply | `C call S 'ops()(address)'` (and treasury, perks, burn) |
| Cancel queued payees | instant | Safe | `cancel-payees` | none | nothing | `C call S 'pendingPayees()(address,address,address,address,uint64)'` eta 0 |
| Rotate the receipt reporter (new enclave build) | queue, wait `rotationDelay`, apply | Safe (book admin), then anyone | `queue-rotation BOOK_SALT REPORTER ATTESTATION_64HEX` (no 0x) | `rotation BOOK_SALT` | `RotationQueued` with the new attestation for the whole delay; old reporter posts until the apply | `C call B 'books(bytes32)(address,address,bytes32,uint64,uint64)' BOOK_ID` line 2 = new reporter |
| Hand ownership to a new Safe | two steps, no delay | Safe, then the new Safe | `transfer-ownership AgentRegistry\|SubscriptionRouter NEW`, then from the new Safe `accept-ownership <same>` | none | nothing until the accept | `C call R 'owner()(address)'` = NEW, `pendingOwner()` = 0 |
| Pause levers (section 4) | instant | Safe or operator | `remove-adapter`, `remove-venue`, `delist-asset`, `deactivate-plan` | none | section 4 | section 4 |

There is no cancel call for a pending asset, adapter or venue other than the removal call. The scripts only allow it
when the item is not live, so a cancel can never silently remove something that is trading.

## 4. Pause and reopen, per lever

Closing is one transaction; reopening is a queued change that waits the full delay. When the reason for a pause is
temporary (a stale feed, a venue outage), queue the reopen in the same hour as the pause: cancelling it later is cheap,
a fresh wait is not. When the reason is a defect in the paused contract, never re-queue that contract: deploy the
fixed one, prove it on the fork, queue the new address. Every step gets a ledger row (section 7).

| Contract | Lever | Pause (instant) | Who | What stops | What keeps working | Reopen |
|---|---|---|---|---|---|---|
| AgentRegistry | adapter | `remove-adapter NAME` | Safe | agent swaps through that adapter revert `NotAdapter` | other adapters, venues, every exit | `queue-adapter NAME`, wait `delay()`, `apply.sh adapter NAME` |
| AgentRegistry | venue | `remove-venue NAME` | Safe | agent `fundVenue` to that gateway reverts `NotVenue` | margin already on the venue stays the owner's; venue-side trading and closes follow the venue; every exit | `queue-venue NAME`, wait, `apply.sh venue NAME` |
| AgentRegistry | asset | `delist-asset NAME` | Safe | every agent swap in or out of that token reverts (`NotListed`), so the agent cannot sell it either; vault valuation of it stops | the owner's `withdraw` of the token itself | `queue-listings.sh` re-queues it from the listings file, wait, `apply.sh asset NAME` |
| SubscriptionRouter | plan | `deactivate-plan ID` (also drops a queued change) | Safe | new payments for that plan revert `BadPlan` | time already paid; other plans | `queue-plan ID PRICE PERIOD`, wait 2 days, `apply.sh plan ID` |
| Enclave (off chain) | kill switch | `POST /v1/admin/kill {"on":true,"scope":"global"\|"<master>"}` with the operator token | operator | agents go reduce-only: no new risk | closes, reduce-only orders, every exit | the same call with `"on":false` (instant; no chain delay) |

No pause exists on AgentVault, AgentVaultFactory, ReceiptBoard or the gateways and adapters themselves. Each user also
has their own brake (`/v1/masters/<master>/reduce-only`); that is the user's switch, not an operator lever, and is not
logged here.

Before answering "when does X come back": `status.sh`, then `ledger.sh open`, then ask what could re-trip the pause
(a feed that is still stale will stop swaps again through `priceUsd18` even after the asset is listed).

## 5. Pause procedure, step by step (registry adapter as the example)

1. `status.sh` and note the adapter is live.
2. `safe-batch.sh 4663 <rpc> remove-adapter UniswapV4Adapter`; Safe signs and executes.
3. Verify: `C call R 'isAdapter(address)(bool)' <adapter> --rpc-url $RPC` = false.
4. Ledger: `ledger.sh append chain=4663 contract=AgentRegistry lever=adapter target=<adapter> action=pause tx=<hash> by=safe why="<one line>"`.
5. If the cause is temporary: `safe-batch.sh ... queue-adapter UniswapV4Adapter`, Safe executes, read the eta from
   `status.sh`, ledger `action=unpause-queued tx=<hash> ready=<eta as YYYY-MM-DDTHH:MMZ> by=safe`.
6. To call it off: `safe-batch.sh ... cancel-adapter UniswapV4Adapter`, ledger `action=unpause-cancelled`.
7. At the ready time: `apply.sh 4663 <rpc> adapter UniswapV4Adapter` (armed), verify `isAdapter` = true, ledger
   `action=unpause tx=<hash> by=anyone`.
8. Tell the team group in plain words what was paused, why, and when it reopens.

## 6. What can never be paused

| Path | Why it stays open |
|---|---|
| `AgentVault.withdraw` and `AgentVaultFactory.withdrawBySig` | no pause, delay, registry check or allow-list on the code path (INVARIANTS.md 1) |
| `AgentVault.revoke` and `AgentVaultFactory.revokeBySig` | same; the owner can always kill the agent key |
| Closes and reduce-only orders on venues | the kill switch and the user brake only stop new risk; the agent key on each venue is trade-only and the owner's own venue exit follows the venue |
| Exit script `scripts/exit/` | reads and signs from the owner's wallet; needs no relayer, registry or enclave |

Evidence: `invariant_owner_exit_never_blocked`, `test_owner_withdraws_anytime_agent_never`,
`scripts/deploy/test/test_fork_exit_after_delist_all.sh` (withdraw works with every asset, adapter and venue
removed). `ledger.sh` refuses any entry whose lever is withdraw, revoke, close or exit. Any change that could gate or
delay a withdrawal is a stop-and-ask, never a run-sheet item.

## 7. Pause ledger

`PAUSE-LEDGER.md` at the repo root, append-only, written only by `scripts/timelock/ledger.sh`:

```
| When (UTC) | Chain | Contract | Lever | Target | Action | Tx (no 0x) | Ready (UTC) | By | Why | Prev |
```

- **When / Ready**: `YYYY-MM-DDTHH:MMZ`; rows are in time order; Ready only on `unpause-queued` and after When.
- **Chain**: 4663, 46630 or 31337. **Contract/Lever**: AgentRegistry adapter, venue or asset (target = address);
  SubscriptionRouter plan (target = id); enclave kill-switch (target = `global` or a master address, tx `-`).
- **Action**: `pause`, `unpause-queued`, `unpause-cancelled`, `unpause` (the kill switch: `pause` and `unpause` only).
  Each must follow from the lever's last row: no double pause, no apply without a queued reopen.
- **Tx**: the 32-byte hash without `0x` (the public guard flags `0x` + 64 hex). **By**: `safe`, `anyone` (applies) or
  `operator`. **Why**: one line, 3 to 200 characters, no `|`.
- **Prev**: first 12 hex of sha256 of the row above (`genesis` for the first). An edited, moved or deleted row breaks
  the chain; `ledger.sh check` then fails and `append` refuses until it is restored from git.

```bash
/bin/bash scripts/timelock/ledger.sh append chain=4663 contract=AgentRegistry lever=adapter target=0x... action=pause tx=<hash> by=safe why="..."
/bin/bash scripts/timelock/ledger.sh check
/bin/bash scripts/timelock/ledger.sh open
```

A malformed entry prints `REFUSED: <reason>` and leaves the file byte for byte unchanged. Commit each new row the same
day; the ledger is public on purpose.

## 8. The day's sheet (copy into the private runbooks folder and fill from `status.sh`, never from memory)

```markdown
# <Day> <YYYY-MM-DD>: the order
All times <owner zone> with UTC in brackets. <State that holds until a step, checked <time> UTC.>

| # | When (owner zone, UTC) | What | Command | Check after |
|---|---|---|---|---|
| 1 | now | Safe batch: <action> | `/bin/bash scripts/timelock/safe-batch.sh 4663 <rpc> <action> <args>` then Safe app | `status.sh`: pending, ready <time> |
| 2 | <ready time> or later | Apply <item> | `SUBROSA_ARM=4663 /bin/bash scripts/timelock/apply.sh 4663 <rpc> <item> <arg>` | <read-only cast call> = <value> |
| 3 | right after 2 | Ledger row and team note | `ledger.sh append ...` | `ledger.sh check` ok |

## Operations
| Label | Contract | Call | Queued (tx) | Ready (UTC / owner zone) | Applied (tx) |
|---|---|---|---|---|---|
```

Dependent changes (a new adapter and the removal of the old one) go back to back once the later ready time has passed.
US Eastern is UTC-4 until the first Sunday of November, then UTC-5; `status.sh` prints both zones
(`SUBROSA_OWNER_TZ=America/New_York` to force one).

## 9. Rehearsal (chain 31337 only)

```bash
/bin/bash scripts/timelock/rehearse.sh             # own anvil on a free port, repo deploy + listing scripts
/bin/bash scripts/fork/run.sh && /bin/bash scripts/timelock/rehearse.sh --harness && /bin/bash scripts/fork/down.sh
```

It runs every action above through the same scripts: the Safe (impersonated) executes each batch, `apply.sh` refuses
before the eta with 0 transactions, the chain is warped, `apply.sh` applies, read-only checks confirm, and every pause
step is written to a throwaway ledger that must pass `check` and show nothing open. It refuses any RPC that is not a
local anvil with chain id 31337; `--harness` snapshots the running fork first and reverts it at the end; it stops only
the anvil pid it started. Tests: `/bin/bash scripts/timelock/test/run-all.sh`.
