# Subrosa: Audit (rescore 12)

**Repo:** private dev repo · **Commit:** `073edb8` (2026-11-25) · **Mode:** rescore (no new hunting beyond the lines changed since `d08c277`) · **Rubric:** v2
**Grader of record:** this report's author, the one grader of rescore 12. No second grader ran in this round.
**Previous runs:** full 6.9 on `e412d55` (2026-11-12); rescores reconciled to 8.8 and 8.9 through rescore 10; rescore 11 on `d08c277` 8.9 (ADM-2 partially fixed).
Nothing is deployed on mainnet. The testnet 46630 read-only check was not repeated in this run (no chain access in
this round); the check of 2026-11-24 (rescore 10, 27 of 27) stands and no contract or deploy file changed since.
No point rests on a GitHub CI run: none has happened. Public copy sha: none yet. The image digest pin is taken as
the owner reported it and earns no point.

## Verdict

**Grade: 9.2 / 10.** Weighted 9.230; no cap binds. **Change from rescore 11: +0.3.**

Three commits since rescore 11: `6435f8a` (a seated master's keyless request on the two agents routes takes the
stranger's whole path), `c2a3ce3` (image re-pin), `073edb8` (the admission model charges such a request the
newcomer row).

- **ADM-2 (Medium): fixed.** All three rescore-11 exploits fail. 1,152 further keyless probes in 96 shapes (both
  routes, allowed and blocked region, schema-refused and schema-valid bodies, made-up, malformed and genuine foreign
  tickets, no headers, foreign and real third-party signatures, bad MAC, MAC plus signature, far-future timestamp)
  gave one value per shape across seated and unseated addresses for status, body, response headers, recoveries,
  derivations and venue posts. The bucket refuses both kinds after the same 33 requests.
- **The owner path is unchanged.** A MAC owner asks and activates as before. The master's own wallet signature
  without the MAC gets 401 on both routes, even with a genuine unused ticket, a genuine approval signature and a
  new request key: no venue post, the seat object and its key are untouched. Forged requests naming a seat do not
  spend that seat's own buckets.
- **The model's table change is honest.** A forged request naming a seat on the agents routes can now cost one
  recovery; the model moves it to the newcomer row, whose work is paid from the newcomer units it takes first. The
  row is a ceiling, the units are the same 2 and 3, and no owner-row bound was loosened (`admission-model.ts:559-563`).
- **SECURITY.md risk 11** now describes the fix as built; accurate.

Open: 0 Critical, 0 High, 0 Medium, 0 Low. Accepted: 1 Medium (ADM-1), 4 Lows. The GO bar of 9.0 is met on this
ledger. **Condition:** the grade counts the testnet check of 2026-11-24 as current; run `check-deploy.sh` read-only
once on `073edb8` before relying on it at the release gate. The 30-day window on the full run closes 2026-12-12.

| Cat | Score | Weight | Points | Change |
|---|---|---|---|---|
| A contracts | 10.0 | 0.35 | 3.500 | 0 |
| B off-chain | 9.2 | 0.15 | 1.380 | +1.2 |
| C tests | 9.0 | 0.15 | 1.350 | 0 |
| D deploy/ops | 9.0 | 0.10 | 0.900 | 0 |
| E supply chain | 10.0 | 0.05 | 0.500 | 0 |
| F CI | 7.5 | 0.10 | 0.750 | 0 |
| G docs/disclosure | 8.5 | 0.10 | 0.850 | 0 |
| **Total** | | | **9.230 -> 9.2** | +0.18 weighted |

## ADM-2, re-checked on `073edb8`

The change (`app/src/enclave/api.ts:234-253, 289, 307`): when a seat exists and the owner check answers "no" on an
agents route, admission takes the newcomer units, sets `keyless`, hands the handler `seat: null` and class
"newcomer", and calls `next()`. The region gate, the ticket checks and `signedByMaster` then run as for a stranger;
the request ends 401 exactly where a stranger's valid signature would continue (`|| a.keyless`), before
`approvalFor`, the relay bucket, `seats.reserve` or the venue.

| Attempt | Result |
|---|---|
| `zz-rescore11-seat-oracle-residual` exploits 1 to 3 | fail: 12 of 24, 12 of 24, recoveries 1 and 1. Control passes |
| 96 keyless shapes x 12 addresses (`zz-rescore12-keyless-path`, test 1) | one answer per shape, headers and work counts included |
| Bucket units (test 2) | seated 33, stranger 33 answered before the first 429 |
| Master's wallet signature, no MAC, genuine ticket and new reqKey (test 3) | 401, 0 venue posts, seat unchanged; control: the same ticket through the MAC path activates |
| 300 forged requests at one seat, then the owner asks (test 4) | owner answered 200 |

Why no keyless caller can reach the one point where the two kinds differ: it lies behind a valid signature by the
master's own key over this request. Someone holding that is the master, who knows whether the address has a seat.

Lead, no deduction: with well-formed MAC headers a seated address costs one SHA-256 of the body (at most 8 KB) and
one HMAC that an unseated address does not, some microseconds on a request that also takes a recovery when a
signature header is sent. Not shown measurable over a network; a test that would raise it is a remote timing run
that separates the two kinds within the 50 requests a second the bucket allows.

Also read: the master who lost the request key but holds the wallet key is refused on the agents routes for a
seated address. That was so before this change (401 in admission) and it is not an exit: exits do not pass these
routes. A captured signed newcomer request replayed after the seat exists is 401 where it was 200 before; whoever
captured it already saw the onboarding.

## Verified this run

| Item | Result |
|---|---|
| App tests (worktree merged to `073edb8`, `bun test` in `app/`) | 690 pass, 10 skip, 0 fail (152 files) |
| Old PoC | `zz-rescore11-seat-oracle-residual`: 3 exploits fail, control passes |
| Attempts | `zz-rescore12-keyless-path`: 4 pass (all held) |
| Reported by the owner at `073edb8`, not repeated here | `ci-local.sh` 16 of 16; model seeds 9000 to 9099, 0 violations; image digest matches the pin |
| Coverage, invariants, mutation | reused: 13 changed lines in `api.ts`, every branch run by `seat-oracle.test.ts`; contracts, sdk and lockfiles unchanged |
| CI on GitHub | never run; no point awarded |
| Live check | mainnet: not deployed. Testnet: not repeated (see Verdict, condition) |

## Score

| Cat | Score | Why |
|---|---|---|
| A | 10.0 | no open contract finding; no contract file changed |
| B | 9.2 | 10 - 0.4 (ADM-1 accepted Medium) - 4 x 0.1 (EV-1u, R2r, EV-4, FS-2 accepted Lows). ADM-2 and ADM-3 fixed: 0 |
| C | 9.0 | unchanged: symbolic 0, CI on push 0 |
| D | 9.0 | unchanged: monitoring 0 |
| E | 10.0 | unchanged |
| F | 7.5 | unchanged: no GitHub run yet |
| G | 8.5 | unchanged: doc comments 0, scope and tag 0 |

Arithmetic: 0.35x10.0 + 0.15x9.2 + 0.15x9.0 + 0.10x9.0 + 0.05x10.0 + 0.10x7.5 + 0.10x8.5
= 3.500 + 1.380 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.230, rounded down to **9.2**.

Caps checked: open Critical, High, Medium: none. Leaked secrets: none; tests pass; nothing live on mainnet (testnet
last checked 2026-11-24, no contract change since); stateful invariants present; rescore-mode cap does not bind: a
full run is on record within 30 days (`e412d55`, 2026-11-12; lapses 2026-12-12).

## Path to 9/10 (reached; what is left)
| # | Item | Effort | Points | Projected |
|---|---|---|---|---|
| 1 | Monitoring: watcher reads `relayer_runway_low` and `relayer_balance_wei`, with a test; real contacts (or named roles and channel) in the runbook | S | +0.10 | 9.330 -> 9.3 |
| 2 | Signed tag on the audited commit | S | +0.05 | 9.380 -> 9.3 |
| 3 | Public copy with a first green CI run (F 2.5, C 0.5) | M | +0.325 | 9.705 -> 9.7 |
| 4 | Doc comments on every external function | M | +0.10 | 9.805 -> 9.8 |

Before the release gate, for no points: `check-deploy.sh` read-only on `073edb8`; a fresh full or quick run if the
gate falls after 2026-12-12; record the arcus all-subaccounts answer as a fixture.

Later: ADM-1 fixed by a newcomer cost instead of accepted (+0.06); Halmos on the core maths (+0.075); the
venue-approval read for the reaper, FS-2, EV-4, R2r fixed instead of accepted (+0.015 each); give the relay token
back on `at_capacity`.

An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.

---

## Previous report (rescore 11)


**Repo:** private dev repo · **Commit:** `d08c277` (2026-11-25) · **Mode:** rescore (no new hunting beyond the lines changed since `737a2cd`) · **Rubric:** v2
**Grader of record:** this report's author, the one grader of rescore 11. No second grader ran in this round.
**Previous runs:** full 6.9 on `e412d55` (2026-11-12); rescores reconciled to 8.8 and 8.9 through rescore 9; rescore 10 on `737a2cd` 8.9 (ADM-2).
Nothing is deployed on mainnet. The testnet 46630 read-only check was not repeated in this run (no chain access in
this round); the check of 2026-11-24 stands and no contract or deploy file changed between `737a2cd` and `d08c277`.
No point rests on a GitHub CI run: none has happened. Public copy sha: none yet. The enclave image digest pin is
taken as the owner reported it (two no-cache builds match) and earns no new point.

## Verdict

**Grade: 8.9 / 10.** Weighted 9.050; the open-Medium cap binds (ADM-2, partially fixed). **Change from rescore 10: 0** (weighted +0.045).

Two commits since rescore 10: `2f054be` (the ADM-2 and ADM-3 fixes, two regression tests, SECURITY.md risk 11) and
`d08c277` (the image re-pin).

- **ADM-3 (Low): fixed.** The arcus confirmer now counts only the venue's positive `createApiKey` answer, for the
  key, owner and subaccount scope that were asked for. The rescore-10 PoC fails; the recorded live answer still
  confirms.
- **ADM-1 (Medium): accepted, wording now accurate.** SECURITY.md risk 11 says no key and no signature is needed
  and gives the rate; checked against `limits.ts`.
- **ADM-2 (Medium): still open.** The fix closed the probe the rescore-10 PoC used (a body the schema refuses: now
  400 for both kinds of address), but a seated master's keyless request is still answered inside admission and never
  reaches the region gate or the handler, and a stranger's does. One unsigned `/agents/active` request with a
  schema-valid body and a made-up ticket is 400 `bad_ticket` for a stranger and 401 for a seated master: 24 of 24
  addresses classified, same cost as before (3 units). The rescore-10 Path item and dev prompt named this shape
  ("bad bodies and the region gate included", "go on as for a master with no seat"); the fix parses the body and
  stops there. SECURITY.md now states ADM-2 as fixed ("a well-formed body is 401 for both"), which is not true.

Single most important fix: on the two agents routes, a seated master's request that fails the owner check must run
the same code a stranger's runs (region gate, ticket check, signature check), never a shortcut of it.

**Round cap.** Far past `MAX_FIX_ROUNDS=3`. Open: 0 Critical, 0 High, 1 Medium (ADM-2), 0 Low; accepted: 1 Medium,
4 Lows. One more small fix round or accepting ADM-2 in SECURITY.md (with a true statement of what leaks) is the
owner's call; accepted, ADM-2 deducts 0.4 and the cap lifts (weighted 9.170, grade 9.1). The GO bar stays 9.0.

| Cat | Score | Weight | Points | Change |
|---|---|---|---|---|
| A contracts | 10.0 | 0.35 | 3.500 | 0 |
| B off-chain | 8.0 | 0.15 | 1.200 | +0.3 |
| C tests | 9.0 | 0.15 | 1.350 | 0 |
| D deploy/ops | 9.0 | 0.10 | 0.900 | 0 |
| E supply chain | 10.0 | 0.05 | 0.500 | 0 |
| F CI | 7.5 | 0.10 | 0.750 | 0 |
| G docs/disclosure | 8.5 | 0.10 | 0.850 | 0 |
| **Total** | | | **9.050 -> cap 8.9** | +0.045 weighted |

## The rescore-10 findings, re-checked on `d08c277`

| Finding | Was | Now | Evidence |
|---|---|---|---|
| ADM-2 seat oracle on the agents routes | open Medium | **open Medium (partially fixed)** | `zz-rescore10-seat-oracle.test.ts` exploit now fails (12 of 24: every `{}` is 400). `zz-rescore11-seat-oracle-residual.test.ts`: 3 exploits and 1 control pass |
| ADM-1 newcomer bucket spent by unsigned junk | accepted Medium | accepted Medium | SECURITY.md risk 11 rewritten; accurate (below) |
| ADM-3 arcus confirm on an empty 200 | open Low | **fixed** | `zz-rescore10-arcus-confirm-200.test.ts` exploit fails; `app/test/enclave/arcus-confirm.test.ts` 3 pass |

### ADM-2. Medium (open, partially fixed): a schema-valid keyless request still says whether an address has a seat
- id: offchain|app/src/enclave/api.ts|seat-membership-oracle
- location: `app/src/enclave/api.ts:235-248` (admission, the `a === "no"` branch) against `:291` and `:300-309` (the handlers) and the `regionMiddleware("agents", ...)` mounted on both routes
- path:
  1. Anyone sends an unsigned `POST /v1/masters/<addr>/agents/active` with `{"ticket":"x","signature":"0x11..(65 bytes)","reqKey":"0x22..(32 bytes)"}`. No key, no signature header.
  2. Seated address: `ownerAuth` answers "no" (`:235`), 3 units are taken (`:240`), the body passes the schema (`:243-245`), and admission returns **401** (`:247`). The region gate and the handler never run.
  3. Unseated address: 3 units are taken (`:251`), the body passes the schema (`:253`), the region gate passes, the handler reads the ticket first (`:300-301`) and answers **400 `bad_ticket`** before any signature is looked at.
  4. From a blocked region, with a schema-valid body on either route: unseated **403** (region gate), seated **401**.
  5. On `/agents` with a well-formed `x-subrosa-sig` that is not the master's: both 401, but only the unseated address costs an ECDSA recovery (`signedByMaster`, `:262-268`, called at `:291`); the seated one costs one HMAC. Same answer, different work.
