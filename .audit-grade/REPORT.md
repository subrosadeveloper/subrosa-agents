# Subrosa: Audit (rescore, Elysium build, independent check reconciled)

**Repo:** private dev repo · **Commit:** `b8aaef7` (2026-11-28, `main`) · **Public copy:** `bc7b620` (the sync of
`b8aaef7`) · **Mode:** rescore, with the step 9 independent check · **Rubric:** v2
**Grader of record:** the rescore of `86bceb1` (9.3 provisional, kept as `history/REPORT-rescore-86bceb1.md`), carried
to `b8aaef7` and recomputed there by the independent check. The number below is the reconciled grade.
**Follows these delta reviews (private docs):**
1. `docs/reports/delta-review-2026-11-28.md`, range `e670266..e0e47c1` plus the update queue: DR-1 (Medium), DR-2,
   DR-3, DR-4 (Low).
2. `docs/reports/delta-review-2-2026-11-28.md`, range `0715750..df43921` (layout move, region removal D67, the keyless
   MCP server, the EIP-6963 / WalletConnect picker, security/ docs): DR2-L1..DR2-L5 (Low), DR2-I1..I6 (Info). This
   closes the "delta review gap" the `86bceb1` rescore flagged.
3. The fix range `df43921..b8aaef7` (`fde40d3`, `2317799`, `d702fc4`, `6dfb01d`, `d4a4bae`, `119ef4f`, `b8aaef7`) was
   read by the independent check (below).
**Previous runs:** full 9.1 (9.105 reconciled) on `e670266` (2026-11-27, `history/REPORT-full-e670266.md`); rescore
9.3 provisional on `86bceb1`. Rescores 1-12 on the Robinhood Chain build are in `history.tsv`.
**Rounds:** `ls docs/reports | grep -c round` = 0; `MAX_FIX_ROUNDS=3` is not reached; this run spawned no lanes.
**Deployment:** nothing from this commit is deployed. Elysium mainnet 99901: not deployed. Testnet 99801: deferred (D61).

## Verdict

**Grade: 9.5 / 10 (weighted 9.575).** No cap applies: no open Critical, High or Medium; the full run on `e670266`
(2026-11-27) is within 30 days; nothing is live. Change since the `86bceb1` rescore: +0.225 (CI-1 fixed: C +0.5,
F +1.5). The independent check agrees within 0.3 on both commits (below), so the grade is final.

What holds it below 9.6: no NatSpec on every external function (G 1.0), no signed tag on the audited commit (G 0.5),
no symbolic check on the core maths (C 0.5), coverage 90.5% not 95% (C 0.3), and the accepted risks in SECURITY.md
(A 0.1, B 0.8). The most useful next steps are the signed tag and NatSpec (Path items 1 and 3).

## Findings

No open Critical, High, Medium or Low. The independent check found nothing above Info.

### Closed since the last report (and re-checked on `b8aaef7`)

| Id | Severity | Status on `b8aaef7` | Evidence |
|---|---|---|---|
| CI-1 | Info | **fixed** | `f03fd4d`: the CI `sdk` job installs app deps for the two sdk tests that import app code. Public CI on `1746019` (copy of `df43921`, after the fix): 9 of 9 jobs green (run 46163540216) |
| PI-3 | Low | fixed | `61c7252` (as in the `86bceb1` report) |
| DR-1 | Medium | fixed | `9df4c6d`, extended by `2317799`: `web/src/wiring/exit.ts:84-93` `RELAYER_CODE_CLASS` maps `dust`, `no_value`, `not_relayed`, `too_costly`, `reverted` to `own_step`, which never sets `stalled` (`exit.ts:224-227`); unknown codes fail safe. `exit.dust.test.ts` and `exit.refusal-codes.test.ts` pass |
| DR-2 | Low | fixed | `ca5ebb5`: the reduce-only ask is always sent (5 s bound); `exit.nothing-to-stop.test.ts` passes |
| DR-3 | Low | fixed | `8b90794`: a nonce more than a day ahead is reseeded from now; `nonce.test.ts` passes. Info: `onReseed` has no caller, so a reseed raises no alert |
| DR-4 | Low | fixed, off `main` | its code (`RELAYER_MIN_TIP_GWEI`) is not on `main` (`git grep` empty); the fix is on the update queue branch (`app/src/relayer/env.ts:89-91` refuses a min tip above `MAX_FEE_GWEI`). No deduction here; the queue's own grade re-checks it |
| DR2-L1 | Low | fixed | `fde40d3`: a `/48` bucket (240/min), a process-wide in-flight cap (32, BUSY before any RPC), a per-call RPC ceiling (32, `RPC_BUDGET`, `retryCount: 0`), and `MCP_RPC_URL` must differ from `RELAYER_RPC_URL`. `app/test/mcp/dr2-limits.anvil.test.ts` passes |
| DR2-L2 | Low | fixed | `fde40d3`: `safeSymbol` returns a ticker of at most 16 of `[A-Za-z0-9._-]`, else null |
| DR2-L3 | Low | fixed | `d702fc4`: `web/tests/dist.banned.test.ts` can fail without a Vercel-only value |
| DR2-L4 | Low | fixed | `2317799`: the three per-step codes are `own_step`; the refusal-code contract test fails when the relayer gains an unclassified code |
| DR2-L5 | Low | fixed | `6dfb01d`: the MCP surface is in `security/THREAT-MODEL.md`, `security/AUDIT-SCOPE.md` and SECURITY.md |

