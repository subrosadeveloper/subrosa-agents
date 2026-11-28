# Subrosa: Audit (full, Elysium port)

**Repo:** private dev repo · **Commit:** `e670266` (2026-11-27, branch `port/elysium`) · **Mode:** full · **Rubric:** v2
**Grader of record:** this report's author. The step 9 independent check is run by a separate agent on the same commit
after this report lands (last section); the grade is not final for the release gate until that is reconciled.
**Previous runs:** full 6.9 on `e412d55` (2026-11-12); rescore 12 9.2 on `073edb8` (2026-11-25, Robinhood Chain build;
kept in `.audit-grade/history/REPORT-rescore12-073edb8.md`).
**Target change:** ported from Robinhood Chain (4663/46630) to Elysium (mainnet 99901, testnet 99801): 595 files changed
since `073edb8`. Every category was re-measured on this commit; nothing is carried over.
**Deployment:** nothing from this commit is deployed on any chain. Elysium mainnet: not deployed. Elysium testnet 99801:
deploy DEFERRED by owner decision D61 (no testnet HYPE). The old Robinhood testnet records are archived outside the repo
and no file in this commit names them, so they are not a deployment of this build. D is scored as pre-launch readiness.
Public copy sha: none yet. No point rests on a GitHub CI run: the workflow's runs on the private repo are skipped and
none has executed a job.

## Verdict

**Grade: 9.1 / 10.** No cap applies (no open Critical, High or Medium). Weighted 9.150.

The port is clean on-chain. The registry rewrite (fixed USD or one `IPriceSource`), the owner-less `PythPriceSource`,
the store-only HyperCore binding and the EIP-712 retarget hold up under a line-by-line read, with 99.45% line coverage,
128,000 invariant calls and a 92.5% sampled mutation score. Both port-review Mediums are closed on `e670266`, with
regression tests that pass here: P-I-01 (the exit missed HyperCore spot and other dexes) and P-J-01 (an owner Safe with
a module or guard was accepted). The grade sits below rescore 12 (9.2) because two port-review Lows are not fully closed
in the public tree. P-B-01 (held signatures outlive a direct revoke) is accepted in SECURITY.md. P-I-03 (the
forced-inclusion exit route) is written only in a private runbook. The fix worth the most points is a public copy with
a first green CI run (+0.325). The cheapest is publishing the forced-inclusion route (+0.045, S).

## Findings

### PI-3. Low (open): the forced-inclusion exit route is not in anything that ships
- id: offchain|scripts/exit/exit.sh|forced-inclusion-route-not-public
- location: `scripts/exit/exit.sh`, `SECURITY.md`, `README.md` (absence). The route exists only in the private runbook
  `docs/runbooks/exit-without-website.md` (lines 135-141), which is not part of the public copy.
- path: (1) the Elysium sequencer (Conduit) censors or stops; (2) the owner's exit calls (`withdraw`, `withdrawBySig`)
  cannot get in through the normal RPC; (3) the only way left is the HyperEVM delayed inbox, then
  `SequencerInbox.forceInclusion` after the delay; (4) no public file and no exit-script mode names that route, the
  inbox address or the wait.
- trigger: sequencer censorship or outage (exotic). impact: the owner's exit is delayed for anyone without the private
  guide. Nothing is lost and no one else can take the funds.
- evidence: `grep -rin "forced\|inbox"` over SECURITY.md, README.md, scripts/exit and web/src/pages finds nothing
  except an exit.sh line 349 comment about HYPE "forced in". Port review P-I-03; fixer A moved it to the private guide only.
- fix: copy the runbook's forced-inclusion section (addresses, `cast` lines, delay) into SECURITY.md or the README exit
  section, or add `exit.sh --forced-inclusion`, which prints the inbox calldata for each planned step.
- regression test: `scripts/exit/test/test_exit_guide.sh` asserts that the public guide names the inbox and the delay.

### PB-1. Low (accepted): a held bind or policy signature still lands after a direct `revoke()`
- id: evm|contracts/src/AgentVault.sol|held-sig-outlives-direct-revoke
- location: `contracts/src/AgentVault.sol` `revoke()` (a direct call uses no factory nonce);
  `AgentVaultFactory.setPolicyBySig`, `bindHyperCoreAccountBySig`
- path: the owner signs a `SetPolicy` (or `BindHyperCore`) and hands it to the relayer. Later the owner calls
  `revoke()` directly. Anyone holding the signature submits it before its deadline, and the agent is live again (or the
  binding is back).