- trigger: anyone, any time, no state needed for step 3; a blocked-region address for step 4
- impact: as in rescore 10. A venue account is public; the enclave randomises what it posts so that nothing public tags an account as one of its masters. This answer is that tag, at 3 units of the shared newcomer bucket a probe (2,000 addresses a minute). No funds, no keys.
- evidence: `.audit-grade/pocs/zz-rescore11-seat-oracle-residual.test.ts`, production limits, mocks only: exploit 1 `24 of 24 classified by one unsigned request each`; exploit 2 `24 of 24` on both routes from a blocked region; exploit 3 `recoveries: seated 0, stranger 1`. Control: the four schema-refused bodies give one 400 answer for all 24 addresses on both routes (the part that was fixed). 4 pass.
- why the repo's test misses it: `app/test/enclave/seat-oracle.test.ts` sends nine bodies; none is schema-valid for `/agents/active`, none comes from a blocked region, and it compares answers only.
- fix: in the `a === "no"` branch on the agents routes do not answer at all: take the units, then continue as class "newcomer" with `seat: null` semantics for this request (parse, `next()` into the region gate and the handler, where the ticket checks and `signedByMaster` run and refuse). Guard the one place that could then admit: a newcomer request for an address that has a seat must end 401 where a stranger's failed signature ends 401, and must do the same recovery first. Smallest version: set a flag on `Admitted` (`keyless: true`) and have both handlers take the newcomer branch with it, replacing the final success with 401.
- regression test: extend `seat-oracle.test.ts` with a schema-valid `/agents/active` body (made-up ticket, expired ticket, a real ticket for another master), a blocked region on both routes, and a recovery count through the `recover` dependency; the answer set and the recovery count must be one value across seated and unseated addresses.

### ADM-3. Low (fixed)
`httpConfirmer` (`app/src/enclave/api.ts:500-511`) now requires a 2xx JSON object with no `success:false` and no
`error`, whose `apiKey` equals the requested public key, whose `address` equals the master, and whose scope matches
(`accountIndex` equal, or `allSubaccounts: true` when 255 was asked). Tried and refused: empty body, HTML, `{}`,
`null`, `[]`, `{"success":true}`, a message-only object, another key, another owner, another subaccount, a wider
scope than asked, 500. The recorded live testnet answer (`test/fixtures/arcus/key-cannot-withdraw.json`, 200,
checksummed address, bare-hex key, `accountIndex: 1`, `allSubaccounts: false`) confirms, as do its lower-case and
`0x`-prefixed forms and 202. A refusal answers 502 and writes no seat; it gates new approvals only, never an exit.
Lead, no deduction: the all-subaccounts answer shape (`allSubaccounts: true` with index 255) is not on record from
the venue; if the live shape differs the confirmer refuses (fails closed) until a fixture is recorded.

### ADM-1. Medium (accepted): SECURITY.md wording checked
Risk 11 now reads: the bucket is paid before the body is parsed or a signature is read; no key and no signature is
needed; about 50 requests a second, even empty ones, turn every other new master away while they are sent; owners
are not affected. Against the code: units are taken at `api.ts:240` and `:251` before `parseBody`;
`newcomerUnitsPerMin` 6,000 and `newcomerBurst` 100 (`limits.ts:77-78`) with `/agents` at 2 units (`limits.ts:88`)
is 100 units a second, 50 `/agents` requests a second (34 on `/agents/active`); 30 venue approvals a minute is
`relaysPerMin` (`limits.ts:79`); owners with a valid MAC never reach the bucket. Accurate. The reason given
(checking the signature first would cost a recovery a request) is a reason. Stays accepted, 0.4.

**Not accurate, same paragraph:** the next bullet says a caller with no key gets "the same answers ... a
well-formed body is 401 for both ... (rescore 10, ADM-2, fixed)". See ADM-2 above. Correct it with the fix, or
replace it with a true accepted-risk statement.

## Verified this run

| Item | Result |
|---|---|
| App tests (worktree merged to `d08c277`, `bun test` in `app/`) | 689 pass, 10 skip, 0 fail (152 files) |
| Old PoCs | `zz-rescore10-seat-oracle`: exploit fails (fixed for that probe), control passes; `zz-rescore10-arcus-confirm-200`: exploit fails (fixed) |
| New PoC | `zz-rescore11-seat-oracle-residual`: 4 pass (3 exploits, 1 control) |
| Reported by the owner at `d08c277`, not repeated here | `ci-local.sh` 16 of 16; 100 fresh admission-model seeds, 0 violations; image digest matches the pin |
| Coverage, invariants, mutation | reused from rescore 10: the change is 19 lines in `api.ts`, both branches exercised by the two new test files; contracts, sdk and lockfiles unchanged |
| CI on GitHub | never run; no point awarded |
| Live check | mainnet: not deployed. Testnet: not repeated (see top) |

## Score

| Cat | Score | Why |
|---|---|---|
| A | 10.0 | no open contract finding; no contract file changed |
| B | 8.0 | 10 - 1.2 (ADM-2 open Medium) - 0.4 (ADM-1 accepted Medium) - 4 x 0.1 (EV-1u, R2r, EV-4, FS-2 accepted Lows). ADM-3 fixed: 0 |
| C | 9.0 | unchanged: tests pass 1.5; coverage 1.5; negative 1.0; fuzz 1.0; stateful invariants 2.0; mutation 1.0; fork/integration 1.0; symbolic 0; CI on push 0 |
| D | 9.0 | unchanged: monitoring 0 |
| E | 10.0 | unchanged: no manifest or lockfile changed |
| F | 7.5 | unchanged: no GitHub run yet |
| G | 8.5 | unchanged: doc comments 0, scope and tag 0. The untrue ADM-2 sentence in SECURITY.md is charged through the finding, not twice |

Arithmetic: 0.35x10.0 + 0.15x8.0 + 0.15x9.0 + 0.10x9.0 + 0.05x10.0 + 0.10x7.5 + 0.10x8.5
= 3.500 + 1.200 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.050, rounded down to 9.0, **capped at 8.9**.

Caps checked: open Critical, High: none. **Open Medium: ADM-2, cap 8.9, binds.** Leaked secrets: none; tests pass;
nothing live on mainnet; stateful invariants present; rescore-mode cap does not bind: a full run is on record
within 30 days (`e412d55`, 2026-11-12, 13 days; it lapses on 2026-12-12, after which a 9+ needs a new full or quick
run).

## Path to 9/10
| # | Item | Effort | Points | Projected |
|---|---|---|---|---|
| 1 | Finish ADM-2: a keyless request for a seated address runs the stranger's path end to end (region gate, ticket checks, one recovery), with the extended test; correct the SECURITY.md sentence | S | lifts the cap, +0.18 | 9.230 -> 9.2 |
| 2 | Monitoring: watcher reads `relayer_runway_low` and `relayer_balance_wei`, with a test; real contacts (or named roles and channel) in the runbook | S | +0.10 | 9.330 -> 9.3 |
| 3 | Signed tag on the audited commit | S | +0.05 | 9.380 -> 9.3 |
| 4 | Public copy with a first green CI run (F 2.5, C 0.5) | M | +0.325 | 9.705 -> 9.7 |

Alternative to item 1: accept ADM-2 in SECURITY.md with a true statement (which requests tell, at what cost) and a
reason: +0.12, cap lifts, 9.170 -> 9.1.

