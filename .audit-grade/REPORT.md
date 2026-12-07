# Subrosa audit at `762ebac` (audit skill v2, mode full)

> Deploy verify 2026-12-07: the 7 contracts on Elysium 99901 match the audited code (7/7, Sourcify match); see
> `evidence/verify-2026-12-07.md`. Sections below that say "not deployed" describe the pre-deploy state.

> Latest rescore: `49ca9db8` (2026-12-02), security **9.8** (weighted 9.800, no cap), legitimacy **45** Semi-LARP
> (pre-launch). GATE2-M1 (Medium, found on `6f325af6`) is fixed in `49ca9db8`; DRV-L2, AV2-L1 and AV2-L2 are fixed.
> Arithmetic in `history.tsv`, ledger in `findings.tsv`, fork run in `evidence/fork-run-49ca9db8.md`. This full report
> below is unchanged.

2026-12-01 · private dev repo `762ebac` (`main`), public copy `acc6b48` (the sync of `762ebac`, Verified) · Elysium chain 99901, read-only at block 14570847 (2026-12-01T13:32Z) · mode: **full** (first run of the v2 method; the last grade, 9.5 on `5eee443`, used the v1 method) · grader of record: this run.

## Scores

| | Security /10 | Legitimacy /100 |
|---|---|---|
| Last run (`5eee443`, v1 method) | 9.5 | not scored (new in v2) |
| **Now** | **9.7** (cap: none; weighted 9.725) | **46 · Semi-LARP** (gate: L3 74 present, not binding; raw 46.4; reconciled with the independent check) |
| After fix-list items 1-4 (team only) | 9.8 | 52 · Legit |
| Best reachable at this stage (pre-launch) | 10.0 | 66 (stage caps: P2 at 6, P3 at half, P4 = 0, L3 74) |