### Carried accepted risks (re-checked in SECURITY.md on `b8aaef7`)
PB-1 (accepted Low, SECURITY.md:55 "Signed actions and held signatures", with its reason), ADM-1 (accepted Medium,
risk 11), EV-1u (risk 11), R2r (risk 8), EV-4 (risk 9), FS-2 (risk 10). `contracts/src` is byte-identical to `e670266`.

**Leads and Info (no deduction):** DR2-I1..I6 as in delta review 2 (the arbitrary `to` on `sbr_prepare_withdraw` is
the owner's own signed choice; the zod advisory is in web only). The 6 mutation survivors are unchanged. The sdk
dev-only `tmp` advisory is not reachable. New from the independent check: `inRange` (`app/src/net.ts`) only picks
rate-limit buckets, so a too-wide `MCP_TRUSTED_PROXIES` CIDR would let callers inside it pick their bucket through
X-Forwarded-For (operator config only, Info).

## Verified this run

All runs on the `audit/rescore-2` worktree rebased onto `b8aaef7` (only `.audit-grade/` differs from `main`).

| Item | Result |
|---|---|
| `ci-local.sh` | **30 of 30 steps ok** (`evidence/ci-local-b8aaef7.txt`) |
| Contracts | 23 suites, 167 passed, 0 failed, 3 skipped (fork). Fork suite against the public Elysium RPC: 3 of 3 passed (re-run here) |
| App / SDK / MCP / web | app 773 pass, 6 skip, 0 fail (145 files); sdk 82 pass; mcp 55 pass; web vitest 461/461 |
| Shell suites | 61/61 on `86bceb1` reused (`evidence/shell-suites-86bceb1.txt`); since then only a path edit in `timelock/ledger.sh` and its test |
| Fork run | 121/121 on `86bceb1` reused (`evidence/fork-run-86bceb1.md`): `app/scripts/fork`, `contracts/src`, `contracts/test` and `app/deployments` are unchanged since |
| Coverage (lines) | contracts 538/541 (reused, unchanged); app 4878/5109 over loaded files plus 15 unloaded files (351 est. lines, counted uncovered); sdk 396/407 plus 2 unloaded. Combined **5812/6423 = 90.49%** (`evidence/coverage-b8aaef7.txt`) |
| Invariants | deep profile: 3 invariants, 256 runs x 500 = 128,000 calls, 0 reverts |
| Mutation | reused from `86bceb1` (`evidence/mutation-86bceb1.txt`) because `git diff 86bceb1 b8aaef7 -- contracts/src` is empty. Kills only: 68 killed, 6 survived, 6 did not compile; 68/74 = 91.9%, and 68/80 = 85.0% even over every generated mutant. Either way >= 80% |
| Static analysis | slither `--fail-high` ok (45 informational results); semgrep 0 findings |
| Secrets | gitleaks over all refs, 940 commits: no leaks. Hygiene scan ok. `.audit-grade/` names no private repo, account or home path and holds no key |
| Advisories | unchanged from `86bceb1`: app 0; sdk dev-only `tmp` (not reachable) |
| Public CI | run 46168695798 on `bc7b620` (copy of `b8aaef7`): **9 of 9 jobs green**. Also green: 46163540216 on `1746019` (copy of `df43921`) |

## Score

| Cat | Score | Weight | Weighted | Change vs `86bceb1` | Why |
|---|---|---|---|---|---|
| A | 9.9 | 35% | 3.465 | 0 | 10 - 0.1 (PB-1 accepted Low). `contracts/src` unchanged |
| B | 9.2 | 15% | 1.380 | 0 | 10 - 0.4 (ADM-1 accepted Medium) - 4 x 0.1 (EV-1u, R2r, EV-4, FS-2 accepted Lows). DR2-L1, L2, L4 fixed |
| C | 9.2 | 15% | 1.380 | +0.5 | Build + tests 1.5. Coverage 90.49% 1.2. Negative 1.0. Fuzz 1.0. Invariants 2.0. Mutation 1.0. Fork 1.0. Symbolic **0**. CI on push 0.5 (green after CI-1) |
| D | 10.0 | 10% | 1.000 | 0 | Roles with holders, Safe + timelock, upgrade safety, pause with exits open, bounded setters, deploy scripts, `check-deploy.sh`, monitoring 1.0 (`app/scripts/monitor/watch.ts` owner, module, guard and outflow alerts; `security/INCIDENT-RUNBOOK.md`; contact in SECURITY.md "Contacts and monitoring") |
| E | 10.0 | 5% | 0.500 | 0 | Frozen lockfiles in CI, exact pins (viem 2.57.18, hono, zod, postgres), `minimumReleaseAge = 604800` in app/sdk/web plus bun's default-deny install scripts, no reachable High |
| F | 10.0 | 10% | 1.000 | +1.5 | Secrets 3.0, env 0.5, CI build/test 1.5 (CI-1 fixed, 9/9 green), static analysis in CI 1.0, Actions hardened 1.5 (every `uses:` on a full SHA, `permissions:` set, `github.event` only in `if:`, gitleaks checksum-verified), LICENSE + SECURITY.md 1.0, pins 1.0, dev env 0.5 |
| G | 8.5 | 10% | 0.850 | 0 | README 1.5, architecture 1.5, invariants linked to tests 2.0 (`security/INVARIANTS.md`, `check-invariants-rows` ok), threat model 1.5 (`security/THREAT-MODEL.md`, MCP included), NatSpec on every external function **0**, addresses 1.0 (pre-launch), audit history 1.0, readiness **0** (scope file, no signed tag) |
| **Total** | | | **9.575 -> 9.5** | +0.225 | no cap binds |

Arithmetic: 0.35x9.9 + 0.15x9.2 + 0.15x9.2 + 0.10x10.0 + 0.05x10.0 + 0.10x10.0 + 0.10x8.5
= 3.465 + 1.380 + 1.380 + 1.000 + 0.500 + 1.000 + 0.850 = 9.575, rounded down to **9.5**.

Caps checked: no open Critical, High or Medium; no leaked secret; build and tests pass (local and public CI); every
fund-holding module has stateful invariants; nothing is live; the full run on `e670266` is within 30 days, so the
rescore cap does not apply.

## Deploy verification
Not deployed. Readiness is unchanged from `e670266` (`check-deploy.sh`, Safe signer set required on 99901, `deploy.sh`
refuses zero owners). The 99901 rehearsal on the current scripts is still owed before the gate.

## Path to 9.7 (ranked by points per hour)

| # | Change | Size | Points | Projected |
|---|---|---|---|---|
| 1 | Signed tag on the audited commit, named in `security/AUDIT-SCOPE.md` | S | +0.05 | 9.625 -> 9.6 |
| 2 | Line coverage to 95%: tests that load `statements/verify.ts`, `statements/main.ts`, `bin/*` | M | +0.045 | 9.670 -> 9.6 |
| 3 | NatSpec on every external function | M | +0.10 | 9.770 -> 9.7 |

Later: Halmos on the vault cap and registry maths (+0.075), kill the 6 mutation survivors (no points; already over
80%), PB-1 split nonces (+0.035), ADM-1 and the accepted Lows fixed rather than accepted, an alert on `onReseed`.

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md. On a branch from b8aaef7: (1) NatSpec (@notice, @param, @return) on every external
function in contracts/src; (2) tests that load statements/verify.ts and statements/main.ts; (3) wire NonceSource
onReseed to an ops alert, with a test. One signed commit each, no AI names, no keys, no transactions. Run
.github/scripts/ci-local.sh and report the tip sha. The owner adds a signed tag on the audited commit.
```

## Independent check (step 9)

**Result on `b8aaef7`: 9.575, against the grader's own projection for this state of 9.575 (`86bceb1` report, Path
item 1, CI-1 fixed): delta 0.0. On `86bceb1`: 9.17 against 9.350, delta 0.18 (within 0.3). Reconciled; 9.5 is final.**

A fresh agent that had not seen the audit recomputed every category from the rubric on `b8aaef7` from its own runs
(ci-local 30/30, its own coverage script, the fork suite, gitleaks), then read this report.
- **Top 3 claims, tried to refute.** (1) *DR-1 is closed.* Confirmed: every relayer code is classified, unknown codes
  fail safe to "relayer", and the per-vault `busy` (`app/src/relayer/service.ts:371`) is charged only after the
  owner's signature matched, so an outsider cannot force it. (2) *No open Medium in B with the MCP server.* Confirmed on
  `b8aaef7`: the `sbr_prepare_*` tools simulate as the factory-recorded owner, check the vault against the pinned
  factory and implementation, and return unsigned data only. DR2-L1's amplification is now bounded per /64, per /48,
  process-wide and per call. (3) *D monitoring earns 1.0.* Confirmed (watcher alerts, incident runbook, contact).
- **Spot-checked points:** F Actions hardening 1.5 (no unpinned `uses:`, gitleaks checksum), E install controls 1.5
  (release age plus default-deny scripts), the A/B accepted-risk deductions (each id has its SECURITY.md entry and
  reason).
- **Correction for `86bceb1`, adopted into `history.tsv`:** DR2-L1, DR2-L2 and DR2-L4 were open Lows on that commit
  (and DR2-L5 arguably), so B is 8.0 there, not 9.2. Rescore mode does no hunting, and that report said so and asked
  for the delta review. All four are fixed on `b8aaef7`, so they change nothing in the final grade.
- **Medium+ hunt over `df43921..b8aaef7`:** none. One Info added (trusted-proxy CIDR width, above).

**Earlier: full run `e670266`.** Reconciled at 9.105 (C coverage 1.5 -> 1.2, and mutation build failures no longer
counted as kills, `f51242c`). Details in `history/REPORT-full-e670266.md` and `history/REPORT-rescore-86bceb1.md`.

---
An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.
