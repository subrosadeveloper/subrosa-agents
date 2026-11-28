# Enclave tests

## The admission model

`admission-model.test.ts` runs seeded owners, strangers, funded strangers, the operator and the clock against the
real API and checks six properties after every step (`admission-model.ts`):

| | Property |
|---|---|
| P1 | An owner's brake and status answer 2xx on the first try, wait on nothing and seal at most once |
| P2 | Work per request is inside the table (recoveries, derivations, seals, venue calls, loop iterations), and per minute |
| P3 | State is bounded by seats; a party no venue accepted grows nothing, sealed or in memory |
| P4 | A malformed body is refused and changes nothing |
| P5 | No agent is activated twice and no replayed request is answered 2xx, across restarts too |
| P6 | An owner's answers are those of a run in which nobody else acted |

It runs by default (`bun test`: 20 seeds x 2,000 steps; `.github/scripts/ci-local.sh`: 200 x 2,000). A failure prints the
seed and the steps; replay it with `ADMISSION_MODEL_SEED=<n> ADMISSION_MODEL_STEPS=<n>`. `ADMISSION_MODEL=off`
skips it. What the same properties found on the contract before seats is in `admission-model.baseline.md`.

Three stated exceptions, each checked rather than assumed:

- One `401 stale_ts` and a retry is allowed for a client's first request after a restart, and around a clock step
  back by the operator (while it is in effect, and for the first request after it). Anywhere else it is a refusal.
- A master with no seat that is answered 429 on the two agents routes is checked against the API's own counters:
  the newcomer bucket or the relay bucket must really be spent. Its later answers are then not compared in P6
  (pressure on newcomers from the global buckets is a stated limit, not a property).
- A newcomer's own activation that was refused the first time may be accepted when it is sent again (a fresh
  attempt). The model then gives that master its seat.

The model never ticks the runner. The runner's two records per master (core and book) are covered in
`seats.test.ts`.

## Old tests and what covers them now

These files tested mechanisms that no longer exist (the slow lane, tiers, key slots, sweeps, the `Windows` tables,
the used set, pending requests). Each was replaced by the property and the scripted test named here, not dropped.

