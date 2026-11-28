# Subrosa: Audit (rescore, Elysium build)

**Repo:** private dev repo · **Commit:** `86bceb1` (2026-11-28, `main`) · **Public copy:** `f1db659` (the sync of
`86bceb1`) · **Mode:** rescore (picked by the rule: the last report, the full run on `e670266`, is 1 day old) ·
**Rubric:** v2
**Grader of record:** this report's author. One grader for this round; the number below is the round's grade.
**Follows:** delta review `docs/reports/delta-review-2026-11-28.md` (private docs) over `e670266..e0e47c1`, findings
DR-1 (Medium) and DR-2..DR-4 (Low). DR-1..DR-3 are fixed on `main` with tests (re-checked below); DR-4's code is not on
`main` (it lives only on the unmerged update queue, which this run does not grade).
**Previous runs:** full 9.1 on `e670266` (2026-11-27; the independent check's 9.105 is reconciled below; the report is
kept as `history/REPORT-full-e670266.md`). Rescores 1-12 on the Robinhood Chain build are in `history.tsv`.
**Rounds:** Elysium grading round 2 (full `e670266`, then this rescore). `ls docs/reports | grep -c round` = 0;
`MAX_FIX_ROUNDS=3` is not reached and no review or fix lane was spawned by this run.
**Deployment:** nothing from this commit is deployed. Elysium mainnet 99901: not deployed. Testnet 99801: deferred (D61).

## Verdict

**Grade: 9.3 / 10 (weighted 9.350), provisional.** No cap applies (no open Critical, High or Medium; the full run on
`e670266` is within 30 days; nothing is live). Change since the reconciled full run: +0.245.

It stays provisional for two reasons:
1. The step 9 check by a fresh agent has not run on `86bceb1` (this grader cannot spawn one). The skill forbids quoting
   a 9.0+ grade as final until it is in and reconciled.
2. **Delta review gap.** The delta review ends at `e0e47c1` plus the fix branch (merged at `0715750`). The 23 commits
   `0715750..86bceb1` (321 files, +3911/-1528) were not delta-reviewed: the layout move, the region gate removal (D67)
   in relayer, enclave, sdk and web, WalletConnect in web, and a new 764-line MCP server in `app/src/mcp/` whose
   `sbr_prepare_*` tools build unsigned owner transactions (open vault, set policy, revoke, withdraw). That last part is
   the judging guide's "trusted off-chain component that can make users sign things" case. Rescore mode does no new
   hunting. Scans, tests, coverage and the 45 MCP tests ran over this code, but no reviewer has read it. Run a delta
   review of `0715750..86bceb1` before the release gate uses this grade.

## Findings

No open Critical, High, Medium or Low. One open Info.

### CI-1. Info (open): the sdk tests import app source, so the public CI sdk job fails on this commit
- id: supply-chain|sdk/test/gcm-tag-length.test.ts|cross-package-test-import
- location: `sdk/test/gcm-tag-length.test.ts:3` imports `app/src/enclave/sealer.ts`, which now loads `app/src/config.ts`
  (zod). The CI `sdk` job installs only the sdk packages.
- evidence: the public CI run on `f1db659` fails the `sdk` job with "Cannot find package 'zod' from app/src/config.ts"
  (1 fail, 1 error). All other jobs pass (contracts, app, web, site, repo, slither, semgrep, gitleaks). Reproduced on a
  clean `git archive` of `86bceb1` (sdk installed alone). `ci-local.sh` passes because the full checkout has the app
  packages installed. No product code is affected, so this is not a security finding. It costs the CI points below.
- fix: give the sdk test its own copy of the AEAD helper (or a shared module with no app deps), or install app deps in
  the sdk job. Then get one green run.

### Closed this round

| Id | Severity | Status on `86bceb1` | Evidence |
|---|---|---|---|
| PI-3 | Low | **fixed** | `61c7252`: SECURITY.md "If Elysium will not take your transactions (forced inclusion)", README pointer, `exit.sh --forced-inclusion`; `app/scripts/exit/test/test_exit_guide.sh` passes |
| DR-1 | Medium | **fixed** | `9df4c6d`: the relayer answers dust with its own `dust` code (400, self-submit hint); the exit keeps it to that one step (`OWN_STEP_CODES`). `web/test/wiring/exit.dust.test.ts`: 0.001 USDC in the first vault, the second vault's withdraw is still relayed, plus a control. Passes in web vitest 410/410 |
| DR-2 | Low | **fixed** | `ca5ebb5`: the reduce-only ask is always sent (5 s bound); `exit.nothing-to-stop.test.ts` DR-2 case and control pass |
| DR-3 | Low | **fixed** | `8b90794`: a persisted nonce more than a day ahead is reseeded from now; `nonce.test.ts` DR-3 case passes. Info: `onReseed` has no caller in `app/src`, so a reseed raises no alert |
| DR-4 | Low | not on `main` | `RELAYER_MIN_TIP_GWEI` does not exist on `86bceb1` (`git grep` empty). It carries to the update queue's own delta review |
| P-I-03 leads L1, L2 | Info | fixed | `7405565` (`--to` contract warning), `b3730c8` (guide default ships) |