- trigger: needs an unused signature the owner already gave out, still inside its deadline. impact: the re-armed agent
  is trade-only inside the owner's own caps. In W1 no adapter is listed, so it cannot swap at all. No funds can leave.
- accepted: SECURITY.md "Signed actions and held signatures" states the risk and the reason (a relayed withdraw already
  on its way must still land). `HeldSignatures.t.sol` pins the behaviour, and `exit.sh --direct` burns the nonce after
  the withdrawals (`f58503d`, `test_direct_burns_nonce.sh`).
- fix to lift it (optional): separate nonces for each action kind (withdraw vs policy/bind), so a direct revoke can kill
  the policy/bind nonce without cancelling a relayed withdraw.

### Closed this round (port review r1, re-checked here)

| # | Finding | Severity | Status on `e670266` | Evidence |
|---|---|---|---|---|
| P-I-01 | Exit never read HyperCore spot or dexes outside xyz/mkts; printed "nothing left" | Medium | **fixed** | `e61b499`, `a8edb74`. `hl_spot` reads spotClearinghouseState, moves USDC with a master-signed usdClassTransfer, and exits 2 when unreadable; `hl_dexes` reads `perpDexs` (exit.sh 431-500). `test_hl_spot_exit.sh` passes: with 500 USDC in spot it plans the move, executes it, then prints "nothing left"; held orders and non-USDC coins are STUCK. Web `exit.spot.test.tsx` passes |
| P-J-01 | `assert_safe` accepted an owner Safe with a module or guard | Medium | **fixed** | `900f78b`, `31510c0`. `safe_powers` checks getModulesPaginated, the guard slot and the fallback handler, and off 31337 the proxy and singleton codehash (lib.sh 141-191). check-deploy.sh runs the same check. The monitor alerts on EnabledModule, ChangedGuard, ChangedFallbackHandler and ExecutionFromModuleSuccess. `test_safe_powers_fork.sh` passes on a 99901 fork with real Safe 1.4.1 proxies |
| P-I-02 | Vault native HYPE unread | Low | fixed | `test_vault_native_hype.sh` |
| P-A-01, P-J-02, P-J-03 | W1 gate on symbol, not USDC address; queued assets unseen | Low | fixed | `959fbba`, `test_check_deploy_w1.sh`, `test_queue_listings_checks.sh` |
| P-J-04 | `is_local_rpc` prefix match | Low | fixed | `a8f4a8d`, `7d9b8c2`, `8b2e012`; both `test_is_local_rpc.sh`, `test_relayer_url_host.sh` |
| P-A-02, P-D-02 | Timelock and dust mutants survived | Low | fixed | `872f91c`; neither survives in this run's mutation sample |
| P-D-03 | Invariant runs mostly empty | Low | fixed | `1892b57`, `9c9134e`, `33d1280`; deep profile 128,000 calls, 0 reverts, afterInvariant passes |
| P-A-03, P-B-02, P-D-01, P-E-01 | Port trust docs, invariant row 6, fee-on-transfer/EIP-3009 tests | Low | fixed | `8c0f77a`, `6032a2f`; SECURITY.md trust assumptions; `check-invariants-rows.sh` passes |
| P-F-01, P-F-02, P-F-03 | Exit gas re-estimate, no-op binds relayed, relayer funding | Low | fixed | `93ed6ac`, `db0d785`; `bind-value.test.ts` (0 of 5 no-op binds relayed) |
| P-G-01, P-G-02 | Trading signer signs any typed data; keeper key test | Low | fixed | `460f0be` (L1Signer only), `ee71fd8` |
| P-H-01 to P-H-04 | Protect hedge strict view, tests, halted HIP-3, shared HL budget | Low | fixed | `570d49d`, `a914e71`, `47c765c`, `4fb8efe`; `must-close-halted.test.ts` |
| P-I-04 | 24 h copy and tests | Low | fixed | `a8edb74` |
| P-B-01 | Held signature outlives direct revoke | Low | **accepted** (PB-1 above) | |
| P-I-03 | Forced-inclusion route | Low | **open** (PI-3 above) | |

The fix status of each Low rests on its fix commit plus its named test passing in this run. Key lines were re-read for
both Mediums, P-B-01, P-H-03 (runner.ts 485-563) and P-J-04. The commits after the review merge (`aad8df1..e670266`:
runner halted close, statements core dex, doctor, timelock rehearsal, exit host parsing) were read in full. The
rehearsal refuses any RPC that is not local (`need_chain`) and sends only as unlocked anvil accounts.

