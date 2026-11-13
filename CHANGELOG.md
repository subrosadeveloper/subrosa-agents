# Changelog

All notable changes. No release has been tagged and nothing is deployed to Robinhood Chain mainnet. Dates are commit dates.
Format: a section per milestone, newest first.

## Unreleased

### Added
- Enclave: a bad Arcus `accountIndex` at `/agents` is refused 400 before anything is counted, stored or sealed,
  and the vault refuses it too (IND9-1, rescore 9). Before, the value was sealed into the pending record first.
- Enclave request keys need a live agent (todo 30). A request key holds one of the `keyedMastersMax` slots only while
  its master has an agent the venue approved (Hyperliquid or Arcus) that has not expired; a key sent without one is only
  staged for ten minutes. `/agents`, `/agents/active` and `/status` say `requestKey: "armed" | "pending" | "not-armed"`,
  the Agents page shows `not-armed`, and the enclave logs one alert line when a live master finds every slot held. A
  slot holder's recoveries are held to `recoveriesPerKeyedMasterPerMin` (30), the excess in its own queue.
- Enclave on the dstack simulator: reproducible image build (`scripts/enclave/build.sh`), `app/app-compose.json` (the
  file dstack measures), the simulator built from the dstack source at a pinned commit, `scripts/enclave/attest-check.sh`
  (recomputes the expected measurement and compares it with a quote) and `scripts/enclave/smoke.sh`. README section
  "Run the enclave on the simulator".
- Public CI workflow (`.github/workflows/ci.yml`): Foundry tests, SDK, app and web suites, slither, semgrep and gitleaks
  over the full history. Actions are pinned by full commit SHA and the token has read-only contents permission.
  `scripts/ci-local.sh` runs the same steps on a developer machine.
- `README.md` section "Deploy from a fresh clone", `INVARIANTS.md` (each invariant linked to its test),
  `AUDIT-SCOPE.md` (file list for a reviewer), `THIRD_PARTY.md` (provenance of the helper code), this changelog.
- `.gitleaks.toml`: exact-value allowlist for public token addresses in listings and recorded quote fixtures.

### Changed
- Enclave: no request walks state a stranger can grow (todo 33, IND8-1). The vault's clean-up of replaced agent
  requests removed all of them in one call, each with a scan of every pending request, so 12,000 replaced requests
  blocked the next request for 21 s; it now removes at most 32 a call in constant time each (0.9 ms in the same
  test). The same audit bounded four more walks: the replay set, pending approvals, staged request keys and full rate
  tables are pruned from the front, at most 64 entries a request. The minute timer drains its backlog in small
  batches, and the hourly forget no longer deletes a key that was renewed while it ran. The list of every loop a
  request can reach, with sizes, is in `app/src/enclave/limits.ts` ("Complexity audit"); SECURITY.md risk 11 points
  to it and names the open `rhc-spot` gap.
- Enclave vault and rate windows are bounded (todo 32, IND7-1). The vault no longer seals one whole index on every
  change: each master has its own small sealed record and approved addresses go to append-only sealed lists, so a write
  costs the same at any size. An unapproved agent request and its sealed key are deleted 20 minutes after it was made,
  and a master with nothing left is forgotten 24 hours after it was first seen. An address that was approved stays
  refused for good, across restarts; one that was never approved is dropped with its key. Rate windows never evict a
  live limit: global counters are kept apart, and a full table refuses new entries (rate-limited) instead. The old
  index is split once at start. Worst case restated in `app/src/enclave/limits.ts` and SECURITY.md (accepted risk 11).
- `app/compose.yaml` names the enclave image by digest and no longer builds it; `app/Dockerfile` pins its base image
  by digest and installs with `--ignore-scripts`.
- Exact version pins for `viem`, `hono`, `zod` and `postgres`; lockfiles regenerated.
- Bun is pinned to 1.4.4 through `packageManager` and `engines` in each package manifest.
- Every `bunfig.toml` sets `minimumReleaseAge` to 7 days.
- Provenance header comments on the in-house ECDSA, SafeTransferLib, EIP712, Owned2Step and TestBase files (comments only).

### Fixed (hardening rounds before this file existed)
- Many fixes to the enclave runner and mandate policy, relayer, exit tools, region check, prices and venue reads, each
  with a regression test. See `git log` for the individual commits.

## Initial build (2026-11-11 and 2026-11-12)

- Contracts: AgentVault, AgentVaultFactory, AgentRegistry (timelocked additions, instant removals), SubscriptionRouter
  (flat USDG plans, 80/10/5/5 split), ReceiptBoard, Uniswap v3 and v4, 0x and LI.FI adapters, Arcus and Lighter
  gateways; unit, fuzz, invariant and fork suites.
- Owner scripts: deploy, queue-listings and apply-listings (dry run unless armed), and exit tools that withdraw with no
  website, relayer or enclave running.
- SDK: derivation, policy, hashing, receipts, geofence, Hyperliquid and Arcus helpers.
- Services: enclave runner, relayer with an exit-first lane, statements, Telegram bot (read-only status), region check,
  keyless price feed that fails closed for new risk.
- Web: mandate setup, status, statements, always-visible exit; phone-size Playwright tests.
- README, SECURITY.md, MIT licence and the pre-commit privacy guard.