### Carried accepted risks (re-checked, still in SECURITY.md)
PB-1 (accepted Low, "Signed actions and held signatures", unchanged since `e670266`), ADM-1 (accepted Medium, risk 11),
EV-1u (risk 11), R2r (risk 8), EV-4 (risk 9), FS-2 (risk 10). `contracts/src` is byte-identical to `e670266`.

**Leads and Info (no deduction):** the 6 mutation survivors are unchanged (AgentVault 64, 145, 151, 206;
PythPriceSource 33; Factory 153 assembly annotation). The sdk dev-only `tmp` advisory via `solc` is unchanged and not
reachable. The local runner uses bun 1.4.5, while the repo pins 1.4.4.

## Verified this run

All runs were on an isolated worktree of `86bceb1` (branch `audit/rescore-2`), plus a separate scratch copy for mutation.

| Item | Result |
|---|---|
| `ci-local.sh` | **31 of 31 steps ok** (forge, forge-deep, sdk, app, admission model, tsc, mcp 45, web build + vitest 410, site, slither, semgrep, sync, token-CA, invariant rows, monitor 19, hygiene, README deployments, gitleaks) |
| Contracts | 23 suites, 167 passed, 0 failed, 3 skipped (fork). Fork suite against the public Elysium RPC: 3 of 3 passed |
| App / SDK | app 756 pass, 6 skip, 0 fail (143 files); sdk 82 pass, 0 fail; mcp 45 pass |
| Shell suites | deploy, exit, timelock, wallets, usage: **61 passed, 0 failed** (`evidence/shell-suites-86bceb1.txt`) |
| Fork run | `app/scripts/fork/run.sh` on Elysium mainnet state, local anvil: **121 of 121 passed** (`evidence/fork-run-86bceb1.md`) |
| Coverage (lines) | contracts 538/541 = 99.45%; app 4790/5032 over loaded files, plus 15 files no test loads (about 338 lines, counted uncovered); sdk 396/407 plus 2 unloaded files. Combined **5724/6332 = 90.4%** (`evidence/coverage-86bceb1.txt`) |
| Invariants | deep profile: 3 invariants, 256 runs x 500 = 128,000 calls, 0 reverts |
| Mutation | seed 7, 80 mutants over AgentRegistry, PythPriceSource, AgentVault, AgentVaultFactory: **killed 68, survived 6, did not compile 6**. Score = 68 / (68 + 6) = **91.9%** (`evidence/mutation-86bceb1.txt`). This settles REPORT 74/80 vs BACKLOG 68/74: 68/74 is right; the 74 counted the 6 build failures as kills |
| Static analysis | slither `--fail-high` ok (45 results, informational); semgrep 0 findings |
| Secrets | gitleaks over all refs, 829 commits: no leaks. Hygiene scan: only labelled test keys; no bidi Unicode; no agent configs |
| Advisories | `bun audit`: app 0; sdk 1 High + 1 Low in dev-only `tmp` (not reachable) |
| Public CI | run 46161693375 on `f1db659`: every job passes except `sdk` (CI-1). The previous green run (46126392125) was on `4c972eb`, the copy of `e0e47c1` |

## Score

| Cat | Score | Weight | Weighted | Change vs full (reconciled) | Why |
|---|---|---|---|---|---|
| A | 9.9 | 35% | 3.465 | 0 | 10 - 0.1 (PB-1 accepted Low). `contracts/src` unchanged |
| B | 9.2 | 15% | 1.380 | +0.3 | 10 - 0.4 (ADM-1 accepted Medium) - 4 x 0.1 (EV-1u, R2r, EV-4, FS-2 accepted Lows). PI-3 and DR-1..3 fixed |
| C | 8.7 | 15% | 1.305 | 0 | Build + tests 1.5 (isolated run). Coverage 90.4% 1.2. Negative 1.0. Fuzz 1.0. Invariants 2.0. Mutation 91.9% 1.0. Fork 1.0 (run here). Symbolic **0**. CI on push **0** (red on this commit, CI-1) |
| D | 10.0 | 10% | 1.000 | +0.1 | As before 9.0, plus monitoring 1.0. The watcher alerts on the relayer HYPE balance and runway (`a5c7009`, `relayer-balance.test.ts`). Roles, queues, Safe powers, outflows and stale prices are covered. The contact is GitHub private reporting (`53d953b`), with the Safe signers acting per RUNBOOK-TIMELOCK. No keeper runs in W1 |
| E | 10.0 | 5% | 0.500 | 0 | Unchanged items, re-checked: frozen lockfiles, exact pins on viem/hono/zod/postgres, `minimumReleaseAge` 7 days, no reachable High |
| F | 8.5 | 10% | 0.850 | +0.1 | Secrets 3.0, env 0.5, CI build/test **0** (CI-1), static analysis in CI 1.0 (slither and semgrep jobs passed on `f1db659`), Actions hardened 1.5, LICENSE + SECURITY.md 1.0, pins 1.0, dev env 0.5 |
| G | 8.5 | 10% | 0.850 | 0 | Unchanged: NatSpec on every external function **0**, signed tag on the audited commit **0** |
| **Total** | | | **9.350 -> 9.3** | +0.245 | no cap binds |