| Removed file | What it claimed | Covered by |
|---|---|---|
| `auth.test.ts` (R9) | Unsigned, expired, replayed or wrong-master requests get 401 and change nothing | P5, P4; `admission.test.ts`: "replay: a request is accepted once", "the window is 60 s either side", "a master with no seat gets 401 on every other route" |
| `api-bounds.test.ts` (RC3) | Bounded masters and agents per signer and per IP; bounded relay; body size | P2, P3; `admission.test.ts`: "the newcomer bucket", "the relay bucket bounds approvals", "a malformed body never reaches a store" (413) |
| `q3-ev1-ev3.test.ts` (EV-1, EV-3) | Junk signatures naming a live master run bounded recoveries; only canonical signatures | P2 `recoveries:owner` (none at all); `admission.test.ts`: "an owner's request runs no recovery", "replay" (the key is the MAC tag) |
| `r1-brake-flood.test.ts` (R1) | A flood of unsigned brake bodies cannot hold the owner's brake | P1, P6; model prefix `many-sources`; `admission.test.ts`: "an owner's request runs no recovery ... a junk flood" |
| `r4-request-mac.test.ts` (R1v, todo 25) | Junk from the owner's own source cannot push its brake out | P1, P6; `admission.test.ts`: the same test, and "the seat's own buckets" (the brake is never counted) |
| `ev1r-keyed-fail-budget.test.ts` (EV-1r) | A keyed master cannot skip the failure budgets | P2 (an owner's request costs no recovery; there is no failure budget); model prefix `keyed-junk` |
| `ev1r-tiers-many-masters.test.ts` (EV-1r tiers) | Many keyed masters cannot multiply the budget | P2 `minute-budget`; model prefix `keyed-junk`; `seats.test.ts` for the per-seat limits |
| `ev1s-isolation-displace.test.ts` (EV-1s) | A key holder with many masters cannot delay another owner | P6 `owner-displaced`, P1; `admission.test.ts`: "the seat's own buckets" (another seat is untouched) |
| `ev1t-slots-live-agent.test.ts` (EV-1t, EV-5) | Agentless masters cannot fill or hold key slots; a keyed master's requests are bounded | P3 `stranger-grew-state`, P6 `newcomer-displaced`; model prefixes `fill-and-hold`, `approved-fill`; `admission.test.ts`: "asking for an agent key stores nothing", "the seat's own buckets" |
| `ind7-index-bounded.test.ts` (IND7-1) | Vault writes are O(change); rate windows never evict a live limit | P2 `sealed:*`, P3 `blob-count`, `blob-over-cap`; model prefix `ask-twice`; `seats.test.ts`: "a seat ... seals well under its 1,024-byte cap", "what an owner changes is one small record" |
| `ind8-retired-sweep-bounded.test.ts` (IND8-1) | The retired sweep is bounded | There is no sweep. `seats.test.ts`: "a run visits at most 256 seats from a saved cursor" |
| (retired with Arcus in the Elysium port) IND9-1 | An unknown or oversized field (the old `accountIndex`) is refused and nothing is stored | P4; model prefix `huge-field`; `schema.test.ts`; `records.test.ts`; `admission.test.ts`: "a malformed body never reaches a store"; `seats.test.ts`: "a field the schema would refuse cannot be written" |
| `r3-preauth-bound.test.ts` (r3-enclave-01) | Work before signature recovery is bounded per IP, /48 and overall | P2 `minute-budget`, `recoveries:*-refused`; `admission.test.ts`: "the newcomer bucket" (no bound is keyed by IP any more) |
| `r2-client-identity.test.ts` (r2-enclave-04) | Strangers behind the owner's gateway address cannot block the owner | P6, P1; model prefix `many-sources` (no per-source structure exists) |
| `r2-relay-renewal.test.ts` (r2-enclave-02) | Strangers filling the relay bucket cannot stop a renewal; a failed renewal keeps the old agent | P6; `admission.test.ts`: "a renewal replaces the agent only after the venue accepted it" |
| `r2-reduce-only.test.ts` (r2-enclave-01) | Reduce-only from a key with no agent keeps no state | P3; `admission.test.ts`: "a master with no seat gets 401 on every other route" |
| `fresh-agent.test.ts` (R2) | A fresh key per (master, venue); an address is never issued twice, across restarts | P5 `activated-twice`; `seats.test.ts`: "an agent key is a function of (root, master, venue, t)", "an agent only moves forward in time"; `admission.test.ts`: "a ticket is refused when forged, expired, for another master or already used" |

Changed, not removed: `status-keys.test.ts` (there is no "pending" key state: a master with no seat lists nothing),
`r2-tg-link.test.ts` (a master with no seat gets 401, not 409), `reporter-separate.test.ts` (the used set is gone;
the reporter is on its own derivation path), `exit-independent.test.ts` (the enclave side of a revoke is an agent
that is no longer valid; there is no key blob to forget), `expiry.test.ts`, `no-region-gate.test.ts` (D67: was the region gate; now asserts there is none) and
`keys-never-leave.test.ts` (the new request shapes; the derived keys, the root and the request keys are in the leak
scan). `helpers.ts` seats a master directly for the runner tests (`seat`, and the two-step `pendingAgent` /
`activateAgent` kept for the older fixtures).

Not run by `bun test`: `sim-smoke.ts`, the dstack simulator script (`app/scripts/enclave/smoke.sh`). It speaks the seat
contract as a master with no seat: no venue is contacted on the simulator, so it checks the two agents calls, the
401 on every other route, and that a ticket from before a restart is still the enclave's own.

P6 exemption: only a subject with no seat is exempt, and the mark is cleared when it gets one (`p6Exempt`, with a
self-test); an owner is always compared.

The model's client clock: a client's timestamps never repeat under one epoch, and it takes its time from the enclave
again only when a `401 stale_ts` names a new epoch. Before, the model's client stepped its own clock back whenever it
was 30 s ahead, under the same epoch, and so could send the bytes of a request the enclave had already accepted; the
refusal of that copy (a replay, rightly 401) showed up as P6 `owner-displaced` (seed 1019, step 1362). A run now fails
itself (`harness-sent-a-replay-as-authentic`) if its own client ever does that. `ADMISSION_MODEL_SEED_FROM` picks the
first seed of a run, for checks on fresh seeds.