Later: ADM-1 fixed by a newcomer cost instead of accepted (+0.06); record the arcus all-subaccounts answer as a
fixture; give the relay token back on `at_capacity`; the venue-approval read for the reaper (+0.015); doc comments
(+0.10); Halmos on the core maths (+0.075); FS-2, EV-4, R2r fixed instead of accepted (+0.015 each).

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md (rescore 11), finding ADM-2, and run .audit-grade/pocs/zz-rescore11-seat-oracle-residual.test.ts
(copy into app/test/enclave/). In app/src/enclave/api.ts admission, on the two agents routes, when a seat exists and
the owner check answers "no": take the units, parse the body, then do NOT answer 401 there. Mark the request keyless
and call next(), so the region gate and the handler run exactly as for a master with no seat: /agents/active reads
the ticket first (bad_ticket, ticket_expired), then both routes run signedByMaster (one recovery when the header is
well formed) and answer 401. A keyless request must never reach approvalFor, the relay bucket, seats.reserve or the
venue: where a stranger's valid signature would continue, a keyless request for a seated address answers 401.
Extend app/test/enclave/seat-oracle.test.ts: schema-valid /agents/active bodies (made-up, expired and foreign
tickets), a blocked region on both routes, and a recovery count via the recover dependency; one answer and one count
across seated and unseated addresses. Fix the SECURITY.md risk 11 sentence to match. One signed commit, no AI names.
Mocks only; never sign or broadcast on chain. Re-pin the image, then run the audit grade in rescore mode.
```

An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.

---

## Previous report (rescore 10)


**Repo:** private dev repo · **Commit:** `737a2cd` (2026-11-24) · **Mode:** rescore, plus a hunt of the redesigned enclave area asked for by the owner · **Rubric:** v2
**Grader of record:** this report's author, the one grader of rescore 10. No second grader ran in this round; the grade below is the round's grade.
**Previous runs:** full 6.9 on `e412d55`; rescores reconciled to 8.8, 8.9, 8.9, 8.9, 8.9, 8.9, 8.9, 8.9; rescore 9 on `6ff4cc0` 8.9 (IND9-1).
Nothing is deployed on mainnet; testnet 46630 was checked read-only in this run with `check-deploy.sh` (27 of 27 items
match).
No point rests on a GitHub CI run: none has happened. Public copy sha: none yet. Not re-run here: the enclave image
build (`build.sh --check`); the digest pin is taken as the owner reported it and earns no new point.

## Verdict

**Grade: 8.9 / 10.** Weighted 9.005; the open-Medium cap binds (ADM-2, new). **Change from rescore 9: 0.**

Since rescore 9 the owner replaced the enclave's admission, key and vault-state code instead of patching it again
(seats, derived agent keys, tickets, one request MAC, one schema module, byte-capped record writers, and a seeded
model that checks six properties after every step). The redesign does what it set out to do: **every finding of
rounds 1 to 9 in this area is closed or reduced to a documented price**, and the mechanisms the old PoCs attacked
(slot table, slow lane, keyed tiers, pending and retired maps, rate-window tables, the used set) no longer exist.
State a stranger can create is zero bytes, an owner's request reads only its own seat, and the model ran
400,000 steps in this run without a violation.

Two things were found in the new code:

- **ADM-2 (Medium, open, caps the grade).** The single admission step answers a keyless request differently for a
  master with a seat (401, before the body is parsed) and one without (400, when the body is refused by the schema).
  One unsigned request therefore says whether a public venue account is one of this enclave's masters. The code
  comment and a test claim the opposite; the test only sends a well-formed body. It is an ordering slip in one
  function, not a limiter interaction of the kind rounds 4 to 9 kept producing.
- **ADM-1 (Medium, accepted).** 50 unsigned, empty requests a second keep every new master out for as long as they
  are sent. Owners are untouched. SECURITY.md accepted risk 11 states this as a design limit; its wording ("with
  valid signatures") understates it and should be corrected.

Single most important fix: make the two agents routes answer a keyless caller the same way whether or not the
address has a seat (a failed owner check falls through to the newcomer path's parse and signature check).

**Round cap (skill rule of 2026-11-21).** This project is far past `MAX_FIX_ROUNDS=3`; the owner's written decision
after rescore 9 was to redesign, and this is the first grade of the redesign. Grade now 8.9; open: 0 Critical,
0 High, 1 Medium (ADM-2), 1 Low (ADM-3); accepted: 1 Medium, 4 Lows. Whether to run one more fix round for ADM-2 (a
small change, estimated under an hour of work plus one rescore) or accept it in SECURITY.md is the owner's call; an
accepted ADM-2 would deduct 0.4 instead of 1.2 and lift the cap (9.1). The GO bar stays 9.0.

| Cat | Score | Weight | Points | Change |
|---|---|---|---|---|
| A contracts | 10.0 | 0.35 | 3.500 | 0 |
| B off-chain | 7.7 | 0.15 | 1.155 | -0.2 |
| C tests | 9.0 | 0.15 | 1.350 | 0 |
| D deploy/ops | 9.0 | 0.10 | 0.900 | 0 |
| E supply chain | 10.0 | 0.05 | 0.500 | 0 |
| F CI | 7.5 | 0.10 | 0.750 | 0 |
| G docs/disclosure | 8.5 | 0.10 | 0.850 | 0 |
| **Total** | | | **9.005 -> cap 8.9** | -0.03 weighted |

## Every prior finding, re-checked on `737a2cd`

A finding is `fixed` only where a regression test or a model property is named and passed in this run (app suite
684 pass; model 200 seeds x 2,000 steps in ci-local). Test names are from `app/test/enclave/` unless a path is given.

| ID | Sev | Status | Evidence |
|---|---|---|---|
| IND9-1 unchecked arcus `accountIndex` sealed before validation | Medium | **fixed** | Merged as `eb10a31`, then removed by construction: `schema.ts` `agents()` (integer 0 to 9, arcus only), ticket check `seats.ts:214-228`, record check `venueSeatOf`, writer cap `records.ts`. Tests: `schema.test.ts` "accountIndex: an integer 0 to 9, arcus only; 8 KB of junk is a 400"; `admission.test.ts` "a malformed body never reaches a store, a seal or a venue, on either path (IND9-1, P4)"; `records.test.ts` "8 KB of nested junk in any field cannot be written"; model P4 `malformed-stored`. Adapted PoC: `pocs/zz-rescore10-old-pocs-on-seats.test.ts` test 1 (8 bad indexes, both paths: 400, 0 seals) |
| EV-5r live master without a slot unbounded; rhc-spot activates unchecked | Low | **fixed** | "Live without a key" is not a state: the class is one lookup (`api.ts:233`) and a master with no seat gets 401 with no cryptography (`api.ts:244`). No venue activates without `confirm()` (`api.ts:321`); `main.ts` wires no rhc reader, so rhc-spot yields no seat. Tests: "a master with no seat gets 401 on every other route, with no recovery, no parse and nothing stored"; "rhc-spot cannot produce a seat until a chain read shows the vault policy names the agent"; "a venue that refuses leaves nothing behind (EV-5r)"; model P3 `live-without-venue`, P2 `live-master-unbounded`. Adapted PoC test 3: 3,000 signed brake requests, 0 recoveries (rescore 7: 3,000) |
| EV-1u every key slot can be held with one-time venue approvals | Low | **accepted** (was open) | The 1,536-slot table is gone. What is left is seat capacity (`seats.ts:232`, `api.ts:317`): 10,000 funded accounts fill it and new masters get 503; owners keep their seats. SECURITY.md accepted risk 11 states it with its price, the alerts and the missing "agent no longer approved" reaper rule. The old consequence (an honest newcomer's brake refused) is gone: a newcomer has no agent to brake. Tests: "the relay bucket bounds approvals ... and a full enclave answers 503 before anything is posted (D39)"; `seats.test.ts` "D38: only while the enclave is full, a seat whose venue accounts are dead is freed" |
| IND8-1 retired sweep quadratic | Medium | fixed | No `retired`, no `pending`, no sweep. The only walk is the reaper: `seats.ts:299-320`, 256 a run, 32 a batch. Test: `seats.test.ts` "a run visits at most 256 seats from a saved cursor and yields between batches" |
| IND7-1 vault index unbounded, re-sealed whole; windows evicted | Medium | fixed | No index, no `Windows`. One record per seat, capped. Tests: "asking for an agent key stores nothing, in memory or sealed, however often it is asked (EV-1t, IND7-1)"; `seats.bound.test.ts` "open() reads 10,000 seat records inside its budget"; model P3 `blob-count`, `blob-over-cap`, `stranger-grew-state` |
| EV-1t stranger fills and holds the keyed cap for free | Medium | fixed | No slot table; a key exists only inside a seat (`seats.ts:245`, one caller `api.ts:329`). Same test as above; `admission.test.ts` structure test "a seat is written in one place: after confirm()"; adapted PoC test 2 (1,536 free masters: 0 seals, 0 seats; next newcomer seated in 1.7 ms, brake 200 first try) |
| EV-1s shared keyed tiers displace owners | Medium | fixed | No shared tier on the owner path (`api.ts:189-204`; buckets are fields of `Seat`, `seats.ts:65-89`). Tests: "the seat's own buckets ..."; model P6 `owner-displaced`; adapted PoC test 4 (200 seats at full budget plus 3,000 junk requests naming the victim: brake and status 200, 0 recoveries) |
| EV-1r, R1v, R1, EV-1 (recoveries and lanes on a live master) | Medium | fixed | An owner is judged by one HMAC; there is no recovery to trigger and no lane. Tests: "an owner's request runs no recovery and no derivation, ever; a junk flood naming it costs one HMAC each and touches no counter (EV-1, EV-1r, R1)"; structure test (no `recover(` in the owner check); model P2 `recoveries:*`, P1 |
| EV-5 keyed agentless master unbounded | Low | fixed | "the seat's own buckets: 20 requests a minute, 6 state changes of them, 4 renewals a day (EV-5)" |
| EV-3 replay keyed on the signature string | Low | fixed | Owner replay is keyed on (ts, 32 bits of the MAC) after the MAC is verified; one encoding (`MAC_RE`, `api.ts:189-203`). Test: "replay: a request is accepted once; the ring's floor covers what the ring dropped" ; model P5 |
| ER-1, ER-2, FS-1 (Medium), ER-3, EV-2, R2, EVM-1 (Low) | | fixed | Files unchanged since rescore 9; their tests are in the 684-pass app run and the forge run |
| R2r, EV-4, FS-2 | Low | accepted | SECURITY.md items 8, 9, 10. EV-4 is slightly smaller (the key root is derived, not a file); FS-2: image re-pinned by digest in `app/compose.yaml` |

### The old PoCs

All eight files under `pocs/` from rounds 5 to 9 import or configure things that no longer exist
(`limits.keyedMastersMax`, `slowLaneMax`, `vault.pending`, `vault.sweep`, `Windows`), so none compiles on this commit.

| PoC | Still applies? | Why |
|---|---|---|
| `zz-rescore5-displace` (EV-1s) | No | No shared keyed tier, no slow lane: the owner path is `ownerAuth` and the seat's own buckets. Re-run as adapted test 4: holds |
| `zz-rescore6-capfill` (EV-1t) | No | No key slot to fill; `/agents` stores nothing (`api.ts:278-290`). Adapted test 2: holds |
| `zz-rescore7-slotbuy`, `zz-rescore8-slotbuy` (EV-1u) | In changed form | The slot cap is gone. Paid seats can still fill capacity; documented and accepted. The "newcomer's brake refused" half is gone |
| `zz-rescore7-ev5-rhcspot` (EV-5r) | No | rhc-spot confirms nothing without a chain reader (`api.ts:479-484`, `main.ts:52`). Adapted test 3: holds |
| `zz-ind7-windows-evict` (IND7-1) | No | `Windows` is deleted (`limits.ts` has four global numbers). Adapted test 2: 0 bytes of state |
| `zz-rescore8-retired-sweep` (IND8-1) | No | No retired map and no request-time sweep |
| `zz-rescore9-arcus-index-bloat` (IND9-1) | No | Schema, ticket, record check and writer cap. Adapted test 1: holds |

`pocs/zz-rescore10-old-pocs-on-seats.test.ts`: 4 pass (each asserts the old exploit condition is absent).

## New findings

### ADM-2. Medium (open): the agents routes tell anyone whether an address has a seat
- id: `offchain|app/src/enclave/api.ts|seat-membership-oracle`
- location: `app/src/enclave/api.ts:233-248` (the admission step)
- path:
  1. Anyone sends `POST /v1/masters/<address>/agents` (or `/agents/active`) with no key, no signature and the body `{}`.
  2. The address has a seat: `ownerAuth` returns "no" (no MAC), 2 units are taken, the answer is `401 unauthorized`
     (`api.ts:235-241`). The body is never parsed.
  3. The address has no seat: 2 units are taken (`:245`), the body is parsed (`:247`) and refused: `400 bad_venue` (`:248`).
  4. A second form needs no bad body: from a blocked region a well-formed request for an unseated address reaches
     the region gate (`:278`, 403), while a seated address is answered 401 before it (read, not run).
- trigger: anyone, any time, free. A probe costs 2 units of the shared newcomer bucket: 3,000 addresses a minute.
- impact: a venue account is public. The approval's name and validity are randomised so that nothing public marks an
  account as one of this enclave's masters (RC11, `app/test/venues/hyperliquid/approval.unlinkable.test.ts`). This
  answer is that mark: an observer can test every active account of a venue and list the ones run from here, then
  read their public fills as this product's strategies. No funds or keys are at risk and it does not link a wallet
  to a master. `api.ts:133-134` and `:237-238` say the answer "never says whether an address has a seat", and
  `admission.test.ts:291` asserts it, with a well-formed body only. The model has no property for it.
- evidence: `pocs/zz-rescore10-seat-oracle.test.ts`, 2 pass: exploit 24 of 24 addresses classified by one unsigned
  request each, on both routes; control (well-formed body) one identical answer for all 24.
- severity: data leak about users, unprivileged, normal state: Medium. Evidence that would raise it: a public claim
  that a master cannot be told to be a Subrosa account.
- fix: when a seated master's owner check answers "no" on the two agents routes, do not answer there: take the
  units and continue exactly as for a master with no seat (parse, region gate, signature check, which fails with
  401), with the one difference that nothing can be admitted. Smallest version: parse the body before the class
  split on those two routes and return the schema's 400 for both classes.
- regression test: extend "look the same on the agents routes" to every body `schema.test.ts` refuses and to a
  blocked region; add a model property (a keyless caller's answer is equal for a seated and an unseated address).

### ADM-1. Medium (accepted): unsigned junk keeps every new master out while it is sent
- id: `offchain|app/src/enclave/api.ts|newcomer-bucket-free-drain`
- location: `app/src/enclave/api.ts:243-245`; `app/src/enclave/limits.ts:75-84`
- path: the newcomer's units are taken from one global bucket (6,000 a minute, burst 100) before the body is parsed
  or a signature is read. 50 requests a second with an empty body and no header are each served (400) and hold the
  bucket at zero; every honest new master's signed `/agents` is answered 429.
- trigger: anyone, one sender, no key, no signature, free, for as long as it sends.
- impact: no new master can be seated. Owners are not affected (brake 120 of 120 during the flood), renewals and
  second venues run on the owner path, and exits never pass the enclave.
- evidence: `pocs/zz-rescore10-newcomer-flood.test.ts`, 2 pass: ten minutes of flood, 0 of 120 new masters answered,
  0 recoveries caused by the sender, 10 alert lines; control 120 of 120.
- accepted: SECURITY.md accepted risk 11, "What stays shared, by design": new masters share the global bucket, a
  spender turns them away, owners never read it, one alert a minute. The sentence says "with valid signatures";
  none is needed. Correct it, or the acceptance does not describe the risk.
- fix (if wanted instead of accepting): a cost on the newcomer path that a sender cannot pay for others, such as a
  client puzzle bound to the master and a fresh enclave value, checked before the bucket.

### ADM-3. Low (open): an arcus answer of 200 with no usable body counts as the venue's yes
- id: `offchain|app/src/enclave/api.ts|arcus-confirm-fail-open`
- location: `app/src/enclave/api.ts:494`
- path: `r.ok && j?.success !== false && !j?.error` is true when the body is not JSON (`j` is null), is `{}`, or is
  any JSON without those two fields. The seat is then written (`:329`) although no venue accepted the approval.
- trigger: a specific venue state (a maintenance page or proxy answer with status 200, or an answer shape the code
  does not know; the venue's success shape is not pinned by a test).
- impact: seats without a venue's acceptance while that state lasts, which is the one condition the capacity model
  rests on; the owner is told its agent is live when it is not.
- evidence: `pocs/zz-rescore10-arcus-confirm-200.test.ts`, 2 pass (five such bodies confirm; control: Hyperliquid refuses all of them). Same class as EV-2 (Low, fixed in round 1).
- fix: require the positive answer, as the Hyperliquid branch does (`status === "ok"`): the field arcus returns on
  success. Test: the five bodies in the PoC answer `ok: false`.

**Leads (no deduction):**
- Web client, `web/src/wiring/auth.ts:60`: `minTs` only rises. If the enclave's clock goes back by more than the
  window between two answers (operator or a time correction), the page stamps ahead of the window on every call
  until it is locked or reloaded; each try also moves the seat's generation (`api.ts:199`). Check: a vitest that
  feeds a `stale_ts` with a high `after`, then a lower enclave time, and expects the next call to pass.
- The relay token is taken before the capacity check (`api.ts:316-317`): at capacity each refused activation still
  spends one of the 30 a minute. Reserve first, or give the token back on 503.
- The reaper visits seats in insertion order, 256 a minute (`seats.ts:299`). A holder of many seats could move one
  small float ahead of the cursor instead of parking 10 USD in each. Depends on venue transfer rules; not verified.
- Arcus `createApiKey` on an unfunded account: SECURITY.md says a seat "needs a funded account". Not proven for
  arcus in the repo. Check on testnet; if it is free, capacity can be filled at no cost in 5.5 hours.
- A request already past admission when the reaper removes its seat can write a runner record for a master with
  no seat (`runner.ts:251,262`); it is removed at the next start. Check: reap between admission and `setMandate`.

### Tried against the new code and held
- Ticket: HMAC under a key derived from the root, never sealed; any change refused; bound to master, venue, `t`
  and `accountIndex`; lifetime checked from `t` (10 minutes back, 1 s ahead); a used `t` cannot return because a
  seat never leaves within the ticket lifetime of its newest `t` (`seats.ts:287`).
- Derived keys: `HMAC(root, label|master|venue|t)` with fixed-width or enumerated fields, so no two inputs share a
  string; one key per (master, venue, t); two arcus tickets at one `t` with different indexes cannot both activate
  (`ticket_used`).
- MAC string: newline-separated, every field single-valued (`MAC_RE` lowercase, `ts` re-printed from its number,
  epoch compared whole); the query string is outside the MAC but nothing reads it and a copy hits the ring.
- Replay ring, 32-bit tag: an entry is added only after the full MAC verified, so a stranger cannot add or collide
  one; the client's timestamps never repeat under an epoch, so two honest requests never share (ts, tag).
- Write-behind: one flush loop per master always writes the latest state; a failed seal rejects every waiter.
- Reaper: removal re-checks on the live object in the same turn; `busy`, a renewal during the venue read and a
  failed read all keep the seat. Capacity: reservation, venue call and admit cannot double-count one master
  (`activating`, `api.ts:315-327`); every refusal path releases.
- Schema: closed key sets, own-property reads, fixed error words; `HEAD`, odd paths and other methods answer 404.
- Funded stranger at `N_MAX`: can spend only its own seats' buckets; uncounted brake-on requests cost what a
  bad-MAC request costs anyone.

## Verified this run

| Item | Result |
|---|---|
| `bash scripts/ci-local.sh` (scratch worktree at `737a2cd`) | all 16 steps ok (forge, sdk, app, app-admission, tsc, web, slither, semgrep, sync, monitor, gitleaks) |
| Tests | app 684 pass, 10 skip, 0 fail (150 files); sdk 88 pass, 0 fail; forge 137 pass, 0 fail, 20 skipped; web, monitor and sync as ci-local steps |
| Admission model | 200 seeds x 2,000 steps (400,000 steps) in ci-local `app-admission`, 0 violations; 30 more fresh seeds (9000 to 9029) x 2,000 steps, 0 violations |
| Coverage (lines, in-scope) | app `src/` 4778/5002 = 95.52%; sdk `src/` 451/463 = 97.41%; contracts 521/537 reused (no contract file changed since `2978a25`); combined **5750/6002 = 95.8%** (`bun test --coverage --coverage-reporter=lcov`, `src/` files only). New files: `seats.ts` 211/212, `schema.ts` 82/83, `records.ts` 23/23, `api.ts` 335/338, `vault.ts` 60/60 |
| Invariants, mutation | contracts unchanged: 102,400 calls each and 79/80 killed stand |
| Static analysis, secrets | slither, semgrep and gitleaks steps of ci-local |
| CI on GitHub | never run; no point awarded |
| Live check | mainnet: not deployed. Testnet 46630: `check-deploy.sh` all 27 items match (read-only, this run) |

## Score

| Cat | Score | Why |
|---|---|---|
| A | 10.0 | no open contract finding; no contract file changed |
| B | 7.7 | 10 - 1.2 (ADM-2 open Medium) - 0.4 (ADM-1 accepted Medium) - 0.3 (ADM-3 open Low) - 4 x 0.1 (EV-1u, R2r, EV-4, FS-2 accepted Lows). IND9-1 and EV-5r fixed: 0 |
| C | 9.0 | tests pass 1.5; coverage 95.8% 1.5; negative 1.0; fuzz 1.0; stateful invariants 2.0; mutation 1.0; fork/integration 1.0; symbolic 0; CI on push 0 |
| D | 9.0 | unchanged: monitoring 0 (relayer balance not read by the watcher, placeholder contact; `scripts/monitor` unchanged) |
| E | 10.0 | unchanged: no manifest or lockfile changed between `6ff4cc0` and `737a2cd` |
| F | 7.5 | unchanged: CI builds and tests 0, static analysis in CI 0 (no GitHub run yet); the workflow gained the model step, every `uses:` still pinned |
| G | 8.5 | unchanged: doc comments 0, scope and tag 0 (no tag on `737a2cd`) |

Arithmetic: 0.35x10.0 + 0.15x7.7 + 0.15x9.0 + 0.10x9.0 + 0.05x10.0 + 0.10x7.5 + 0.10x8.5
= 3.500 + 1.155 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.005, rounded down to 9.0, **capped at 8.9**.

Caps checked: open Critical, High: none. **Open Medium: ADM-2, cap 8.9, binds.** Leaked secrets: none; tests pass;
testnet deployment checked in this run; stateful invariants present; full run on record within 30 days (`e412d55`,
2026-11-12).

## Path to 9/10
| # | Item | Effort | Points | Projected |
|---|---|---|---|---|
| 1 | Fix ADM-2: the agents routes answer a keyless caller the same for a seated and an unseated address (bad bodies and the region gate included), with the extended test and a model property | S | lifts the cap, +0.2 | 9.185 -> 9.1 |
| 2 | Monitoring: watcher reads `relayer_runway_low` and `relayer_balance_wei`, with a test; real contacts (or named roles and channel) in the runbook | S | +0.10 | 9.285 -> 9.2 |
| 3 | Fix ADM-3: arcus confirm requires the venue's positive answer; test with the PoC's five bodies | S | +0.045 | 9.330 -> 9.3 |
| 4 | Signed tag on the audited commit | S | +0.05 | 9.380 -> 9.3 |
| 5 | Public copy with a first green CI run (F 2.5, C 0.5) | M | +0.325 | 9.705 -> 9.7 |

With item 1, for no points: correct SECURITY.md risk 11 ("with valid signatures" is not needed to spend the
newcomer bucket), so ADM-1 stays accepted on an accurate statement; give the relay token back on `at_capacity`.

Later: ADM-1 fixed by a newcomer cost instead of accepted (+0.06); the venue-approval read for the reaper, which
closes the rest of EV-1u (+0.015); doc comments on every external function (+0.10); Halmos on the core maths
(+0.075); FS-2, EV-4, R2r fixed instead of accepted (+0.015 each).

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md (rescore 10), findings ADM-2 and ADM-3. 1) In app/src/enclave/api.ts admission: on the
two agents routes, when a seat exists and the owner check answers "no", take the units and go on as for a master
with no seat (parse the body, run the region gate, fail the signature check with 401), never admitting anything, so
that every keyless request gets the same answer for a seated and an unseated address. 2) Extend the admission test
"look the same on the agents routes" to every body schema.test.ts refuses and to a blocked region, and add a model
property for it. 3) In httpConfirmer, arcus: confirm only on the venue's positive answer; add a test with a 200
that is HTML, empty, {} and an unknown JSON shape. 4) In SECURITY.md risk 11, say that the newcomer bucket can be
spent without any signature. 5) Give the relay token back when seats.reserve answers false. One signed commit each,
no AI names. Tests run on mocks only; never sign or broadcast on chain. Then run the audit grade in rescore mode.
```

An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.

---

## Previous report (rescore 9)


**Repo:** private dev repo · **Commit:** `6ff4cc0` (2026-11-12) · **Mode:** rescore · **Rubric:** v2
**Previous runs:** full 6.9 on `e412d55`; rescores reconciled to 8.8, 8.9, 8.9, 8.9, 8.9, 8.9, 8.9; rescore 8 on `2978a25` 8.9 (IND8-1).
Nothing is deployed on mainnet; testnet 46630 was checked read-only in this run with `check-deploy.sh` (27 of 27 items
match). No point rests on a GitHub CI run: none has happened. Public copy sha: none yet.

## Verdict

**Grade: 8.9 / 10.** Weighted 9.035; the open-Medium cap binds (IND9-1). **Change from rescore 8: 0.**

IND8-1 is fixed and its fix brought no new finding: the retired sweep is bounded and O(1) per entry, the four
front-prunes are correct, and the Complexity audit table matches the code on every walk it lists. The table lists
loops, though, and the new Medium is a size, not a loop. `POST /agents` for the `arcus` venue hands the body's
`accountIndex` to the vault before anything checks it. The vault stores it in the pending record and seals it; only
then is it rejected (the caller gets 500). A pending record is then as large as the body allows (8 KB) and costs
**203 KB of heap** instead of 3 KB. 12,000 free masters (one day at the new-master limit) hold **2.3 GB**; the
documented worst case for all pending requests is 60 MB. This line has been in `api.ts` since the first enclave
commit (`4de526e`); every earlier run of this audit missed it, this one's predecessors included.
Single most important fix: check `accountIndex` before the vault call (one line in `api.ts`, one in `vault.ts`).

This run did not have a separate independent check (Step 9). The grade is capped, so a check could only lower it.

| Cat | Score | Weight | Points | Change |
|---|---|---|---|---|
| A contracts | 10.0 | 0.35 | 3.500 | 0 |
| B off-chain | 7.9 | 0.15 | 1.185 | 0 |
| C tests | 9.0 | 0.15 | 1.350 | 0 |
| D deploy/ops | 9.0 | 0.10 | 0.900 | 0 |
| E supply chain | 10.0 | 0.05 | 0.500 | 0 |
| F CI | 7.5 | 0.10 | 0.750 | 0 |
| G docs/disclosure | 8.5 | 0.10 | 0.850 | 0 |
| **Total** | | | **9.035 -> cap 8.9** | |

## Findings

| ID | Sev | Status | Evidence on `6ff4cc0` |
|---|---|---|---|
| IND8-1 One sweep after P replaced requests costs P x P with the thread blocked | Medium | **fixed** | regression tests in `app/test/enclave/ind8-retired-sweep-bounded.test.ts` (5 pass, in the 705-pass app run): "IND8-1: after 12,000 replaced requests the next /agents (anyone's) is quick and removes a bounded number" (0.8 ms, was 21 s) and "IND8-1 at the vault: one sweep costs the same at 6,000 and 24,000 replaced requests; the timer drains in batches". The rescore-8 PoC now fails its exploit assertion (first `/agents` 1 ms, expected over 1,000 ms; vault sweep 1 ms at 6,000, 12,000 and 24,000). Code: `vault.ts:223-227` (loop stops at `max`), `:249-251` (`softDrop` is one lookup in `carried`), `:147-159` (`carried` written only by `pendSet`/`pendDel`) |
| IND9-1 An unchecked `accountIndex` makes every pending arcus record body-sized: 2.3 GB of heap from one day of free masters | Medium | **open (new; in the code since `4de526e`, not from the IND8-1 fix)** | below; `pocs/zz-rescore9-arcus-index-bloat.test.ts` (2 pass) |
| EV-1u Every key slot can be held with venue approvals accepted once | Low | open | `pocs/zz-rescore8-slotbuy.test.ts` (4 pass, unchanged): newcomer not keyed, 1 alert, brake 429 x5 under both floods; controls keyed, 200 x5. Not in SECURITY.md |
| EV-5r No window on valid signatures for a live master without a slot | Low | open | `pocs/zz-rescore7-ev5-rhcspot.test.ts` passes unchanged. SECURITY.md item 11 now says `rhc-spot` approves at no cost and must stay off on a public enclave, with the reason; it does not yet name this consequence (no window on a slotless live master's valid signatures), so the finding stays open. One sentence there would make it accepted (+0.03) |
| R2r, EV-4, FS-2 | Low | accepted | SECURITY.md items 8 to 10, unchanged |
| IND7-1, EV-1t, EV-1s, EV-1r, R1v, R1, EV-1, ER-1, ER-2, FS-1 | Medium | fixed | regression tests in the 705-pass app run and ci-local (test files unchanged since rescore 8) |
| EV-5, R2, ER-3, EV-2, EV-3, EVM-1 | Low | fixed | unchanged |

### IND9-1. Medium: an unchecked `accountIndex` makes every pending arcus record as large as the request body
- id: `offchain|app/src/enclave/api.ts|arcus-account-index-unvalidated-stored`
- location: `app/src/enclave/api.ts:547-549` (`POST /v1/masters/:master/agents`, venue `arcus`: `b.accountIndex` goes
  to `vault.newEd25519Agent` on line 548, `keyRequest` rejects it on line 549); `app/src/enclave/vault.ts:353-365`
  (`newEd25519Agent` puts it in the record on `:355` and seals the master's blob on `:364`, with no check);
  `app/src/venues/arcus/keys.ts:42` (`assertAccountIndex`, the first check, after the write)
- path:
  1. The stranger signs `POST /agents` with `{"venue":"arcus","accountIndex":[{},{},...]}`: about 8 KB of small JSON
     objects, inside `bodyMaxBytes` (`api.ts:316`). `arcus` is in the shipped `ENCLAVE_VENUES`.
  2. Auth passes (a wallet signature). The handler calls `vault.newEd25519Agent(master, "arcus", t, accountIndex)`
     (`api.ts:548`) with the parsed value as it came.
  3. The vault builds the pending record with that value (`vault.ts:355`), keeps it in `pending` and seals the
     master's blob with it (`:363-364`).
  4. `keyRequest` then throws on `assertAccountIndex` (`keys.ts:42`); the caller gets 500 `internal`. The record stays.
  5. The record lives 20 minutes. The master re-sends every 15 minutes (4 of its 12 an hour), so it never expires;
     a master with a live request stays known, so it does not count as new again.
  6. New masters arrive at 500 an hour (10 per /64). Each adds one such record.
- trigger: anyone. Production limits (`DEFAULT_LIMITS`), the shipped venue list, free wallets, about 1,200 /64s for
  12,000 masters. No venue account, no deposit. At 12,000 masters the upkeep is 800 requests a minute of the 6,000
  global budget.
- impact: measured per record, **8,322 bytes sealed and 202,873 bytes of heap** (control with `accountIndex: 1`: 339
  bytes and 3,329 bytes). Measured on 2,000 masters, all 2,000 records alive; the rest is that figure multiplied out:
  12,000 masters after one day hold 2.27 GB of heap, growing 2.4 GB a day; the ceiling is the global budget, about
  90,000 masters at four requests an hour each, 18 GB. SECURITY.md item 11 states 126,000 requests in 60 MB of memory and 40 MB sealed, and
  "one small record ... a few hundred bytes". When the enclave process runs out of memory every owner's brake,
  status and renewal calls and the runner's ticks stop. A restart inside 20 minutes reads the same records back
  (`KeyVault.open`). No funds move; exits at the vault and the venues do not use the enclave. The repo does not state
  the CVM's memory size, so the time to failure is not measured: it is the size divided by 2.4 GB a day.
- not already handled: the only bound on the value is the 8 KB body cap. Not accepted: item 11 describes the small
  record.
- evidence: `pocs/zz-rescore9-arcus-index-bloat.test.ts`, through the API with production limits and a mock clock:
  2,000 masters, 22,000 calls, every answer 500, 2,000 of 2,000 records alive with the array in the vault's record.
  Control (same masters and calls, `accountIndex: 1`): every answer 200, 339 bytes sealed a record. 2 pass.
- why Medium: griefing of every user, by anyone, for free, in the normal state (griefing x likely), the same row as
  IND7-1 and IND8-1. Not High: nothing is lost and no exit touches the enclave. What would lower it to Low: a stated
  CVM memory well above 18 GB together with a memory alert in the runbook.
- fix, smallest first: (1) in `api.ts`, check `accountIndex` with `assertAccountIndex` before the vault call and
  answer 400 `bad_account_index`; (2) the same check at the top of `vault.newEd25519Agent`, so the layer that stores
  the value refuses it whatever the caller does; (3) restate item 11 only if a record can still exceed a few hundred
  bytes.
- regression test: `POST /agents` with `{"venue":"arcus","accountIndex":[{}]}` (and `"1"`, `1.5`, `-1`, `255`) answers
  400, `vault.stats().pending` is unchanged and no `vault/m/` blob is written; 2,000 valid arcus requests seal under
  600 bytes a record.
- a second effect of the same line, own master only (lead, no deduction): the 500 leaves an older pending approval
  in the API's map while the vault already holds the new key. A master that asks validly, then with a bad index,
  then posts the first approval gets the venue's approval for a key the vault has deleted and an active record for a
  key the venue never saw. Its agent cannot trade until it asks again. The fix above removes it.

### The Complexity audit table, row by row
Checked against `6ff4cc0`. "Holds" means the walk is as bounded as the row says.

| Row | Result |
|---|---|
| api `seen` | holds. `api.ts:452-454`: at most 64 from the front, stops at the first live entry; the request's own signature is looked up by itself. Entries are written with `now() + 2 windows` (`:501`), so insertion order is expiry order |
| api `pending` | holds (`:530`). A re-request moves to the back (`setPending`, `:127`). Pruned only by a later `/agents`, 64 a call, one added a call |
| api `staged` | holds (`:271`) |
| api lanes / `byLen` | holds: victim search is at most `slowLanePerSource` steps (`:407`) |
| api body read | holds for the read. **Wrong for what is kept**: the row stops at "JSON.parse of the same" and does not follow the parsed `accountIndex` into the vault record (IND9-1) |
| lim Windows class tables | holds (`limits.ts:249-257`). Every class is used with one window length (checked each `take`: pa-ip, pa-48, pf, kf, kr, m, mg, ip, brake-lift 60 s; agents-m, agents-ip, tg-link 1 h; new-ip 24 h; link 1 h), so the front is the earliest expiry. The comment on line 154 calls the `pf` class "rf" |
| vault `retired` | holds for the work (32 a call, O(1) each). The size is understated: an entry is held behind a younger head for up to its own 20 minutes more, so the list can reach about 40 minutes of replacements, not 20. Memory only |
| vault `pending` | holds for the work. **Size rated wrongly**: the count is right, the bytes per record are not (IND9-1) |
| vault `seen`, `carried` / `soft` / `perm`, `writeMaster` and the lookups | hold |
| seal | holds; `list()` is called only in `KeyVault.open` |
| key slots, ring, codes, links, kill list, status, `addUsed`, `persist()` | hold as rated (funded masters, the bot or the operator). With a full slot table every stranger's `/agents` that carries a request key re-walks the 1,536 slots (`api.ts:275`, because any vault write changes `vault.version`): bounded, about 0.05 ms |
| timers and start | hold. `drain` cannot spin: whenever `due()` is true the next `sweep` removes at least one entry |
| `rhc-spot` gap | as written; this is EV-5r and it is off in the shipped configuration |

No request path that walks stranger-grown state was found outside the table.

### Tried against the fix and held
- `carried` matches `pending` on every path: after open it is written only by `pendSet` and `pendDel`; open builds it
  after the sort and the migration.
- `forgetExpired` and `activate`: `forget` re-reads after its one await and removes only the records it read; a
  renewal without a new request changes `validUntilMs` on the same object, so `only` reads false and the key stays
  (test "the hourly forget leaves a key that was renewed, or asked for again, after it was read").
- A sweep that expires a request while a replacement of the same request is waiting on its key delete leaves no
  address behind (`retired` entry, then `softDrop`).
- 11 concurrent `/agents` calls a master over real HTTP against the file sealer, 20 masters (220 sent, 100 accepted,
  the rest 429 from the per-address limit): 0 key blobs and 20 soft entries (the masters' own) left after expiry, the
  same as sent one by one.

**Leads (no deduction):**
- `vault.replace` is not safe when two calls for the same (master, venue) interleave across its one await
  (`vault.ts:322-327`): the second call deletes the first call's new record from `pending` without deleting its
  sealed key or retiring its address. Called in-process in one turn (220 sent, 100 accepted), it left 90 key blobs and 90
  soft entries that never expire. It did **not** reproduce over HTTP (0 left): the file sealer does its I/O synchronously,
  so a request runs from its body read to its answer without another request in between. Nothing states or tests
  that. Check: a test that fires two `newEvmAgent` calls for one master without awaiting the first and expects one
  key blob; fix: read `old` after the await, or queue per master.
- `open()` unseals every master blob and shard: start time grows with state. Check: time `KeyVault.open` on a file
  sealer at the stated worst case.
- A sealed write that fails inside `sweep` leaves the records already removed from memory and their key blobs on
  disk. Check: a sealer that throws on `remove` once, then count `key/` blobs after the next drain.

## Verified this run

| Item | Result |
|---|---|
| `bash scripts/ci-local.sh` (scratch worktree at `6ff4cc0`) | all 15 steps ok |
| Tests | app 705 pass, 10 skip, 0 fail (160 files); sdk 86 pass, 0 fail; forge, web, monitor and sync passed as ci-local steps |
| Coverage (lines, in-scope) | app `src/` 4845/5063 = 95.69%; sdk `src/` 446/458 = 97.38%; contracts 521/537 reused (no contract file changed since `2978a25`); combined **5812/6058 = 95.9%** (`bun test --coverage --coverage-reporter=lcov`, `src/` files only) |
| Invariants, mutation | contracts unchanged: 102,400 calls each and 79/80 killed stand |
| Static analysis, secrets | slither, semgrep and gitleaks steps of ci-local ok |
| CI on GitHub | never run; no point awarded |
| Live check | mainnet: not deployed. Testnet 46630: `check-deploy.sh` all 27 items match (read-only, this run) |

## Score

| Cat | Score | Why |
|---|---|---|
| A | 10.0 | no open contract finding |
| B | 7.9 | 10 - 1.2 (IND9-1 open Medium) - 0.3 (EV-1u) - 0.3 (EV-5r) - 3 x 0.1 (R2r, EV-4, FS-2 accepted) |
| C | 9.0 | tests pass 1.5; coverage 95.9% 1.5; negative 1.0; fuzz 1.0; stateful invariants 2.0; mutation 1.0; fork/integration 1.0; symbolic 0; CI on push 0 |
| D | 9.0 | unchanged: monitoring 0 (relayer balance not read by the watcher, placeholder contact) |
| E | 10.0 | unchanged: no manifest or lockfile change (7 files changed: five under `app/`, SECURITY.md, CHANGELOG.md) |
| F | 7.5 | unchanged: CI builds and tests 0, static analysis in CI 0 (no GitHub run yet) |
| G | 8.5 | unchanged: doc comments 0, scope and tag 0 (no tag on `6ff4cc0`) |

Arithmetic: 0.35x10.0 + 0.15x7.9 + 0.15x9.0 + 0.10x9.0 + 0.05x10.0 + 0.10x7.5 + 0.10x8.5
= 3.500 + 1.185 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.035, rounded down to 9.0, **capped at 8.9**.

Caps checked: open Critical, High: none. **Open Medium: IND9-1, cap 8.9, binds.** Leaked secrets: none; tests pass;
testnet deployment checked in this run and matches; stateful invariants present; full run on record within 30 days
(`e412d55`, same day).

## Path to 9/10
| # | Item | Effort | Points | Projected |
|---|---|---|---|---|
| 1 | Fix IND9-1: check `accountIndex` before the vault call in `api.ts` (400) and again inside `vault.newEd25519Agent`, with the regression test | S | lifts the cap, +0.18 | 9.215 -> 9.2 |
| 2 | Monitoring: watcher reads `relayer_runway_low` and `relayer_balance_wei`, with a test; real contacts (or named roles and channel) in the runbook | S | +0.10 | 9.315 -> 9.3 |
| 3 | EV-1u and EV-5r: accept both in SECURITY.md with reasons (+0.06), or fix (+0.09) | S | +0.06 | 9.375 -> 9.3 |
| 4 | Signed tag on the audited commit | S | +0.05 | 9.425 -> 9.4 |
| 5 | Public copy with a first green CI run (F 2.5, C 0.5) | M | +0.325 | 9.750 -> 9.7 |

With item 1, in the same commit and for no points: make `vault.replace` safe against a second call for the same
master (the lead above) with its test, since the next change to the sealer could make it reachable; correct the three
table rows marked above.

Later: doc comments on every external function (+0.10); Halmos on the core maths (+0.075); FS-2, EV-4, R2r fixed
instead of accepted (+0.015 each).

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md (rescore 9), finding IND9-1. 1) In app/src/enclave/api.ts, POST /agents for arcus: run
assertAccountIndex on the body's accountIndex before vault.newEd25519Agent and answer 400 bad_account_index. 2) Run
the same check at the top of KeyVault.newEd25519Agent. 3) Add the regression test described in the finding (bad
indexes answer 400, nothing is stored or sealed; a valid record seals under 600 bytes). 4) In KeyVault.replace, read
the old pending record after the await (or queue per master) and add a test that two un-awaited newEvmAgent calls
for one master leave one key blob. 5) In limits.ts fix the three Complexity audit rows the report marks (body read,
vault pending size, retired size; "rf" is "pf"). One signed commit, no AI names. Tests run on mocks only; never sign
or broadcast on chain. Then run the audit grade in rescore mode.
```

An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.

---

## Previous report (rescore 8)


**Repo:** private dev repo · **Commit:** `2978a25` (2026-11-12) · **Mode:** rescore · **Rubric:** v2
**Previous runs:** full 6.9 on `e412d55`; rescores reconciled to 8.8, 8.9, 8.9, 8.9, 8.9, 8.9; rescore 7 on `8b32f2f` 8.9 (IND7-1).
Nothing is deployed on mainnet; testnet 46630 was checked read-only in this run with `check-deploy.sh` (27 of 27 items
match). No point rests on a GitHub CI run: none has happened. Public copy sha: none yet.

## Verdict

**Grade: 8.9 / 10.** Weighted 9.035; the open-Medium cap binds (IND8-1). **Change from rescore 7: 0.**

IND7-1 is fixed: no vault write grows with total state and rate windows no longer evict a live limit. The fix brought
one new Medium of the same kind in a new place. `KeyVault.sweep()` clears the `retired` list (addresses of requests
that were replaced before approval) in one loop with no limit, and each entry scans the whole pending map. With
12,000 free masters (24 hours at the new-master limit) and two rounds of 12,000 signed `/agents` calls, the next
`/agents` from anyone blocked the enclave's only thread for **21 s** (control: 3 ms). The cost is quadratic: 156 s at
24,000. Single most important fix: make that drop O(1) and bound the loop (a few lines in `vault.ts`).

This run did not have a separate independent check (Step 9). The grade is capped, so a check could only lower it.

| Cat | Score | Weight | Points | Change |
|---|---|---|---|---|
| A contracts | 10.0 | 0.35 | 3.500 | 0 |
| B off-chain | 7.9 | 0.15 | 1.185 | 0 |
| C tests | 9.0 | 0.15 | 1.350 | 0 |
| D deploy/ops | 9.0 | 0.10 | 0.900 | 0 |
| E supply chain | 10.0 | 0.05 | 0.500 | 0 |
| F CI | 7.5 | 0.10 | 0.750 | 0 |
| G docs/disclosure | 8.5 | 0.10 | 0.850 | 0 |
| **Total** | | | **9.035 -> cap 8.9** | |

## Findings

| ID | Sev | Status | Evidence on `2978a25` |
|---|---|---|---|
| IND7-1 Vault index never shrinks, re-sealed whole; windows evicted at 200,000 keys | Medium | **fixed** | regression tests in `app/test/enclave/ind7-index-bounded.test.ts` (all pass, in the 700-pass app run): "200,001 junk requests from distinct /64s do NOT reset the global new-master limit inside its hour", "a new master's vault work is the same few small writes at 0, 2,000 and 20,000 LIVE masters", "100,000 stale masters in the old index: opened once, swept, and a new master's work is small and quick". The rescore-7 PoC A now fails its exploit assertion (0 of 500 accepted after the flood, expected 500); its control passes; measurement B reads 0 ms at 1,000 to 1,000,000 stale masters |
| IND8-1 One sweep after P replaced requests costs P x P with the thread blocked | Medium | **open (new, introduced by the IND7-1 fix)** | below; `pocs/zz-rescore8-retired-sweep.test.ts` (3 pass) |
| EV-1u Every key slot can be held with venue approvals accepted once | Low | open | `pocs/zz-rescore8-slotbuy.test.ts` (4 pass): newcomer not keyed, 1 alert, brake 429 x5 under both floods; controls keyed, 200 x5. The rescore-7 file no longer runs as written: it approved 3 hours after the request, and a request now expires after 20 minutes; the new file approves at once and changes nothing else. `vault.forget` now has a caller, but only 7 days after expiry, so a slot still lasts to its 30-day expiry and renews. Not in SECURITY.md |
| EV-5r No window on valid signatures for a live master without a slot | Low | open | `pocs/zz-rescore7-ev5-rhcspot.test.ts` passes unchanged (3,000 sent, 3,000 recoveries; default venues 598). Not in SECURITY.md |
| R2r, EV-4, FS-2 | Low | accepted | SECURITY.md items 8 to 10, unchanged |
| EV-1t, EV-1s, EV-1r, R1v, R1, EV-1, ER-1, ER-2, FS-1 | Medium | fixed | regression tests in the 700-pass app run and ci-local (files unchanged since rescore 7) |
| EV-5, R2, ER-3, EV-2, EV-3, EVM-1 | Low | fixed | unchanged |

### IND8-1. Medium: one sweep after P replaced requests costs P x P steps and blocks the enclave's thread
- id: `offchain|app/src/enclave/vault.ts|retired-sweep-quadratic`
- location: `app/src/enclave/vault.ts:203` (`sweep`, the `retired` loop has no `max`), `:225-228` (`softDrop` scans every
  pending record), `:283` (`replace` adds one `retired` entry per replaced request); callers `app/src/enclave/api.ts:522`
  (inside every signed `POST /agents`, before any rate limit) and `app/src/enclave/main.ts:75` (the one-minute timer)
- path:
  1. The stranger signs `POST /agents` for 500 brand-new masters an hour (10 per /64) for 24 hours: 12,000 masters
     the vault knows (`seen`, 24 h). Free: a wallet signature each.
  2. Round 1: each master asks again: 12,000 pending requests (`vault.ts:287`). Under `preAuthGlobalPerMin` (6,000).
  3. One master asks twice at time T. Its replaced address goes to the head of `retired` with time T (`:283`) and
     holds back everything behind it, because the loop stops at the first entry that has not expired (`:203`).
  4. Round 2: each master asks once more. Each replaces its round-1 request: 12,000 `retired` entries.
  5. At T + 20 min the next `sweep` (the next `/agents` from anyone, or the timer) finds all of them expired and
     calls `softDrop` for each: 12,000 scans of 12,000 pending records, with no `await` in between.
- trigger: anyone. Production limits (`DEFAULT_LIMITS`), 3 requests per master inside its 12 an hour, about 1,200 /64s
  across 12 /48s. No venue account, no deposit.
- impact: the enclave process does nothing else for the whole loop: every owner's brake and status call, keyed or
  not, and the runner's ticks wait. Measured 21 s at 12,000; at the vault 2.5 s at 6,000, 23.5 s at 12,000, 156 s at
  24,000 (the default two venues give 24,000 pending for the same 12,000 masters). Repeatable about every 20 minutes
  for as long as the masters are kept. No funds move; exits at the vault and the venues do not use the enclave.
  SECURITY.md item 11 ("No request waits on a write that grows with the number of users") and the `limits.ts` worst
  case do not cover it, so it is not accepted.
- evidence: `pocs/zz-rescore8-retired-sweep.test.ts`, through the API with production limits and a mock clock:
  12,000 masters, round 1 12,000 ok, round 2 12,000 ok; the first `/agents` after T + 20 min took **21,062 ms**, the
  next 3 ms. Control (same masters and round 1, no round 2): **3 ms**. Vault-level scaling test passes. 3 pass.
- why Medium: griefing of every user, by anyone, for free, in the normal state (griefing x likely). It is not High:
  nothing is lost and the user's exit never touches the enclave.
- fix, smallest first: (1) drop the scan: a retired address is never the address of a live pending record (every
  address is drawn fresh and checked against the used set), so `soft.delete(a)` is enough; or keep a count per
  address; (2) stop the `retired` loop after `max` entries like the other two loops; (3) restate the worst case in
  `limits.ts` and SECURITY.md item 11 as CPU per sweep, not only bytes per write.
- regression test: the PoC with the assertion turned round: after 12,000 replaced requests the first `/agents`
  past the TTL answers in under 250 ms.

### The fix's judgment call: narrowed replay freshness (holds)
A never-approved address leaves the used set when its request expires. No replay or re-issue path was found:
- A key can sign only through `signer()` (`vault.ts:354-358`), which serves `agents` records that are active. A
  request becomes such a record only in `activate()`, and `activate()` puts the address and the master into the
  permanent set first (`:332`; `perm.add` is immediate, the sealed shard is queued before the master's record).
- A crash between the shard write and the master write leaves the address permanent and the record still pending:
  the safe side.
- Expiry deletes the sealed key (`:219`) before the record goes. An approval for that address posted to the venue
  later names an address nobody can sign for; `/agents/active` refuses it (`no_pending_agent`, `api.ts:564`).
- Approved and forgotten addresses stay in the sealed shards across restarts (test "an approved address stays
  refused after a restart, after its record expires and is forgotten, and after a sweep").
- The operator rollback of sealed state (EV-4, accepted) can bring back a deleted request and its key, as it could
  bring back the old index. It still needs the owner's signed approval. No change in rating.

**Tried against the new vault and held:**
- Migration: `remove` is idempotent and the old index is deleted last, so a crash at any step is repeated safely at
  the next start; stale pending requests in the old index lose their keys and are swept on open.
- Write queue: each queued write seals the state at the moment it runs; a failed write does not break the queue.
- `seen` is bounded by 500 an hour for 24 hours; `soft` by the records; the windows classes by the global counters.
- Class-full refusal: the classes a stranger can fill for free (`pa-ip`, `pa-48`) send a live unkeyed master to the
  slow lane, as a spent global budget already did; a keyed owner reads none of them; `agents-m`, `m`, `brake-lift`
  are minted only behind the new-master limit or by approved masters. Engaging the brake reads no window.
- Restart: records, first sights and shards come back; `retired` does not (those keys are already deleted).

**Leads (no deduction):**
- `forget()` and `activate()` can interleave across their awaits: the hourly `forgetExpired` for an agent expired
  over 7 days can delete the key that a renewal activates in the same moment (`vault.ts:397-401` uses records read
  before the await). The owner would have to ask again. Check: a test that starts both without awaiting the first.
- `open()` unseals every master blob and shard: start time grows with state (138,000 blobs at the stated worst case).
  Check: time `KeyVault.open` on a file sealer at that size.
- Migration drops a master from the permanent set when its only remaining record is a stale request, even if an
  older agent of that master was approved and forgotten. Only the master's own address is affected.
- A crash between sealing a new key and writing the master's record leaves one unreferenced key blob.

## Verified this run

| Item | Result |
|---|---|
| `bash scripts/ci-local.sh` (scratch worktree at `2978a25`) | all 15 steps ok |
| Tests | app 700 pass, 10 skip, 0 fail (159 files); sdk 86 pass, 0 fail; forge, web, monitor and sync passed as ci-local steps |
| Coverage (lines, in-scope) | app `src/` 4804/5026 = 95.58%; sdk `src/` 446/458 = 97.38%; contracts 521/537 reused (no contract file changed); combined **5771/6021 = 95.8%** (`bun test --coverage --coverage-reporter=lcov`, `src/` files only) |
| Invariants, mutation | contracts unchanged: 102,400 calls each and 79/80 killed stand |
| Static analysis, secrets | slither, semgrep and gitleaks steps of ci-local ok |
| CI on GitHub | never run; no point awarded |
| Live check | mainnet: not deployed. Testnet 46630: `check-deploy.sh` all 27 items match |

## Score

| Cat | Score | Why |
|---|---|---|
| A | 10.0 | no open contract finding |
| B | 7.9 | 10 - 1.2 (IND8-1 open Medium) - 0.3 (EV-1u) - 0.3 (EV-5r) - 3 x 0.1 (R2r, EV-4, FS-2 accepted) |
| C | 9.0 | tests pass 1.5; coverage 95.8% 1.5; negative 1.0; fuzz 1.0; stateful invariants 2.0; mutation 1.0; fork/integration 1.0; symbolic 0; CI on push 0 |
| D | 9.0 | unchanged: monitoring 0 (relayer balance not read by the watcher, placeholder contact) |
| E | 10.0 | unchanged: no manifest or lockfile change (9 files changed, all under `app/` plus two docs) |
| F | 7.5 | unchanged: CI builds and tests 0, static analysis in CI 0 (no GitHub run yet) |
| G | 8.5 | unchanged: doc comments 0, scope and tag 0 (no tag on `2978a25`) |

Arithmetic: 0.35x10.0 + 0.15x7.9 + 0.15x9.0 + 0.10x9.0 + 0.05x10.0 + 0.10x7.5 + 0.10x8.5
= 3.500 + 1.185 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.035, rounded down to 9.0, **capped at 8.9**.

Caps checked: open Critical, High: none. **Open Medium: IND8-1, cap 8.9, binds.** Leaked secrets: none; tests pass;
testnet deployment checked in this run and matches; stateful invariants present; full run on record within 30 days
(`e412d55`, same day).

## Path to 9/10
| # | Item | Effort | Points | Projected |
|---|---|---|---|---|
| 1 | Fix IND8-1: O(1) drop of a retired address and a bounded `retired` loop in `vault.ts`, with the regression test; restate the worst case | S | lifts the cap, +0.18 | 9.215 -> 9.2 |
| 2 | Monitoring: watcher reads `relayer_runway_low` and `relayer_balance_wei`, with a test; real contacts (or named roles and channel) in the runbook | S | +0.10 | 9.315 -> 9.3 |
| 3 | EV-1u and EV-5r: accept both in SECURITY.md with reasons (+0.06), or fix (+0.09) | S | +0.06 | 9.375 -> 9.3 |
| 4 | Signed tag on the audited commit | S | +0.05 | 9.425 -> 9.4 |
| 5 | Public copy with a first green CI run (F 2.5, C 0.5) | M | +0.325 | 9.750 -> 9.7 |

Later: doc comments on every external function (+0.10); Halmos on the core maths (+0.075); FS-2, EV-4, R2r fixed
instead of accepted (+0.015 each); the `forget`/`activate` interleave lead.

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md (rescore 8), finding IND8-1. In app/src/enclave/vault.ts: 1) sweep() must not scan the
pending map per retired address: delete it from `soft` directly (or keep a per-address count), and stop the retired
loop after `max` entries. 2) Add the regression test from .audit-grade/pocs/zz-rescore8-retired-sweep.test.ts with the
assertion turned round (first /agents past the TTL under 250 ms after 12,000 replaced requests). 3) Make forget() and
activate() safe against each other across their awaits (re-read the records after each await), with a test.
4) Restate the worst case in limits.ts and SECURITY.md item 11 as CPU per sweep. One signed commit, no AI names.
Tests run on mocks only; never sign or broadcast on chain. Then run the audit grade in rescore mode.
```