### Carried accepted risks (unchanged by the port, still in SECURITY.md)
ADM-1 (accepted Medium, risk 11), EV-1u (risk 11), R2r (risk 8), EV-4 (risk 9), FS-2 (risk 10). The Arcus, Lighter,
Chainlink and Stock Token findings of earlier rounds no longer apply because that code is deleted (their ledger rows
stay `fixed`).

**Leads and Info (no deduction):**
- The exit, deploy, timelock, wallets and usage shell suites (58 tests, including both Medium regressions) run in
  neither `ci.yml` nor `ci-local.sh`. Add a `shell-tests` step to both.
- Mutation survivors (sampled, seed 7, 80 mutants): removing the `nonReentrant` check (AgentVault:64), the `SameToken`
  check (:145) or the `minOut == 0` check (:151); the ring-clear start (:206); one PythPriceSource constructor operator
  (:33); and a no-op change to an assembly annotation (Factory:153). Add a reentrant-adapter test and a same-token
  swap test. Mutants that fail to compile count as killed, as in earlier runs.
- CHANGELOG.md has no Elysium port entry and still describes Robinhood listings (4663, stock windows). The audit
  history point is still earned by the committed reports.
- THIRD_PARTY.md does not list `IPyth.sol`, an in-house interface that follows Pyth's `PythStructs.Price` layout. Name
  it like the other helpers.
- SECURITY.md's key table has no row for the keeper intent-signer key or the HyperCore `registrar`. Neither holds power
  in W1, and P-G-02 tests that the keeper key is absent from the runtime.
- Statements read the configured HIP-3 dex and the core dex, but not the Kinetiq dex or HyperCore spot. This affects
  reporting only; W1 maps no market to Kinetiq.
- The `sdk` dev dependency `solc@0.8.28` pulls in `tmp@0.0.33` (GHSA-ph9p-34f9-6g65 High, GHSA-52f5-9888-hmc6 Low). It is
  used only for the test-time compile and is not reachable from production code.
- The local runner used bun 1.4.5; the repo pins 1.4.4 (`packageManager`, `engines`).
- Slither: 45 results, all informational or by design (strict equality in zero checks, adapter return values the vault
  re-measures, missing zero-checks on owner-chosen addresses). `--fail-high` passes.

## Verified this run

| Item | Result |
|---|---|
| `ci-local.sh` on `e670266` | 19 of 19 steps ok: forge, forge-deep, sdk, app, admission model 200 seeds x 2,000 steps, tsc, web vitest 412, web and site build, slither, semgrep, sync test, invariant rows, monitor 16, gitleaks |
| Contracts | `forge test`: 23 suites, 167 passed, 0 failed, 3 skipped (fork tests; ci-local has no RPC). Fork suite with `ELYSIUM_RPC_URL` set to the public Elysium RPC: `ElysiumFork.t.sol` 3 of 3 passed (bridged USDC, vault lifecycle, subscription) |
| App / SDK | app 683 pass, 6 skip, 0 fail (143 files); sdk 87 pass, 0 fail |
| Shell suites | every `scripts/*/test/test_*.sh` (exit, deploy, timelock, wallets, usage) on an isolated copy of `e670266`, ports 49720-49799, forks of the public Elysium RPC: **58 passed, 0 failed** (`evidence/shell-suites-e670266.txt`), including `test_hl_spot_exit.sh`, `test_vault_native_hype.sh`, `test_safe_powers_fork.sh`, `test_direct_burns_nonce.sh` |
| Fork run | `SUBROSA_FORK_PORT=49710 /bin/bash scripts/fork/run.sh` on `e670266` (Elysium mainnet state at block ~11.88M, local anvil chain 31337): **117 of 117 passed** (`evidence/fork-run-e670266.md`); same count as the merged-c1cb210 run |
| Coverage (lines, in-scope core) | contracts `src/` minus mocks 538/541 = 99.45% (`forge coverage --no-match-path "test/fork/*" --no-match-coverage "(test\|mocks\|script)/"`); app `src/` 4305/4542 = 94.78%; sdk `src/` 409/420 = 97.38% (`bun test --coverage --coverage-reporter=lcov`, `src/` files only). Combined 5252/5503 = **95.4%** |
| Invariants / fuzz | `FOUNDRY_PROFILE=deep forge test --match-path "test/invariant/*"`: 3 invariants, 256 runs x 500 = 128,000 calls, 0 failures, 0 reverts; fuzz 256 runs; admission model (backend, model-based) 207 pass |
| Mutation | `mutation/mutate.py` on a scratch copy over AgentRegistry, PythPriceSource, AgentVault and AgentVaultFactory, 80 sampled: 74 killed, **92.5%** (survivors listed under Info) |
| Static analysis | slither `--fail-high` ok (45 informational); semgrep p/default ERROR: 0 |
| Secrets | gitleaks over all refs (496 commits): no leaks. Hygiene scan: only labelled test keys |
| Advisories | `bun audit`: app 0; sdk 1 High + 1 Low in dev-only `tmp` via `solc` (not reachable) |
| CI | `ci.yml` pins every action by SHA, sets `permissions: contents: read` and has a gitleaks job. GitHub runs on the private repo are skipped and have never executed, so no CI points |
| Live chain reads (read-only, public RPC) | chain id 99901; USDC `0xb47c…0B65` decimals 6, symbol USDC; SafeL2 1.4.1, ProxyFactory 1.4.1 and CompatibilityFallbackHandler all have code; block 11,886,815 |
| Live check | **not deployed** (mainnet not deployed; testnet 99801 deploy deferred, D61). Pre-launch readiness scored |

