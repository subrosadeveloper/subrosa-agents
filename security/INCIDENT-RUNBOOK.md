# Incident runbook

What to do when something is wrong: who acts, which lever to pull, how owners get out, and how to tell them. Keys and
roles are in [SECURITY.md](../SECURITY.md); every delayed action and pause lever, with its exact Safe batch, is in
[RUNBOOK-TIMELOCK.md](RUNBOOK-TIMELOCK.md); the threats behind each step are in [THREAT-MODEL.md](THREAT-MODEL.md).

Nothing on this page can block or delay an owner's exit. `withdraw`, `withdrawBySig`, `revoke`, `revokeBySig`, closes
and the exit script have no pause (RUNBOOK-TIMELOCK.md section 6), and `app/scripts/timelock/ledger.sh` refuses a
ledger row whose lever is withdraw, revoke, close or exit. Any step that would gate a withdrawal is a stop, not a lever.

`<chainId>` is 99901 (Elysium) or 99801 (its testnet); `<rpc>` is that chain's RPC. Addresses come from
`app/deployments/<chainId>.json`. Owner scripts are dry runs unless armed for the chain.

## 1. Triage (first 15 minutes)

1. Read the chain, not the UI: `/bin/bash app/scripts/timelock/status.sh <chainId> <rpc>` (every owner-set value and
   every queued change) and `/bin/bash app/scripts/deploy/check-deploy.sh <chainId> <rpc>` (owners, Safe shape, listings, wiring).
2. Read the watcher's ACT lines (`app/scripts/monitor/watch.ts`; SECURITY.md "Contacts and monitoring" lists what each
   line means). The watcher is read-only: it never pauses or sends.
3. Classify:
   - **SEV-1**: funds at risk now, a key outside its role, an unplanned queue or Safe change, a wrong enclave digest.
   - **SEV-2**: relayed exits slow or refused, a price source refusing, a venue misbehaving.
   - **SEV-3**: a service down with funds safe (relayer, statements, bot, MCP).
4. Open a private GitHub security advisory on this repository as the incident record (timeline, transactions,
   decisions). Keep details private until owners are safe.

## 2. Pause (the Safe is the guardian)

There is no separate guardian key and no pause on any vault. The Safe that owns `AgentRegistry` and
`SubscriptionRouter` closes a lever in one transaction; the batch is built by
`app/scripts/timelock/safe-batch.sh <chainId> <rpc> <action>` and signed in the Safe.

| Situation | Lever | Action |
| --- | --- | --- |
| An adapter misbehaves | Remove it: swaps through it revert `NotAdapter` | `safe-batch.sh <chainId> <rpc> remove-adapter <NAME>` |
| An asset or its price is wrong | Delist it: every agent swap in or out of it reverts | `safe-batch.sh <chainId> <rpc> delist-asset <NAME>` |
| A plan or payee is wrong | Stop new payments for the plan | `safe-batch.sh <chainId> <rpc> deactivate-plan <ID>` |
| An unplanned queue appears | Cancel it before it applies | `cancel-asset`, `cancel-adapter`, `cancel-delay`, `cancel-plan`, `cancel-payees` (same script) |

After each step: verify with the read in RUNBOOK-TIMELOCK.md section 3, then add a ledger row,
`/bin/bash app/scripts/timelock/ledger.sh append chain=<chainId> contract=<C> lever=<L> target=<addr> action=pause tx=<hash> by=safe why="<one line>"`.
The ledger is [PAUSE-LEDGER.md](PAUSE-LEDGER.md); `ledger.sh open` lists what is still closed.

## 3. Unpause through the timelock

Reopening adds power, so it waits out the public delay. If the cause is temporary, queue the reopen in the same hour
as the pause.

1. Queue: `safe-batch.sh <chainId> <rpc> queue-adapter <NAME>` (or `app/scripts/deploy/queue-listings.sh <chainId> <rpc>`
   for an asset, `queue-plan <ID> <PRICE_USD6> <PERIOD_SECS>` for a plan). Ledger `action=unpause-queued ready=<eta>`.
2. Wait: `status.sh` shows the eta and READY once it has passed. To call it off, the matching `cancel-*` and ledger
   `action=unpause-cancelled`.
3. Apply (anyone may send it): `/bin/bash app/scripts/timelock/apply.sh <chainId> <rpc> adapter <NAME>` (or
   `asset <NAME>`, `plan <ID>`). Verify, then ledger `action=unpause by=anyone`.

When the cause is a defect in the paused contract, never re-queue it: deploy the fixed contract, prove it on a fork
(`app/scripts/fork/run.sh`), queue the new address. The contracts are not upgradeable.