An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.

---

## Previous report (rescore 7)


**Repo:** private dev repo · **Commit:** `8b32f2f` (2026-11-12) · **Mode:** rescore · **Rubric:** v2
**Previous runs:** full 6.9 on `e412d55`; rescores reconciled to 8.8, 8.9, 8.9, 8.9, 8.9; rescore 6 on `30531b0` 8.9 (EV-1t).
Nothing is deployed on mainnet; testnet 46630 was checked read-only in this run with `check-deploy.sh` (27 of 27 items
match). No point rests on a GitHub CI run: none has happened. Public copy sha: none yet.

## Verdict

**Grade: 8.9 / 10 (reconciled with the independent check).** Weighted 9.035; the open-Medium cap binds.
Change from rescore 6: 0 published (weighted +0.0). This run first scored 9.2 provisional (weighted 9.215).

**Independent check (Step 9): done.** A fresh agent recomputed every line and agreed with A, C, D, E, F and G. It
found a new Medium, IND7-1 (below), which this run had listed only as a lead and not measured. The finding was
re-checked by hand at vault.ts `persist()` and limits.ts `Windows.prune()` and is adopted: B drops 9.1 -> 7.9 and the
cap binds at 8.9. It rated EV-1u Low (borderline; raise it to Medium when the Arcus mainnet whitelist opens) and
EV-5r Low; both adopted. Its three spot-checks (F Actions hardening, G invariant test links, C coverage 95.52%) held.
Fixing IND7-1 alone gives B 9.1 and a total of 9.215 -> 9.2 (needs a new independent check).