Arithmetic: 0.35x9.9 + 0.15x9.2 + 0.15x8.7 + 0.10x10.0 + 0.05x10.0 + 0.10x8.5 + 0.10x8.5
= 3.465 + 1.380 + 1.305 + 1.000 + 0.500 + 0.850 + 0.850 = 9.350, rounded down to **9.3**.

Caps checked: no open Critical, High or Medium. No leaked secrets. Tests pass in the isolated run. Funds code has
stateful invariants. Nothing is live. The rescore cap (no full or quick run within 30 days) does not apply, because the
full run on `e670266` is dated 2026-11-27. The CI red on `f1db659` is a cross-package test import, not a failing
behaviour. It is scored on the CI items and not as the "tests fail" cap. A reader who counts it as a test failure
applies the 6.0 cap. CI-1 is the cheapest fix and removes that reading.

## Deploy verification
Not deployed. Readiness is unchanged from `e670266` (`check-deploy.sh`, Safe signer set required on 99901, `deploy.sh`
refuses zero owners). The 99901 rehearsal on the current scripts is still owed before the gate.

## Path to 9.5+ (ranked by points per hour)

| # | Change | Size | Points | Projected |
|---|---|---|---|---|
| 0 | Delta review of `0715750..86bceb1` (MCP server, D67, WalletConnect, layout) | M | 0 (precondition) | 9.350 |
| 1 | CI-1: sdk test stops importing app source; one green public run | S | +0.225 (F +1.5, C +0.5) | 9.575 -> 9.5 |
| 2 | Signed tag on the audited commit, named in AUDIT-SCOPE.md | S | +0.05 | 9.625 -> 9.6 |
| 3 | Line coverage to 95%: tests that load `statements/verify.ts`, `statements/main.ts`, `bin/*` | M | +0.045 | 9.670 -> 9.6 |
| 4 | NatSpec on every external function | M | +0.10 | 9.770 -> 9.7 |

Later: Halmos on the vault cap and registry maths (+0.075), kill the 6 mutation survivors (no points; already over
80%), PB-1 split nonces (+0.035), ADM-1 and the accepted Lows fixed rather than accepted.

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md. On a branch from 86bceb1: (1) CI-1: sdk/test/gcm-tag-length.test.ts must not import
app/src (move the AEAD helper to a module with no app deps, or test it in app/); prove it with a clean `git archive`
of sdk alone: bun install --frozen-lockfile && bun test. (2) Wire NonceSource onReseed to an ops alert, with a test.
(3) Tests that load statements/verify.ts and statements/main.ts. One signed commit each, no AI names, no keys, no
transactions. Run .github/scripts/ci-local.sh and report the tip sha.
```

## Independent check (step 9)

**Full run `e670266`: done and reconciled.** A separate agent got 9.105 against the grader's 9.150 (delta 0.045). Its
correction C1 is adopted: C coverage 1.5 -> 1.2, because bun's lcov leaves out the files no test loads. It also found
that the mutation tool counted build failures as kills. That was fixed in `f51242c`, and the re-run here gives 68/74.
Its leads L1 and L2 are fixed. The grade of record for `e670266` is **9.1 (9.105)**. The `history.tsv` row was added.

**This rescore `86bceb1`: not yet independent.** The grader re-read the rubric against the cited evidence once. It
re-checked D monitoring (test and SECURITY.md lines), F static analysis (job results of run 46161693375) and C
invariants (forge-deep log), and found no Medium+. That is a self-check, not step 9. A fresh agent must (a) recompute
the grade from this report, (b) try to refute the DR-1 closure and the CI-1 treatment (CI items vs the tests-fail cap),
and (c) read the MCP `sbr_prepare_*` tools. Until then, 9.3 is not quoted as final.

---
An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.