## Score

| Cat | Score | Weight | Weighted | Change vs rescore 12 | Why (each point with its evidence) |
|---|---|---|---|---|---|
| A | 9.9 | 35% | 3.465 | -0.1 | 10 - 0.1 (PB-1 accepted Low). No open contract finding. Contracts read line by line: registry, Pyth source, vault, factory, router, EIP-712 |
| B | 8.9 | 15% | 1.335 | -0.3 | 10 - 0.4 (ADM-1 accepted Medium) - 4 x 0.1 (EV-1u, R2r, EV-4, FS-2 accepted Lows) - 0.3 (PI-3 open Low). P-I-01 and the port Lows fixed |
| C | 9.0 | 15% | 1.350 | 0 | Build and tests pass 1.5. Coverage 95.4% 1.5. Negative tests 1.0. Fuzz 1.0. Stateful invariants (128,000 calls) plus the admission model 2.0. Mutation 92.5% 1.0. Fork tests on Elysium state, run here 1.0. Symbolic **0** (no Halmos or Certora, and no written case that it is not needed). CI on push **0** |
| D | 9.0 | 10% | 0.900 | 0 | Authorities listed (SECURITY.md key table) 1.5. Safe owner, 1-30 day registry delay, 2-day router delay, threshold >= 2 enforced on 99901: 1.5. Not upgradeable 1.5. No pause; exits never gated (`withdraw` has no registry check) 1.0. Setters bounded (delay range, plan price and period caps, 5% slippage cap, decimals checked) 1.0. Deploy scripts with Safe handoff checks 1.0. `check-deploy.sh`, a read-only post-deploy checker (pre-launch) 1.5. Monitoring **0**: the watcher covers roles, queues, Safe powers and outflows, but has no relayer or keeper balance alert, and the contact is a placeholder (`security@example.invalid`) |
| E | 10.0 | 5% | 0.500 | 0 | bun.lock for each package and `--frozen-lockfile` in CI and ci-local 2.0. viem, hono, zod and postgres pinned exactly 1.5. No reachable High/Critical 2.5. `minimumReleaseAge` 7 days in every bunfig, plus `--ignore-scripts` in the image and site installs 1.5. No vendored library copies; helpers named in THIRD_PARTY.md 1.0. No submodules 0.5. Bun 1.4.4, Foundry and solc 0.8.28 not on an advisory list 1.0 |
| F | 7.5 | 10% | 0.750 | 0 | No secrets 3.0. `.env` ignored, with `app/env/*.env.example` and `web/env.example` 0.5. CI builds and tests **0** (never executed). Static analysis in CI **0** (same reason). Actions hardened 1.5. LICENSE + SECURITY.md with accepted-risk list 1.0. Pins: `pragma solidity 0.8.28` on every contract; foundry.toml pins solc, optimizer, evm_version and bytecode_hash; `packageManager`/`engines` 1.0. No bidi Unicode and no committed agent configs 0.5 |
| G | 8.5 | 10% | 0.850 | 0 | README covers build, test and deploy from a fresh clone 1.5. Architecture, roles and Elysium trust assumptions 1.5. INVARIANTS.md: 16 rows, every named test exists (`check-invariants-rows.sh`) 2.0. Threat model and accepted risks, including no oracle, bridged USDC and the 24 h exit 1.5. Doc comments on every external function **0** (for example `queueAdapter`, `applyAsset` and `open` lack NatSpec). Addresses: pre-launch 1.0. Audit history: committed reports 1.0. Scope list (AUDIT-SCOPE.md with the port file list) and tag **0** (no tag) |
| **Total** | | | **9.150 -> 9.1** | -0.08 | no cap binds |