**IND7-1 (Medium, B, open): the vault index never shrinks and is re-sealed whole on every change.** Pending records
and `used` never expire and `forget` has no caller, so free signups grow the index across restarts. The measured
event-loop block per new-master /agents is 348 ms at 100k stale masters, 1.06 s at 360k (30 days at the documented
12,000 a day) and 6.9 s at 1M. Accelerator: `Windows.prune()` drops the oldest half of every window at 200,000 keys,
global counters included; 200,001 requests from distinct /64s reset `new-all` (500 more masters accepted that hour,
control 0). PoC: `pocs/zz-ind7-windows-evict.test.ts` (3 pass). Fix: todo 32.

As scored by this run before the check (B is 7.9 after it):

| Cat | Score | Weight | Points | Change |
|---|---|---|---|---|
| A contracts | 10.0 | 0.35 | 3.500 | 0 |
| B off-chain | 9.1 | 0.15 | 1.365 | +0.9 |
| C tests | 9.0 | 0.15 | 1.350 | +0.3 |
| D deploy/ops | 9.0 | 0.10 | 0.900 | 0 |
| E supply chain | 10.0 | 0.05 | 0.500 | 0 |
| F CI | 7.5 | 0.10 | 0.750 | 0 |
| G docs/disclosure | 8.5 | 0.10 | 0.850 | 0 |
| **Total** | | | **9.215 -> 9.2** | |