Subrosa is a private AI trading agent product: an enclave service holds per-user agent keys that can only trade (Hyperliquid perps, HIP-3 markets, Elysium spot through the user's own AgentVault), a relayer pays gas for exits, a statements service posts sealed daily receipts on chain, and a keyless MCP server answers read-only chain questions. The code is real, large and well tested (forge 193 tests plus 3 invariants at 128,000 calls each, app 860, MCP, web, site, shell and python suites). The README and the site's contracts page say plainly "not deployed yet" and "no external audit". Security is held down only by accepted risks and three open Lows. Legitimacy is held down by the stage: nothing is on mainnet or testnet (testnet deferred, D61), so P2, P3 and P4 are mostly unearnable today, and the home page presents the product without a pre-launch label.

The 9.5 to 9.7 move is a method change, not a code change: the v2 rubric scores C to G from fixed checklists (each missing item is a Low) instead of the v1 point lists; v1 deducted for NatSpec, symbolic checks and mutation, which v2 does not ask for. Two new Lows (AV2-L1, AV2-L2) are counted.

## Deploy verdict

**not deployed.** No Subrosa contract exists on Elysium 99901: the README deployments table says "Not deployed yet", `app/deployments/` holds only the local 31337 record, and the live MCP answers `sbr_chain` `contracts: null` and `sbr_version` `deployed: false`. Chain identity: `cast chain-id` = 99901 on the public RPC.

| Service | Live check (read-only, 2026-12-01T13:32Z) | Linkage |
|---|---|---|
| Site subrosa-agents.com | 200; `/contracts` says "not deployed to Elysium yet" | not re-checked by sha in this run |
| MCP mcp.subrosa-agents.com/mcp | `/health` 200 `{"ok":true}`; `tools/list` 11 tools (corrected 2026-12-02 by the step 9 check); `sbr_version` sha `5eee443`, chain 99901, keyless | runs `5eee443`; `git diff 5eee443 762ebac -- app/src/mcp sdk` is empty, so the live MCP code equals the audited code |
| API api.subrosa-agents.com | `/v1/epochs/latest` 502 (statements service not running, by design until mainnet); `/v1/weekly/epochs/latest` 404 from Caddy (AV2-L1) | no build sha reachable |

Bytecode linkage, Sourcify and role reads: not applicable (nothing deployed).

## Findings

| # | Title | Severity | Where | Status |
|---|---|---|---|---|
| AV2-L1 | The api host never proxies the Plus weekly attestation: `/v1/weekly/...` answers Caddy's 404, so the web Statements page can never load a week | Low | `app/hosting/api.Caddyfile:19`, `app/src/statements/http.ts:35` | open, fix in patch |
| AV2-L2 | `ci-local.sh` fails `sdk-test` and `sdk-tsc` from a clean clone (sdk imports app code, app deps install later) and runs no step for `app/hosting/test_uptime.py` | Low | `.github/scripts/ci-local.sh:28-37` | open, fix in patch |
| DRV-L2 | Accounts per subscription tag are counted in memory only; after an enclave restart a plan's account limit can be exceeded (business limit, no funds or exit path) | Low | `app/src/enclave/subscription.ts` planGate | open (carried from `5eee443`) |
| AV2-I1 | README API table omits the two `/v1/weekly` routes | Info | `README.md:247` | open, rows in patch |
| AV2-I2 | Keeper callback dedupe: past 100k entries a master's floor moves to its evicted nonce, so a never-delivered lower nonce is refused later | Info | `app/src/venues/keeper.ts` CallbackDedupe | open (keeper submit refuses all until the predeploy exists) |
| AV2-I3 | Floating pragma `^0.8.24` in a test helper | Info | `contracts/test/utils/MockSafe.sol:2` | open |
| AV2-I4 | The statements binary passes no claim reader, so weekly epochs seal nobody (padding leaf only) until one is wired | Info | `app/src/statements/main.ts:37` | open, documented in `site/CLAIMS-WIRING.md` row 5 |

No Critical, High or Medium. No PoC is required below Medium; AV2-L1 still has one.

**AV2-L1.** `statementsApi` mounts the weekly book at `/v1/weekly/epochs/latest` and `/v1/weekly/epochs/:epoch/bundle` (`http.ts:35`). The Caddy block's `@statements` matcher is `/v1/epochs/*` only, and everything unmatched hits `respond 404`; `web/src/wiring/statements.ts:52` fetches `/v1/weekly`. The private PoC exits 0 on `762ebac` and lists both weekly routes as unproxied; live, `GET /v1/weekly/epochs/latest` = 404 while `/v1/epochs/latest` = 502 (proxied, service down). Fix: `@statements path /v1/epochs/* /v1/weekly/epochs/*`, with regression test `app/hosting/test_api_caddy.py` (1 failure before, OK after). The deploy step must also update the box's installed Caddyfile, and the weekly book needs `openBook`.

**AV2-L2.** `ci-local.sh` in a fresh clone of `762ebac` gives `sdk-test` 90 pass 1 fail ("Cannot find package 'zod' from app/src/config.ts") and `sdk-tsc` 4 errors, from the same cause. Both pass once app deps are installed (sdk 92 pass, tsc clean); the public CI sdk job installs app deps (CI-1 fix), so CI is green. Fix: install app deps before the sdk steps, and add `api-caddy` and `uptime-test` steps.

**Carried accepted risks** (SECURITY.md "Accepted risks", re-read on `762ebac`): PB-1 (accepted Low, on-chain signed actions), ADM-1 (accepted Medium, off-chain), EV-1u, R2r, EV-4, FS-2 (accepted Lows, off-chain).

## What changed since `5eee443` (25 commits, 63 files, read line by line)

- **`ElysiumCoreWriterStub.sol`:** callback gas escrow (fund, reserve per intent, `settle` pays the registrar at most the reserve and refunds the rest, master reclaim after 7 days, free escrow withdrawable). CEI and `nonReentrant` on every value-sending function; over-withdraw reverts; a reclaimed nonce can never settle. No vault calls it (D47). No finding.
- **`elysium-spot.ts` and the runner:** spot children become `AgentVault.swap` on the master's own vault; adapter and tokens checked in the registry per child, selector and target pinned, buys only, one attempt, day-cap booking kept on an ambiguous send. Off in the enclave (`key_expired`). The vault still enforces oracle valuation, per-trade and rolling day caps and the owner's slippage bound (`AgentVault.sol:151-180`). No finding.
- **`sentence.ts` and the `mandate/parse` route:** owner-only, rate-limited, 500 characters; model output clamped, rebuilt, then run through the strict `parseMandate`; nothing saved; with no provider it answers 503. No finding.
- **Custom mandates:** 1 to 3 starter rules, never nested, one venue; the plan gate fails closed when absent. No finding.
- **Weekly attestation:** own book, own sealed NAV space, Plus check fails closed. Findings AV2-L1 and AV2-I4.
- **Release announcer root wrapper:** no arguments, tag regex, poster opened with `O_NOFOLLOW` as a plain-file PNG, token never echoed. No finding.
- **Uptime unit:** hardened (`NoNewPrivileges`, empty capability set, `ProtectSystem=strict`). No finding.

## Claims that don't match

| Claim (source) | What the chain / product shows |
|---|---|
| The home page presents the product ("Open dashboard", plans "paid in USDC on Elysium", "Trade ... Elysium spot", "describe the rules ... in plain language") with no pre-launch label | Nothing is deployed; spot is off in the enclave; plain language answers `llm_provider_unset`; the weekly route is 404. Only `/contracts`, README and SECURITY.md say "not deployed yet". Counted in P5b and P3b, not as a contradicted claim |

The 5 new claims (`site/CLAIMS-WIRING.md`): plain-language mandate built, waits on the owner's LLM provider; ElysiumCoreWriter built, predeploy stubbed (B:278); Elysium spot built, off until a signer, the registry address and a listed token exist; custom mandates built and gated; weekly attestation built, unreachable through the api host (AV2-L1) and seals nobody without a claim reader (AV2-I4). The wiring file labels each one honestly; the site does not.

## Frontend (not scored)

Not checked in a browser in this run. No agent key is in the browser by design. `web/src` and `site/src` hold no demo or fixture data presented as live.

## Security score

| Cat | Last (v1) | Now (v2) | Main deductions (evidence) |
|---|---|---|---|
| A On-chain (35%) | 9.9 | 9.9 | PB-1 accepted Low −0.1. forge 193 pass, 3 skip (fork) (H) |
| B Off-chain (15%) | 8.9 | 8.6 | ADM-1 accepted Medium −0.4; 4 accepted Lows −0.4; DRV-L2 −0.3; AV2-L1 −0.3 |
| C Testing (15%) | 9.2 | 10.0 | Unit and fuzz suites; invariants 128,000 calls each (H); coverage 99.25% lines, 85.80% branches on `762ebac` (H, measured fresh by the step 9 check); regression tests; public CI run 46577086565 9/9 (H) |
| D Privileged (10%) | 10.0 | 10.0 | Safe signers required on 99901; registry delay 172800; SubscriptionRouter DELAY 2 days; `check-deploy.sh` asserts owners and delays; pause never blocks owner `withdraw` (M: nothing on chain to match) |
| E Deps (5%) | 10.0 | 10.0 | Frozen lockfiles, exact pins; `bun audit` app 0; sdk `tmp` dev-only |
| F Hygiene & CI (10%) | 10.0 | 9.7 | AV2-L2 −0.3. Actions pinned by SHA, `permissions:` set, gitleaks and slither in CI, no secrets in history |
| G Docs (10%) | 8.5 | 10.0 | README status true; SECURITY.md with private reporting; deployments table and `/contracts` page; CHANGELOG |
| **Weighted** | 9.530 | **9.725** | then caps |

0.35x9.9 + 0.15x8.6 + 0.15x10.0 + 0.10x10.0 + 0.05x10.0 + 0.10x9.7 + 0.10x10.0 = 9.725, rounded down to **9.7**. Caps checked after the total: no open Critical, High or Medium; clean-clone build passes (AV2-L2 is script order); nothing live; invariants exist; full run. **No cap binds.**

## Legitimacy scorecard

No token is deployed or claimed, so P8 is dropped and P3 is multiplied by 1.2. Stage: **pre-launch**.

| ID | Criterion | Max | Earned | Evidence (H/M) |
|---|---|---|---|---|
| P1a | Builds, CI green | 5 | 5 | Clean-clone build here (H); public CI run 46577086565 9/9 (H) |
| P1b | Original, upstream credited | 5 | 5 | Own code; provenance headers and THIRD_PARTY.md (H) |
| P1c | Organic history | 5 | 3 | 508 private commits from 2026-11-11 over 8 days; public repo got 407 signed copies at once on 2026-11-28 (M) |
| P2a | Addresses published | 4 | 0 | None deployed (H) |
| P2b | Source verified | 5 | 0 | None deployed (H) |
| P2c | Production = this commit | 6 | 0 | Nothing deployed, so neither full marks nor "contracts only: 4" applies; the live MCP reports `5eee443`, not the audited commit, though its MCP and sdk trees equal `762ebac` (H). Was 2 in the first pass; reconciled to 0 (step 9) |
| P3a | Core flow end to end | 12 | 0 | No production deploy (H) |
| P3b | Features work or are labelled | 8 | 3 | Labelled in README and CLAIMS-WIRING; not on the home page (M) |
| P3c | Nothing simulated as live | 5 | 4 | No fixtures presented as live (M) |
| P4a | Outside usage | 6 | 0 | Pre-launch rule |
| P4b | Metrics honest | 4 | 0 | Pre-launch rule |
| P5a | No contradicted claims | 6 | 6 | No status line contradicted (M) |
| P5b | Honest status labels | 4 | 2 | "Not deployed yet" in README, SECURITY.md and `/contracts`; missing on the home page (M) |
| P5c | No borrowed credibility | 5 | 5 | No audit, partner or investor claim (H) |
| P6 | Security | 10 | 9 | floor(9.7) |
| P7a | Powers published | 2 | 1 | SECURITY.md key table; chain cannot match yet (M) |
| P7b | No single-key control | 2 | 1 | Safe and delays required by the deploy scripts; not on chain yet (M) |
| P7c | Users can exit | 1 | 1 | `withdraw` owner-only, no pause or registry check (`AgentVault.sol:129`) (H) |
| | **Total** | 100 | **46.4 -> 46** | **Semi-LARP** |

P3 = (0+3+4) x 1.2 = 8.4; sum 13 + 0 + 8.4 + 0 + 13 + 9 + 3 = 46.4. Gates SCAM, L1, L2 clear; L3 (74) applies, not binding. Coverage 100%, about 30% on M evidence. A pre-launch project can reach at most 66 here; most of the gap is nothing deployed or used yet, not dishonesty.

## Fix list (ranked by points per hour)

| # | Change | Points (sec / legit) | Proof we accept | Effort | Score after |
|---|---|---|---|---|---|
| 1 | `@statements` also matches `/v1/weekly/epochs/*`; README rows (AV2-L1, AV2-I1) | +0.3 B / 0 | `python3 -I app/hosting/test_api_caddy.py` OK; live `/v1/weekly/epochs/latest` no longer 404 | S | 9.7 / 46 |
| 2 | ci-local installs app deps before the sdk steps; `api-caddy` and `uptime-test` steps (AV2-L2) | +0.3 F / 0 | `ci-local.sh` from a fresh clone has no FAIL line | S | 9.8 / 46 |
| 3 | Home page pre-launch line and per-feature status (owner's copy decision) | 0 / +6 | live page text shows the labels | S | 9.8 / 52 Legit |
| 4 | DRV-L2: seal the per-tag account set | +0.3 B / 0 | restart test refuses an over-limit account | M | 9.8 / 52 |
| 5 | Owner: mainnet deploy, Sourcify every address, deployments record, verify mode | 0 / +15 | `check-deploy.sh` ok; Sourcify exact_match; `/health` build sha | L | 9.8 / 67 |
| 6 | Core flow on mainnet with published tx hashes | 0 / +10 | tx hashes on the explorer | M | 9.8 / 77 Very legit |
| 7 | Not buyable: 25+ outside users in 30 days; an outside human audit | 0 / +12 | funding traces; the auditor's own page | XL | 9.8 / 89 |

## What I ran / couldn't

Ran: `detect_stack.sh` and `hygiene_scan.sh` on scratch clones of `762ebac`; the project's `ci-local.sh` in a scratch clone with `FOUNDRY_FFI=false` (owner's standing OK): 35 steps, 33 ok, failed: sdk-test sdk-tsc (AV2-L2; rerun after app install: sdk 92 pass 0 fail, tsc clean); `bun audit` on app and sdk; the AV2-L1 PoC and regression test before and after the fix; read-only chain, MCP, site, api and GitHub API checks. Couldn't: bytecode, Sourcify and role reads (nothing deployed); a browser pass of the dashboard; fresh coverage (reused from `b8aaef7`, M). Slips: none. No wallet, key, signature or broadcast.

## Independent check (step 9)

Run by a fresh agent that had not seen the audit (2026-12-01). Security recomputed 9.7 (delta 0.0); legitimacy 46 against the first pass's 48 (delta 2, inside the 3-point tolerance): the only difference was P2c, where the checker gave 0 because nothing is deployed and the live MCP reports `5eee443`; adopted, so the published number is 46. AV2-L1, AV2-L2 and DRV-L2 were not refuted (severities kept). No missed Medium or worse after reading the withdraw and withdrawBySig path, spot, mandates and the weekly path; one Info noted (the registry delay floor is 1 day, the deploy asserts 172800 s; not deducted). Spot checks P5c, D 10.0 and C 10.0 confirmed; fresh forge coverage 99.25% lines replaces the reused 90.49%. Not independently confirmed: public CI run 46577086565 (the checker could not see the public repo name).

## Files

This report; `findings.tsv` and `history.tsv` (rows appended); `history/REPORT-rescore-b8aaef7.md` (the previous report). The PoC and the fix patch are kept in the private reviews folder.

---
*An AI audit is a strong pre-audit signal, not a substitute for a human audit before large TVL. A legitimacy score says nothing about token price or returns.*

## Verify 2026-12-07

Mode: **verify + legit** (said out loud: `verify` because the contracts went live on Elysium 99901 at 13:07Z today,
`legit` to rescore the Legitimacy Score with the deployment as evidence; security is not regraded and is carried from
the last grade of record, **9.8 no cap on `49ca9db8`**). Commit `d241ca55` (private dev repo, branch `launch-move-1`);
public copy still `5bde253d` (the sync of `49ca9db8`). Chain 99901, read-only, blocks 19286723 to 19290386
(2026-12-07, 13:25Z to 13:30Z). Nothing was signed, sent or run outside the scratch worktree. Raw outputs:
`evidence/verify-2026-12-07.md`.

### Deploy verdict: matches (7 of 7)

| Contract | Address | Runtime vs build of `d241ca55` | Sourcify | Owner / power | Verdict |
|---|---|---|---|---|---|
| AgentRegistry | 0xA8e9B4760239E427DC04EBf8Bd8169c18353A3a0 | identical (6821 B, no immutables) | match | Safe; pendingOwner 0; delay 172800 s | **matches** |
| AgentVaultFactory | 0x4405a152EA6c833C7Cc3cF04B6F91fb8372a9db1 | identical, 8 immutables masked (registry, implementation read back) | match | no owner | **matches** |
| AgentVault implementation | 0xe4EFb5f4e5D03FC7e89f362C0044b4fe77bECF89 | identical (7822 B) | match (runtime) | initializer locked: slot 9 `_lock` = 1, owner 0 | **matches** |
| ReceiptBoard | 0x521b69654607731258FD9e2A90479211bdcb514D | identical (3889 B) | match | no global owner; no book open | **matches** |
| SubscriptionRouter | 0xC4d29176A0cB8771b184e0ec95BDbc194Dd0a456 | identical, 2 immutables masked (USDC read back) | match | Safe; pendingOwner 0; DELAY 172800 s; payees = config | **matches** |
| UniswapV4Adapter | 0xd113A5b537618543118F317067EF15a2f96904F4 | identical, 8 immutables masked (PoolManager read back) | match | no owner; not listed (D45) | **matches** |
| UniswapV3Adapter | 0x93d6AcF12a5e3416E12697b98c14f4D0317ab4c6 | identical, 4 immutables masked (SwapRouter02 read back) | match | no owner; not listed | **matches** |

- Build settings have no metadata hash (`bytecode_hash = "none"`, `cbor_metadata = false`), so linkage is by the full
  runtime with immutables masked, byte for byte: stronger than a metadata compare. Live codehashes equal the
  deployment record.
- Source: the record names `d8cc7fb5`; `git diff d8cc7fb5 d241ca55 -- contracts/src` is empty, and
  `git diff --stat 49ca9db8 d241ca55 -- contracts/` is one line, `contracts/script/config/99901.json` (the Safe address
  filled in). **The contracts source does not differ between `49ca9db8` (graded 9.8) and `d241ca55`.**
- No proxies: EIP-1967 implementation and admin slots are zero on every contract; nothing is upgradeable.
- Owner Safe 0x3D0c7777B8a7714Ce172955255DaFf2b3f7F445D: Safe 1.4.1, the official SafeL2 1.4.1 singleton, the
  SafeProxy 1.4.1 runtime, threshold **2 of 3**, owners equal the config, no module, no guard, the 1.4.1 fallback
  handler. Nonce 1: its one transaction (0xa86b701b..., block 19282261) queued USDC in the registry and plans 1 and 2 in
  the router, ETA 2026-12-09T13:15:56Z; nothing applied yet.
- Deployer EOA 0xc4b01d44...48a9 holds nothing: both owned contracts emitted `OwnershipTransferred(0x0, Safe)` in
  their constructors. No contract is owned by an EOA.
- Backend linkage: none yet. The MCP still reports sha `5eee443` and `"deployed":false`; the enclave API answers 502
  (not up); the enclave `/v1/health` reports `ENCLAVE_VERSION` (default `0.1.0`) and `composeHash`, not a git sha.

### Legitimacy Score (no token: P8 dropped, P3 x 1.2)

Stage: on chain the project is **deployed but closed** (no listing applied, no book open, enclave down), so P2 is scored
in full, P3 is capped at half (15), P4 = 0 and gate L3 (74) applies. Points are earned only by what the public copy and
public surfaces show; the private deployment record does not count.

| Row | Max | Last (43, `49ca9db8`) | (a) Now | (b) After the 1.16 sync | (c) After launch | Why it moves |
|---|---|---|---|---|---|---|
| P1a | 5 | 4 | **5** | 5 | 5 | public CI green on `5bde253d`, 5 daily runs to 47775665127 (H); (b) needs green CI on the new tip |
| P1b | 5 | 5 | 5 | 5 | 5 | own code, THIRD_PARTY.md (H) |
| P1c | 5 | 3 | 3 | 3 | 3 | one big publish then increments (M); history cannot change |
| P2a | 4 | 0 | 0 | **4** | 4 | (a) no public file names an address; README and /contracts say "Not deployed yet" (H). (b) deployment file plus the generated README table with explorer and Sourcify links |
| P2b | 5 | 0 | 0 | **4** | 4 | 7/7 Sourcify `match` and 7/7 explorer-verified (M: Sourcify reports partial, exact is impossible with metadata off; the explorer gives no flag). (a) 0: not linked to the project publicly |
| P2c | 6 | 0 | 0 | **4** | 6 | contracts only: runtime identical to the build (H). 6 needs a backend reporting the matching sha (MCP redeploy or `ENCLAVE_VERSION`) |
| P3a | 12 | 0 | 0 | 0 | **8** | (c) team-run core flow on production with tx hashes; 12 needs an outside user |
| P3b | 8 | 3 | 3 | 3 | 3 | home page still states Elysium spot and plain-language rules with no label (H, live page) |
| P3c | 5 | 4 | 4 | 4 | 4 | no fixtures presented as live (M) |
| P4a | 6 | 0 | 0 | 0 | 0 | closed-stage rule; (c) 0 until 5+ outside wallets in 30 days |
| P4b | 4 | 0 | 0 | 0 | **2** | live and no metric published: 2 |
| P5a | 6 | 4 | 4 | 4 | 4 | two home page lines (disputed spot check, kept); (b) holds only if README:11, SECURITY.md:3 and /contracts change from "Not deployed yet" in the same move |
| P5b | 4 | 2 | 2 | 2 | 2 | status labels in README and SECURITY.md; missing on the home page |
| P5c | 5 | 5 | 5 | 5 | 5 | no audit, partner or investor claim (H) |
| P6 | 10 | 9 | 9 | 9 | 9 | floor(9.8), carried |
| P7a | 2 | 1 | 1 | **2** | 2 | roles and holders published (SECURITY.md table) and the chain matches: Safe owner, 48 h delays (H once the addresses are public) |
| P7b | 2 | 1 | 1 | **2** | 2 | 2-of-3 Safe of three distinct EOAs behind 48 h delays holds every admin role (H on chain; who holds each key is not visible on chain) |
| P7c | 1 | 1 | 1 | 1 | 1 | `withdraw` owner-only, no pause (H) |

Arithmetic (sum to one decimal, stage rules, then gates, then round):
- **(a) now:** P1 13 + P2 0 + P3 (0+3+4) x 1.2 = 8.4 + P4 0 + P5 11 + P6 9 + P7 3 = **44.4 -> 44, Semi-LARP**. L3 (74)
  applies, not binding; SCAM, L1, L2 clear. Change from 43: +1 (P1a, public CI now green on the synced launch commit).
  The deployment itself earns nothing yet because no public surface links the addresses to the project.
- **(b) after the 1.16 sync** (deploy record, README table regenerated, README/SECURITY.md/contracts-page status lines
  updated, noindex removed, Telegram link, b03, green public CI; still closed): 13 + 12 + 8.4 + 0 + 11 + 9 + 5 =
  **58.4 -> 58, Legit**. L3 (74) applies, not binding. The noindex removal, the Telegram link and b03 move no row.
- **(c) after launch** (USDC and plans applied after 2026-12-09T13:15:56Z, enclave up, books open, team smoke test with
  tx hashes, a backend reporting the launch sha): 13 + 14 + (8+3+4) x 1.2 = 18 + 2 + 11 + 9 + 5 = **72 -> 72, Legit**.
  Live: no stage cap; L3 lifts (no open High, coverage 100%). Without the backend sha, P2c stays 4: **70, Legit**.
- Coverage 100% of weight resolved in every column; about 25% rests on M evidence (P1c, P2b, P3c, P5a, P5b).

### Path to Legit (ranked by points per hour)

| # | Fix | Effort | Points | Running (a) | Proof we accept |
|---|---|---|---|---|---|
| 1 | In the 1.16 move: `python3 -I .github/scripts/readme-deployments.py --write` (the `--check` exits 1 on `d241ca55` today, so CI fails without it), and change README:11, SECURITY.md:3 and the site's /contracts page from "Not deployed yet" to "deployed 2026-12-07, opens <launch time>". Publishing addresses while those lines remain would cost P5a 1 per line | S | +14 (P2a 4, P2b 4, P2c 4, P7a 1, P7b 1) | 58 Legit | public README table with 7 explorer and Sourcify links; `--check` exit 0; green public CI on the new tip |
| 2 | Redeploy the MCP at the 1.16 tip with the filled pin, so `sbr_version` reports the tip and `"deployed":true` (today it says `false` against a live deployment) | S | +2 (P2c 4 -> 6, M) | 60 | `sbr_version` sha equals the public tip |
| 3 | Home page: label "Elysium spot" and the plain-language rules as planned or off at launch (owner's copy decision) | S | +10 (P5a +2, P5b +2, P3b 3 -> 8 = +6) | 70 | live page read shows the labels |
| 4 | Launch: apply USDC and both plans after the ETA, open the books, run the core flow on production and publish the tx hashes | M | +11.6 (P3a +9.6, P4b +2) | 82 | tx hashes on 99901, open book id, health 200 |
| 5 | Set `ENCLAVE_VERSION` to the launch sha in the enclave compose (alternative to 2, H) | S | +2 if 2 not done | | `/v1/health` version equals the tag |
| 6 | Outside users (cannot be bought): 5+ wallets not funded by the team in 30 days, then 25+; an outside user's full flow | | +3 / +6 (P4a), +4.8 (P3a 8 -> 12) | | funding trace of each wallet |
| 7 | Not reachable without a redeploy: P2b exact match (metadata is off by design; not worth a redeploy); P1c history | | +1, +2 | | |

A run that reaches 75 (items 1 to 4 together) needs the step 9 independent check before it is published.
This is an AI pass: a strong pre-audit signal, not a substitute for a human audit before large TVL. A good
Legitimacy Score says nothing about token price or returns.