Arithmetic: 0.35x9.9 + 0.15x8.9 + 0.15x9.0 + 0.10x9.0 + 0.05x10.0 + 0.10x7.5 + 0.10x8.5
= 3.465 + 1.335 + 1.350 + 0.900 + 0.500 + 0.750 + 0.850 = 9.150, rounded down to **9.1**.

Caps checked: no open Critical, High or Medium. No leaked secrets. Build and tests pass. The code that holds funds has
tests and stateful invariants. No live deployment, so the deployment cap does not apply. This is a full run, so the
rescore cap does not apply either; this run renews the 30-day window to 2026-12-27.

## Deploy verification (pre-launch readiness)

Nothing from `e670266` is on chain, so there is nothing to compare. Readiness:
- `contracts/script/config/99901.json` names the bridged USDC and Safe 1.4.1 addresses that exist on chain today (read above).
- The owner Safe and payees are owner items, still zero, and the deploy refuses zero on 99901.
- `listings/99901.json` lists only USDC at a fixed $1, and no adapter.
- `deploy.sh` requires a clean tree and an owner Safe with threshold >= 2 and no module, guard or unknown handler.
- `check-deploy.sh` re-checks code, codehash, owners, delays, links, Safe powers and the W1 listing rule.

Before the release gate: run `check-deploy.sh 99901 <rpc>` against the real deployment (and 99801 once testnet HYPE
exists), then run `verify` mode. Until then the verdict is **not deployed**.

## Path to 9+ (ranked by points per hour)

| # | Change | Size | Points | Projected |
|---|---|---|---|---|
| 1 | PI-3: publish the forced-inclusion route (inbox, `cast` lines, delay) in SECURITY.md or README, with a guide test | S | +0.045 | 9.195 -> 9.1 |
| 2 | Monitoring: alert on the relayer (and keeper) HYPE balance or runway from `/metrics`, with a test; real contacts, or named roles and a channel, in the pause runbook | S | +0.10 | 9.295 -> 9.2 |
| 3 | Signed tag on the audited commit, named in AUDIT-SCOPE.md | S | +0.05 | 9.345 -> 9.3 |
| 4 | Public copy with a first green CI run (F +2.5, C +0.5) | M | +0.325 | 9.670 -> 9.6 |
| 5 | NatSpec / TSDoc on every external function | M | +0.10 | 9.770 -> 9.7 |

Before the release gate, for no points: add the shell suites to CI and ci-local; write a CHANGELOG port entry; list
IPyth in THIRD_PARTY.md; add keeper and registrar rows to the key table; kill the 6 mutation survivors.
Later: PB-1 fixed with split nonces (+0.035); Halmos on the vault cap and registry valuation maths (+0.075); ADM-1 and
the four accepted Lows fixed instead of accepted (+0.06 and +0.015 each).

## Paste-ready prompt for the dev

```
Read .audit-grade/REPORT.md. On a branch from e670266: (1) PI-3: put the forced-inclusion exit route (HyperEVM delayed
inbox, SequencerInbox.forceInclusion, the cast lines and the delay) into SECURITY.md, with a test in
scripts/exit/test/test_exit_guide.sh that fails until it is there. (2) Monitoring: the watcher reads the relayer's HYPE
balance or runway from /metrics and alerts below a floor, with a monitor test; the runbook names real contacts or roles
and a channel. (3) Add a shell-tests step (scripts/*/test/test_*.sh) to ci.yml and ci-local.sh. (4) Kill the mutation
survivors listed under Info with a reentrant-adapter test and a same-token swap test. (5) CHANGELOG port entry, IPyth in
THIRD_PARTY.md, keeper and registrar rows in the SECURITY.md key table. One signed commit each, no AI names. Never touch
keys or send transactions; tests on local anvil or forks only. Run ci-local.sh and report the tip sha.
```

## Independent check (step 9)

Pending. A separate agent runs it on `e670266` after this report and should:
- recompute the grade;
- try to refute PI-3, PB-1 and the two Medium closures;
- hunt for a missed Medium in the port surface (registry and price source, bind, relayer HYPE budget, exit);
- spot-check the C mutation, D monitoring and G invariants points.

If its grade lands more than 0.3 away, the grade is not published until the two are reconciled item by item here.

---
An AI audit grade is a strong pre-audit signal, not a substitute for a human audit before large TVL.