## Findings

| ID | Sev | Status | Evidence on `8b32f2f` |
|---|---|---|---|
| EV-1t Key slots filled and held for free | Medium | **fixed** | `ev1t-slots-live-agent.test.ts` (4 PoC-as-regression tests and 8 slot tests pass in the 685-pass app run). Rescore-6 PoC shape re-run as control A of the new PoC: stranger's 1,536 keys answered 200, none holds a slot, newcomer keyed, brake 200 x5 |
| EV-5 Valid-signature recoveries unbounded for a keyed agentless master | Low | **fixed** | same file, EV-5 block: a key with no agent gets the unkeyed budget (598 recoveries of 3,000); a slot holder gets 30 a minute, then its own queue |
| EV-1u Every key slot can be held with venue approvals accepted once | Low | **open (new, what is left of EV-1t)** | below; `zz-rescore7-slotbuy.test.ts` |
| EV-5r No window on valid signatures for a live master without a slot | Low | **open (new, what is left of EV-5)** | below; `zz-rescore7-ev5-rhcspot.test.ts` |
| R2r, EV-4, FS-2 | Low | accepted | SECURITY.md items 8 to 10, unchanged |
| EV-1s, EV-1r, R1v, R1, EV-1, ER-1, ER-2, FS-1 | Medium | fixed | regression tests all in the 685-pass app run and the shell tests of rescore 6 (files unchanged) |
| R2, ER-3, EV-2, EV-3, EVM-1 | Low | fixed | unchanged |

### EV-1u. Low: every key slot can be held by masters whose agent approval a venue accepted once
- id: `offchain|app/src/enclave/api.ts|key-slots-bought-with-one-time-venue-approval`
- location: `app/src/enclave/api.ts:183` (`slotUntil`), `:219-244` (`settle`, `arm`), `:273` (`armStaged`), `:575-580` (`/agents/active`);
  `app/src/enclave/vault.ts:96` (`liveUntil`)
- path:
  1. The stranger signs `POST /agents` for 1,536 masters of their own (500 new masters an hour, so about 3 hours).
  2. For each, `POST /agents/active` relays the signed approval to the venue; one `ok` makes the agent live
     (`vault.activate`) and the staged key takes a slot (`armStaged`). 30 relays a minute for new masters: 52 minutes.
  3. Nothing reads the venue again. `vault.forget` has no caller in `app/src`, so a slot is freed only by the agent's
     own expiry (30 days), and the same master can renew before it. `limits.ts:50-57` says a slot costs "a funded venue
     account ... for as long as the slot is held" and is freed when the agent is "revoked, closed, expired": only the
     last is in the code, and funding is checked by the venue once, at approval.
  4. With all 1,536 slots held, an honest newcomer's key is `not-armed` (said in the reply, on the Agents page and in
     one alert line). It keeps the unkeyed rules, where junk naming it from a shared address or from 6,000 addresses
     refuses its brake.
- trigger: anyone who can get 1,536 approvals accepted by a slot venue. Hyperliquid refuses an address that never
  deposited ("Must deposit before performing actions", seen on testnet), so each master needs one deposit; the money
  can be moved on to the next account. Arcus mainnet is allow-listed today. On testnet both are free.
- impact: griefing of owners who arrive after the fill, for as long as the stranger renews. Their enclave calls work;
  only under a junk flood is their brake refused (429 on 5 of 5). Existing slot holders are untouched, no funds move,
  and exits at the vault and the venues do not use the enclave.
- evidence: `zz-rescore7-slotbuy.test.ts`, production limits, mock venue that accepts: newcomer keyed **false**, 1
  alert, brake **429 x5** under both floods, brake not set. Control A (same stranger, no venue approval): keyed, 200
  x5. Control B (no stranger): keyed, 200 x5. 4 pass.
- why Low and not Medium: the rescore-6 attack was free; this one needs a paid, prepared state (1,536 deposits, 3
  hours, one alert line per refused owner) and then a sustained flood. Griefing x "possible" is Low. **What would raise
  it to Medium:** a slot venue enabled on mainnet that accepts an approval from an address with no deposit and no
  allow-list (Arcus once its allow-list opens, if `createApiKey` needs no funded account), or a measured cost per
  Hyperliquid account small enough to call the state normal.
- fix, smallest first: (1) state it in SECURITY.md with the reason and the real cost per slot (accepted, -0.1);
  (2) free a slot when the venue no longer lists the agent or the account is empty (the runner already reads the
  venue), and correct the `limits.ts` comment; (3) make `keyedMastersMax` an operator setting so the alert can be
  acted on without a new image.
- regression test: the PoC with step 3 changed: after the stranger's accounts are emptied at the mock venue, the
  newcomer is armed on its next request.

### EV-5r. Low: no window on validly signed requests for a live master without a key slot
- id: `offchain|app/src/enclave/api.ts|unkeyed-live-valid-sig-unbounded`
- location: `app/src/enclave/api.ts:473-486` (unkeyed live branch: units are given back on success), `:453` (the
  brake route has no window), `:729` (`httpPoster` answers `ok` for `rhc-spot` without a call), `:564` (no signature
  check when `typedData` is null)
- path: with `rhc-spot` in `ENCLAVE_VENUES`, any address signs `/agents` then `/agents/active` for `rhc-spot`; no
  venue is asked, the master is live (`hasActive`), never gets a slot, and each validly signed brake request is
  recovered with no bound.
- trigger: anyone, when the operator enables `rhc-spot` (the shipped default in `app/compose.yaml` is
  `hl-tradexyz,arcus`); with the default, a master that paid for one venue approval and holds no slot.
- impact: CPU on the enclave's core (0.44 ms a request), shared with the runner. The sender signs every request.
- evidence: `zz-rescore7-ev5-rhcspot.test.ts`: rhc-spot enabled, 3,000 sent, **3,000 recoveries**; control with the
  default venues: `/agents` 400, 598 recoveries. 2 pass. `limits.ts:47-48` names the gap; SECURITY.md does not.
- fix: a per-master window on brake recoveries for a live unkeyed master whose only agent is `rhc-spot` (it has no
  venue-approved owner to protect), or require the on-chain policy to exist before `rhc-spot` activation; or accept
  it in SECURITY.md.
- regression test: the PoC expecting at most the pre-auth budget.

**Tried against the new slot logic and held:**
- rhc-spot, a pending approval, or a key re-sent every 9 minutes earns no slot (`liveUntil` reads approved, unexpired
  records on the two slot venues only).