## 4. Stop the relayer

The relayer has no on-chain role: stopping it moves no funds and gates no exit, because owners can send the same
signed call themselves.

1. Stop the relayer process (`bun run relayer`, entry `app/src/bin/relayer.ts`) through the service manager it runs
   under, by its own unit or pid. Never by a name pattern.
2. If its key is suspected, move its HYPE out from the key's own wallet, and start a new relayer with a new
   `RELAYER_KEYSTORE` and `RELAYER_PASSWORD_FILE` (`app/src/relayer/env.ts`).
3. Tell owners to use `--self-submit` (section 7). The relayer's own refusals already point there
   (`app/test/relayer/runway-empty-exit.test.ts`).

## 5. Enclave kill switch

The operator switch makes agents reduce-only: no new risk; closes, reduce-only orders and every exit keep working.

- One owner's strategy: `curl -X POST <enclave>/v1/admin/kill -H "authorization: Bearer <operator token>" -d '{"on":true,"scope":"<master address>"}'`
- Every strategy: the same call with `"scope":"global"`.
- Lift it: the same call with `"on":false` (instant; no chain delay).

The handler is `app/src/enclave/api.ts` (`/v1/admin/kill`); its effect is tested in
`app/test/enclave/kill.reduce-only.test.ts` and `kill.unpause.test.ts`. If the enclave itself is suspect (a digest the
watcher did not expect), compare it with this tree: `/bin/bash app/scripts/enclave/attest-check.sh`. On the simulator
that check is not a hardware attestation.

## 6. Key rotation

| Key | Rotate by | Delay |
| --- | --- | --- |
| Agent key (vault and Hyperliquid) | The owner revokes: `revoke` from their wallet or `revokeBySig`; at Hyperliquid the owner revokes the agent approval. A new agent is approved afterwards | None |
| Held owner signatures | `revokeBySig`, or a direct `revoke` then `invalidateNonce()` on the factory; `exit.sh --direct` does the second | None |
| Reporter key (new enclave build) | `safe-batch.sh <chainId> <rpc> queue-rotation <BOOK_SALT> <REPORTER> <ATTESTATION_64HEX>`, then `apply.sh <chainId> <rpc> rotation <BOOK_SALT>` | The book's `rotationDelay` |
| Safe (registry and router owner) | `safe-batch.sh <chainId> <rpc> transfer-ownership AgentRegistry <NEW>` (and `SubscriptionRouter`), then `accept-ownership` from the new Safe | None; two steps |
| Safe signers | Safe owner management in the Safe itself; the watcher reports `AddedOwner`, `RemovedOwner`, `ChangedThreshold` | Safe threshold |
| Relayer key | Section 4 | None |
| Enclave operator token | Restart the enclave with a new `ENCLAVE_OPERATOR_TOKEN_SHA256` (`app/src/enclave/config.ts`); the old token stops working | None |

## 7. Owner exit guidance

Send owners these steps as they are; they need no website, relayer or enclave of ours (`app/scripts/exit/README.md`):

1. See the strategy accounts: `/bin/bash app/scripts/exit/derive.sh --index 0 --count 3`.
2. Dry run: `/bin/bash app/scripts/exit/exit.sh --chain 99901 --rpc <public rpc> --to <your wallet> --venues`.
3. Send from your own wallet: add `--execute --self-submit --wallet ledger`.
4. Run it again until it prints "nothing left".
5. If Elysium will not take the transactions for hours: `/bin/bash app/scripts/exit/exit.sh --forced-inclusion` prints
   the route through the HyperEVM delayed inbox (about 24 hours; SECURITY.md has the same steps).

Vault funds arrive on Elysium; Hyperliquid funds arrive on Arbitrum. The bridge from Elysium back to HyperEVM takes
about 24 hours.

## 8. Communicate

- First notice within the hour, in plain words: what is affected, what is paused, that exits stay open, and the exit
  steps above. Say only what can be checked on chain; give no time for a reopen until `status.sh` shows a queued eta.
- Update when a lever changes, quoting the transaction and the ledger row.
- After it is closed: a short public note (cause, transactions, what changed) and a CHANGELOG.md entry; publish the
  advisory once owners are safe.

## 9. Recover and review

1. Confirm with `status.sh`, `check-deploy.sh` and `ledger.sh open` that what is closed is meant to be.
2. Add a regression test for the cause and a row in [INVARIANTS.md](INVARIANTS.md) if a property was broken.
3. Record the review in [AUDITS.md](AUDITS.md).

## Contacts

Security reports: GitHub private vulnerability reporting on this repository (SECURITY.md). Who signs each step:
RUNBOOK-TIMELOCK.md section 1.