- `/agents/active` race: `arm` has no await, so two requests cannot both take the last slot.
- restart: the sealed table is reloaded; a lost save or a lost place in line leaves the master unkeyed and told so.
- `staged` has no cap but holds one entry per master that signed `/agents` in the last 10 minutes (500 new masters an
  hour); it changes no request's cost.
- EV-5's window never sends an owner to a lane a stranger can fill: past 30 a minute the request waits in that
  master's own queue. The pump is shared, so the wait is 2 x (slot holders past their own budget) x 5 ms, 15 s at the
  very worst with every other slot hostile. The web client sends about 2 requests a minute.

**Leads (no deduction):** `staged` and the vault index grow with every master that ever signed `/agents` (12,000 a
day at the limit); a master in line loses its place on restart until its next `/agents`; the request key still does
not rotate by itself on renewal.

## Verified this run

| Item | Result |
|---|---|
| `bash scripts/ci-local.sh` (scratch worktree at `8b32f2f`) | all 15 steps ok |
| Tests | forge 137 pass, 0 fail, 20 skipped (fork, no RPC); sdk 86 pass; app 685 pass, 10 skip, 0 fail (158 files); web 302 pass; monitor 13 pass; sync 18 pass |
| Coverage (lines, in-scope) | app `src/` 4658/4876 = 95.53%; sdk `src/` 446/458 = 97.38%; contracts 521/537 reused (no contract file changed); combined **5625/5871 = 95.8%** (`bun test --coverage --coverage-reporter=lcov`, `src/` files only) |
| Invariants, mutation | contracts unchanged: 102,400 calls each and 79/80 killed stand |
| Static analysis | slither 46 results, 0 High; semgrep 187 rules on 294 files, 0 findings |
| Secrets | gitleaks over 167 commits: no leaks |
| CI on GitHub | never run; no point awarded |
| Live check | mainnet: not deployed. Testnet 46630: `check-deploy.sh` all 27 items match |

## Score

| Cat | Score | Why |
|---|---|---|
| A | 10.0 | no open contract finding |
| B | 9.1 | 10 - 0.3 (EV-1u open Low) - 0.3 (EV-5r open Low) - 3 x 0.1 (R2r, EV-4, FS-2 accepted) |
| C | 9.0 | tests pass 1.5; coverage 5625/5871 = 95.8% 1.5; negative 1.0; fuzz 1.0; stateful invariants 2.0; mutation 1.0; fork/integration 1.0; symbolic 0; CI on push 0 |
| D | 9.0 | authorities 1.5; Safe plus delay 1.5; not upgradeable 1.5; exits open 1.0; setters bounded 1.0; deploy scripts 1.0; post-deploy checker 1.5; monitoring **0** (see below) |
| E | 10.0 | unchanged: no manifest or lockfile change |
| F | 7.5 | secrets 3.0; env 0.5; CI builds and tests 0; static analysis in CI 0; Actions hardened 1.5; LICENSE and SECURITY.md 1.0; deterministic 1.0; dev-env 0.5 |
| G | 8.5 | README 1.5; architecture 1.5; invariants linked 2.0; threat model 1.5; doc comments 0; addresses 1.0; audit history 1.0; scope and tag 0 (no tag) |

Arithmetic: 0.35x10.0 + 0.15x9.1 + 0.15x9.0 + 0.10x9.0 + 0.05x10.0 + 0.10x7.5 + 0.10x8.5
= 3.500 + 1.365 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.215, rounded down to 9.2.

Caps checked: open Critical, High, Medium: none; leaked secrets: none; tests pass; testnet deployment checked in this
run and matches; stateful invariants present; full run on record within 30 days (`e412d55`, same day). No cap binds.

**Monitoring line (D, 1.0): not awarded.** `scripts/monitor/watch.ts` (13 tests, in ci-local) alerts on owner changes,
every timelock queue, delists, large outflows, stale feeds, the relayer allowance ceiling and the enclave digest, and
SECURITY.md has the table and who acts. Two things in the rubric line are missing: the relayer's balance (the relayer
exports `relayer_balance_wei`, `relayer_runway_days` and `relayer_runway_low`; the watcher reads only the two
allowance metrics), and a contact (the only one committed is the placeholder `security@example.invalid`). The table
gives no partial value.

## Path to 9/10 (reached, pending the independent check)
| # | Item | Effort | Points | Projected |
|---|---|---|---|---|
| 1 | Independent check of this rescore (Step 9); settles EV-1u's rating | S | keeps 9.2 (else 8.9) | 9.215 -> 9.2 |
| 2 | Monitoring: watcher reads `relayer_runway_low` and `relayer_balance_wei`, with a test; real contacts (or named roles and channel) in the runbook | S | +0.10 | 9.315 -> 9.3 |
| 3 | Signed tag on the audited commit | S | +0.05 | 9.365 -> 9.3 |
| 4 | EV-1u and EV-5r: accept both in SECURITY.md with reasons (+0.06), or fix (+0.09) | S | +0.06 | 9.425 -> 9.4 |
| 5 | Public copy with a first green CI run (F 2.5, C 0.5) | M | +0.325 | 9.750 -> 9.7 |

Later: doc comments on every external function (+0.10); Halmos on the core maths (+0.075); FS-2, EV-4, R2r fixed
instead of accepted (+0.015 each).

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md (rescore 7). 1) scripts/monitor: read relayer_runway_low and relayer_balance_wei from the
relayer /metrics and alert (ACT), with a test; put real contacts or named roles in the runbook. 2) EV-1u: free a key
slot when the venue no longer lists the agent or the account is empty, fix the limits.ts comment, and make
keyedMastersMax an operator setting; or state the risk and the cost per slot in SECURITY.md. 3) EV-5r: window brake
recoveries for a live unkeyed master whose only agent is rhc-spot, or accept it in SECURITY.md. 4) Signed tag on the
audited commit. One signed commit each, no AI names. Tests run on mocks only; never sign or broadcast on chain.
Then run the audit grade in rescore mode with an independent check.
```

An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.

---

## Previous report (rescore 6)


**Repo:** private dev repo · **Commit:** `30531b0` (2026-11-12) · **Mode:** rescore · **Rubric:** v2
**Previous runs:** full 6.9 on `e412d55`; rescores reconciled to 8.8, 8.9, 8.9, 8.9; rescore 5 on `8ac196e` 8.9 (EV-1s).
Nothing is deployed on mainnet; testnet 46630 was checked read-only with `check-deploy.sh` (27 of 27 items match).
No point rests on a GitHub CI run: none has happened. Public copy sha: none yet.

## Verdict

**Grade: 8.9 / 10.** Weighted 9.035, capped at 8.9 by one open Medium (EV-1t). **Change from rescore 5: 0.**

| Cat | Score | Weight | Points |
|---|---|---|---|
| A contracts | 10.0 | 0.35 | 3.500 |
| B off-chain | 8.2 | 0.15 | 1.230 |
| C tests | 8.7 | 0.15 | 1.305 |
| D deploy/ops | 9.0 | 0.10 | 0.900 |
| E supply chain | 10.0 | 0.05 | 0.500 |
| F CI | 7.5 | 0.10 | 0.750 |
| G docs/disclosure | 8.5 | 0.10 | 0.850 |
| **Total** | | | **9.035 -> cap 8.9** |

## Findings

- **EV-1s (Medium): fixed** by per-master isolation (`30531b0`). Rescore-5 PoC: the keyed owner's brake answers 200 on
  the first try with 0 ms in the lane (was 429 on 5 of 5).
- **EV-1r (Medium): fixed.** Rescore-4 flood: 6,000 recoveries of 120,000 sent, 114,000 answered 429 (unkeyed control 1,200).
- **EV-1t (Medium): open, new.** `keyedMastersMax` (1,536) can be filled by a stranger with agentless keyed masters
  (about 3 h from one IPv6 /48); re-sending each key every 9 minutes resets `keyedAt`, so the idle reclaim never
  fires. An honest newcomer's `/agents` answers 200 but stores no key; its brake is then refused 429 on 5 of 5 tries
  under junk from a shared address or from 6,000 addresses. Controls: no stranger, 200 x5; fill then idle, 200 x5.
- **EV-5 (Low): open, new.** A keyed master with no agent sent 3,000 validly signed brake requests: 3,000 recoveries
  (unkeyed control 599). The `limits.ts` CPU arithmetic bounds failures only.
- **R2r, EV-4, FS-2 (Low): accepted** in SECURITY.md (decision D34), -0.1 each. All other findings remain fixed.

PoC for EV-1t and EV-5: `.audit-grade/pocs/zz-rescore6-capfill.test.ts`.

## Other score changes
- C: line coverage 94.76% (new `app/src/usage/main.ts` 54 of 105 lines), so 1.2 of 1.5 on that line.
- D monitoring: still 0. RUNBOOK-TIMELOCK.md and PAUSE-LEDGER.md exist; contacts and alerts on role, queue, outflow
  and feed events are missing.

## Tests
ci-local 14 of 14 ok (forge 137 pass, sdk 86, app 654 pass / 0 fail, web 269); shell tests 40 pass, 3 fork tests skipped.

## Path to 9/10
| # | Item | Effort | Points | Projected |
|---|---|---|---|---|
| 1 | Fix EV-1t | M | lifts cap | 9.215 -> 9.2 |
| 2 | EV-5: bound valid-signature recoveries per master | S | +0.045 | 9.2 |
| 3 | Usage module tests (coverage back over 95%) | S | +0.045 | 9.3 |
| 4 | Signed tag on the audited commit | S | +0.05 | 9.3 |
| 5 | Monitoring watcher plus contacts | M | +0.10 | 9.4 |
| 6 | Public copy with a first green CI run | M | +0.325 | 9.7 |

An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.

---

## Previous report (rescore 5)


**Repo:** private dev repo · **Commit:** `8ac196e` (2026-11-12) · **Mode:** rescore · **Rubric:** v2
**Previous runs:** full on `e412d55` (2026-11-12), 6.9/10. Rescore 1 on `53467c9` claimed 9.3, reconciled to 8.8.
Rescore 2 on `5b6ccef` claimed 9.2, reconciled to 8.9. Rescore 3 on `2343bc8` claimed 9.3, reconciled to 8.9 by
independent check 4. Rescore 4 on `55e1931`: **8.9** (EV-1r partly fixed). This report starts from 8.9. Nothing is
deployed on any network: deploy verification is readiness only. Frontend (`web/`) is out of scope except the key
handling of the exit and enclave-auth wiring. Public copy sha: none yet (the public repo does not exist).

Rescore rules: every open finding re-checked against the current code, scans and tests re-run, every rubric line
re-graded. No new hunting; the four commits since rescore 4 (`1b0b67c`, `c91949f`, `090cf03`, `8ac196e`) are credited
only for what they were shown to close, and the EV-1r fix was checked the same way rescore 4 checked `55e1931`.
No point rests on a GitHub CI run: none has happened.

## Verdict

**Grade: 8.9 / 10.** Weighted 9.125, capped at 8.9 by one open Medium (EV-1s). **Change from rescore 4: 0.**

Commit `090cf03` closes EV-1r as it was written: the rescore-4 PoC (500 self-registered keyed masters, junk with the
correct MAC from two addresses) now costs **5,160 recoveries** (1,200 at once, 3,960 through the slow lane) and
114,840 answers of 429, down from 120,000 recoveries and zero 429.

The same commit opens a new Medium. The new keyed per-client, per-/48 and global budgets are shared by every key
holder, and anyone can be a key holder. A stranger with keyed masters of their own spends the global budget (6,000 a
minute), which sends **every** keyed owner's correct request to the slow lane, and with more sources than the lane
holds (4,096) the stranger's newer arrivals displace the owner there. Fix-check PoC: an unrelated honest keyed owner's
brake is answered **429 on 5 of 5 tries** while the flood continues. With the keyed tiers switched off (the `55e1931`
behaviour) the same run gives the owner 200 on the first try. So the fix for the recovery cost took away the
property the request key was added for (R1v): a keyed owner could not be slowed by anyone without that master's key.

The single most important fix: keep the shared keyed tiers, but stop a few addresses from holding the whole lane and
give a keyed master with a clean record its own way in (Path item 1). With that shown closed the weighted score is
9.305 and no cap binds.

## Findings

| ID | Sev | Status | Evidence on `8ac196e` |
|---|---|---|---|
| EV-1s Shared keyed tiers let a key-holding stranger push keyed owners out of the slow lane | Medium | **open (new, from the EV-1r fix)** | Detail and PoC below |
| EV-1r A keyed master's failures are not bounded per client or overall | Medium | **fixed** | rescore-4 PoC: 5,160 recoveries (was 120,000); `ev1r-tiers-many-masters.test.ts` 3 pass; `ev1r-keyed-fail-budget.test.ts` pass |
| R1v Owner's own-source flood pushes the owner's brake out of its slow-lane share | Medium | fixed | the own-source path stays closed (`r4-request-mac.test.ts` passes). The stranger path through the shared tiers is EV-1s |
| R1 Brake requests bypass the slow-lane cap | Medium | fixed | unchanged; `r1-brake-flood.test.ts` passes |
| ER-1 HIP-3 `xyz` dex never read | Medium | fixed | unchanged; `test_hl_xyz_dex_exit.sh`, `exit.hl-dex.test.ts` pass |
| ER-2 Exit allowances outside every gas budget | Medium | fixed | unchanged; `exit-allowance-ceiling.test.ts` passes |
| EV-1 Junk signatures for a live master run ecrecover (unkeyed path) | Medium | fixed | unkeyed control below: 1,200 recoveries, 118,800 × 429; `q3-ev1-ev3.test.ts` passes |
| FS-1 Arcus quiet-dip on a stale HL price | Medium | fixed | unchanged; `venue-price-match.test.ts` passes |
| R2r Pre-funded vaults fill the allowance ceiling | Low | accepted | `app/src/relayer/service.ts` unchanged. SECURITY.md item 8 (decision D34) |
| EV-4 Operator can roll sealed state back | Low | accepted | `app/src/enclave/sealer.ts` unchanged. SECURITY.md item 9 now names the request-key index (decision D34) |
| FS-2 Attested compose hash does not bind the image | Low | accepted (partly fixed) | See "FS-2 decision" below. SECURITY.md item 10 |
| R2 Allowance recycled to oneself | Low | fixed | unchanged; `exit-allowance-recycle.test.ts` passes |
| ER-3 Signer failure reads as "nothing left" | Low | fixed | unchanged; `test_signer_fail_exit2.sh` passes |
| EV-2 Malformed 200 venue read as a flat book | Low | fixed | unchanged; `unreadable-book.test.ts` passes |
| EV-3 v-rewritten signature replays | Low | fixed | unchanged; `q3-ev1-ev3.test.ts` passes |
| EVM-1 Deploy skip trusts the recorded codehash | Low | fixed | unchanged; `test_deploy_skip_follows_build_and_config.sh` passes |
| slither reentrancy-balance on swap/fundVenue | Info | false-positive | suppressed inline with the reason |
| gitleaks generic-api-key hits | Info | false-positive | allowlisted exact values; 140 commits clean |

### EV-1s. Medium: the shared keyed tiers let a key-holding stranger push every keyed owner out of the slow lane

- id: `offchain|app/src/enclave/api.ts|keyed-global-tier-displaces-owner`
- location: `app/src/enclave/api.ts:285-289` (`keyedFailKeys`, the `k-ip`, `k-48`, `k-all` tiers), `:328-334`
  (reservation, else the slow lane), `:255-264` (a newcomer displaces the oldest waiter when the lane is full)
- path:
  1. Anyone signs `POST /v1/masters/<own address>/agents` with a `reqKey` (`api.ts:359`, `:372`): 10 new masters per
     client per day, 500 per hour overall. No funds and no approved agent are needed.
  2. The stranger sends junk signatures with the correct MAC for their own masters. Each one reserves a unit of
     `k-all` (`api.ts:288`; 6,000 a minute across every client, `limits.ts:72`). Ten sending addresses spend it.
  3. An honest keyed owner's correct request now finds `k-all` full, so it goes to the slow lane (`api.ts:329-333`)
     whatever its own per-master budgets hold. This applies to every keyed master and every route, the brake included.
  4. The stranger's requests past the tiers wait in the lane too, one source per (client block, master). With more
     than 4,096 sources (12 addresses × 500 masters = 6,000) the lane is full, and each arrival from a source with no
     waiter drops the oldest one-deep waiter (`api.ts:257-264`). The owner's lone waiter is dropped before the lane
     reaches it (a full lane takes 4,096 × 5 ms = 20.5 s to serve) and answers 429 (`api.ts:334`).
  5. While the flood continues, every retry meets the same end.
- trigger: anyone; needs self-registered keyed masters (step 1) and a steady flood. In the PoC: 500 masters, 12
  sending addresses, one junk request per source per owner try (6,000 requests; about 300 a second sustained is enough
  to cover a 20.5 s lane cycle). The smallest flood that works was not measured.
- impact: griefing, service-wide. Every keyed owner's enclave request waits up to 20.5 s, or is refused for as long as
  the flood lasts; the brake (reduce-only) is among them. No funds move, and exits at the vault and the venues do not
  depend on the enclave. Rated like R1 and R1v (griefing, unprivileged, normal state): Medium.
- already handled? The code comment at `api.ts:222-225` names the displacement case for the lane in general. On
  `55e1931` a keyed master reached the lane only through its own key holder's failures, so the case could not be
  turned on a keyed owner by a stranger. `090cf03` removed that. SECURITY.md does not list it.
- evidence: fix-check PoC `zz-rescore5-displace.test.ts` (production default limits, real recovery, injected clock):
  **owner's brake 429, 429, 429, 429, 429; brake not set**; attacker sent 42,000, 6,000 recoveries.
  Control A (the flood stops once the owner has asked): 200 after 20,480 ms of lane time, brake set.
  Control B (keyed tiers switched off, which is the `55e1931` behaviour; same continuing flood): **200 on the first
  try**, brake set.
  PoC file: `.audit-grade/pocs/zz-rescore5-displace.test.ts` (copy into `app/test/enclave/`, then
  `bun test ./test/enclave/zz-rescore5-displace.test.ts` in `app/`).
- fix (the recovery bound of EV-1r must stay):
  1. Bound lane waiters per client block across all masters (for example 16), so a handful of addresses can never
     hold the lane or displace others; an owner then loses a place only to a flood from thousands of client blocks.
  2. Let a keyed master with no failure in the current window pass the shared tiers through a small allowance of its
     own (for example one recovery a minute per master, under its own global ceiling), so an owner who has sent no
     junk is not queued behind a stranger's.
  3. Or accept it in SECURITY.md with the reason: that scores −0.4 instead of −1.2 and lifts the cap.
- regression test: the PoC above with the owner's first try expected 200 under a continuing flood, plus the
  `ev1r-tiers-many-masters` bound (recoveries at most the tiers plus the lane).

### EV-1r, re-run on `8ac196e`

| PoC | On `55e1931` (rescore 4) | On `8ac196e` |
|---|---|---|
| Rescore-4 PoC, keyed: 500 self-registered masters, 120,000 junk with the correct MAC from two addresses | 120,000 recoveries, zero 429 | **5,160 recoveries** (1,200 at once, 3,960 through the slow lane), 5,160 × 401, **114,840 × 429** |
| Rescore-4 PoC, control: same masters without a request key | 1,200 recoveries, 118,800 × 429 | same: 1,200, 118,800 × 429 |
| `ev1r-tiers-many-masters.test.ts` (new regression test, 3 tests) | not present | 3 pass: keyed 1,200 at once, 5,160 total; unkeyed 1,200; an honest keyed owner's brake 200 after 4,096 lane pumps (20,480 ms), flood not continued |
| `ev1r-keyed-fail-budget.test.ts` (regression test from `55e1931`) | pass | pass |

Six files together (the PoC, both EV-1r tests, `r4-request-mac`, `r1-brake-flood`, `q3-ev1-ev3`): 37 pass, 0 fail.
The keyed recovery bound is now 600 a minute per address, 6,000 a minute overall, plus the lane at 200 a second.

### FS-2 decision (accepted Low, stays accepted)

What `8ac196e` shows, verified in this run:
- `app/compose.yaml` names the enclave image by digest and no longer builds it; `app/app-compose.json` embeds that
  file byte for byte (`scripts/enclave/app-compose.sh --check` passes, compose hash `333ac7cf…021cef`).
- `scripts/enclave/build.sh --prove`: two builds with no cache gave the same digest, `sha256:dc38351c…fc4889`, and
  `--check` confirms it is the pinned one. `compose.test.ts` refuses a tag, an unpinned base image or an install with
  package scripts.

What it does not show, as SECURITY.md item 10 says itself: the pinned digest is the `linux/arm64` build under a local
name with no registry. A TDX host needs the `linux/amd64` image, pushed and re-pinned, which changes the measured
compose hash; and no real quote has been verified (`attest-check.sh` prints that a simulator quote is not TDX). The
compose file a real host would measure does not exist yet, so the binding is not shown for the thing that will be
attested. Strictly: not `fixed`. It is stated in SECURITY.md with a reason, so it stays **accepted, −0.1**. It
becomes fixed when the amd64 digest under a registry name is pinned and `build.sh --check` passes for it.

**Leads (no deduction):**
- The request key never rotates on renewal (carried from rescore 4).
- `reqKey` is still optional on `/agents` (carried). The shipped web client always sends it.
- `scripts/ci-local.sh` has 14 steps; `.github/workflows/ci.yml` has no step for `scripts/sync/test_sync_public.py`,
  the shell tests, `scripts/enclave/build.sh --check` or `scripts/fork/run.sh`.
- `check-deploy.sh` does not read back registry listings or router plans (carried).
- The SECURITY.md registry row does not name `queueDelay` or the two-step ownership handoff (carried).

## Verified this run

| Item | Result |
|---|---|
| `bash scripts/ci-local.sh` (isolated worktree at `8ac196e`) | all 14 steps ok: forge, sdk install/test/tsc, app install/test/tsc, web install/vitest/build, slither, semgrep, sync-test, gitleaks |
| Contracts | `forge test`: 21 suites, 137 passed, 0 failed, 20 skipped (fork, no RPC). No contract file changed since `53467c9` |
| sdk / app / web | sdk 86 pass, 0 fail (16 files). app 641 pass, 10 skip, 0 fail (152 files). web vitest 269 pass (27 files) |
| Sync script | `python3 -I scripts/sync/test_sync_public.py`: 18 tests, OK |
| Shell tests | 31 of the 34 `test_*.sh` scripts in `scripts/deploy/test` and `scripts/exit/test` run (new: `test_doctor.sh`), 31 passed, 0 failed; the 3 with "fork" in the name were not run (no RPC) |
| Coverage (lines, in-scope core) | app `src/` 4267/4489 = 95.05% (`bun test --coverage --coverage-reporter=lcov`, `src/` only; `enclave/api.ts` 393/406). sdk `src/` 446/458 and contracts 521/537 reused (unchanged). Combined 5234/5484 = **95.4%** |
| Invariants | unchanged contracts; the rescore 1 runs at 102,400 calls each stand |
| Mutation | unchanged contracts; 79/80 killed (98.8%) stands |
| Static analysis | slither: 36 contracts, 46 results, 0 High. semgrep p/default: 187 rules, 261 files, 0 findings |
| Enclave image | `build.sh --prove`: both no-cache builds `sha256:dc38351c…fc4889`; `--check` matches the pin; `app-compose.sh --check` passes |
| Fork run script | `scripts/fork/run.sh` is in the repo and named in the README. Not run here (it needs a mainnet RPC), and its private report earns nothing. The fork/integration point was already held |
| Hygiene scan | no new hit in the 32 changed files: no invisible Unicode, no workflow change, no agent config, no package manifest or lockfile change; new base images pinned by digest, the simulator source by commit |
| Secrets | gitleaks over 140 commits: no leaks |
| CI on GitHub | never run; no point awarded for it |
| Live check | not deployed |

## Score

| Cat | Score | Weight | Weighted | Δ vs rescore 4 | Why (each point with its evidence) |
|---|---|---|---|---|---|
| A | 10.0 | 35% | 3.500 | 0 | 10 − 0. No open contract finding |
| B | 8.5 | 15% | 1.275 | 0 | 10 − 1.2 (EV-1s open) − 3 × 0.1 (R2r, EV-4, FS-2 accepted in SECURITY.md items 8 to 10). EV-1r fixed: 0 |
| C | 9.0 | 15% | 1.350 | 0 | Build and tests pass 1.5. Coverage 95.4% 1.5. Negative tests 1.0. Fuzz 1.0. Stateful invariants ≥100k calls 2.0. Mutation 98.8% 1.0. Fork/integration 1.0. Symbolic **0**. CI on push/PR **0** (never run on GitHub) |
| D | 9.0 | 10% | 0.900 | 0 | Authorities listed 1.5. Safe plus 2-day delay 1.5. Not upgradeable 1.5. Exits open while delisted or revoked 1.0. Setters bounded 1.0. Deploy scripts 1.0. Post-deploy checker 1.5. Monitoring and pause runbook **0** (none in the repo; `doctor.sh` is a wallet check, not monitoring) |
| E | 10.0 | 5% | 0.500 | 0 | Lockfiles and frozen installs 2.0 (the image install is now `--frozen-lockfile --ignore-scripts`). Exact pins 1.5. No reachable advisory 2.5. Install controls 1.5. Sources named with version or commit 1.0 (`THIRD_PARTY.md`; simulator commit `bb80091`). Submodules 0.5. Toolchains 1.0 |
| F | 7.5 | 10% | 0.750 | 0 | No secrets 3.0. Env 0.5. CI builds and tests **0**. Static analysis in CI **0**. Actions hardened 1.5. LICENSE plus SECURITY.md with accepted-risk list 1.0. Deterministic toolchain 1.0. Dev-env hygiene 0.5 |
| G | 8.5 | 10% | 0.850 | 0 | README 1.5. Architecture 1.5. Invariants linked 2.0. Threat model 1.5. Doc comments on every external **0**. Addresses (pre-launch) 1.0. Audit history 1.0. Scope list and tag **0** (no tag) |
| **Total** | | | **9.125 → 8.9** | **0** | Cap 8.9: one open Medium |

Arithmetic: 0.35×10.0 + 0.15×8.5 + 0.15×9.0 + 0.10×9.0 + 0.05×10.0 + 0.10×7.5 + 0.10×8.5
= 3.500 + 1.275 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.125, rounded down to 9.1, capped at 8.9.

Caps checked: open Critical none; leaked secrets none; open High none; tests pass; nothing live; stateful invariants
present; **open (not accepted) Medium: EV-1s, cap 8.9 binds**; full run on record within 30 days (`e412d55`, same day).

## Path to 9+ (ranked by points per hour)

| # | Change | Size | Points | Projected |
|---|---|---|---|---|
| 1 | EV-1s: bound lane waiters per client block and give a clean keyed master its own way past the shared tiers, with the continuing-flood regression test. (Accepting it in SECURITY.md instead: B 9.3, 9.245 → 9.2) | S | +0.4 (cap lifted, B +1.2) | 9.305 → 9.3 |
| 2 | Signed tag on the audited commit | S | +0.05 | 9.355 → 9.3 |
| 3 | Create the public copy and get its first GitHub CI run green (F CI 1.5 + static analysis 1.0, C CI 0.5) | M | +0.325 | 9.680 → 9.6 |
| 4 | Monitoring of role, listing and delay events, relayer runway and feed staleness, plus a pause runbook with contacts, in the repo | M | +0.10 | 9.780 → 9.7 |

Later:
- doc comments on every external function (L, +0.10);
- Halmos checks on `valueUsd6`, `amountForUsd6` and `_spend` (M, +0.075);
- FS-2: pin the amd64 image under a registry name (+0.015); EV-4 or R2r fixed instead of accepted (+0.015 each).

Not graded but due before launch:
- an epoch in the request-key derivation so a renewal can rotate it;
- make `reqKey` required on new agent approvals;
- the sync test, the shell tests and `build.sh --check` in `ci.yml`;
- a real TDX quote checked end to end;
- a testnet proof of the `sendAsset` exit move;
- check-deploy reading back the listings.

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md (rescore 5). Fix EV-1s in app/src/enclave/api.ts without losing the EV-1r bound: (1) cap
slow-lane waiters per client block across all masters, so a few addresses cannot fill the lane or displace others;
(2) let a keyed master with no failure in the window pass the shared keyed tiers through its own small allowance under
a global ceiling. Port the rescore-5 PoC as a regression test: 500 keyed masters, 12 sender addresses, a flood that
continues after the honest keyed owner sends the brake: the owner's first try is 200 and the brake is set; total
recoveries stay within the tiers plus the lane. Keep ev1r-tiers-many-masters, ev1r-keyed-fail-budget, r4-request-mac
and r1-brake-flood green. Then: a signed tag on the audited commit; the sync test in ci.yml. One signed commit each,
no AI names. Tests run on mocks only; never sign or broadcast on chain. Then run crypto-audit-grade rescore.
```

**Independent check (Step 9):** not required for this run (8.9, does not cross 9.0).

---
An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.
