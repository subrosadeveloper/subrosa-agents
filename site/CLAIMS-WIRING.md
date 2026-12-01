# Site claims wiring: the 5 claims the release gate flagged (2026-12-01)

Release gate row 10 named five claims an outsider could not check against the code. The owner's ruling: all five are
in the team spec, so all five are built. Site copy stays word for word. This file says, per claim, what existed at
base 50b09ea, what was missing, the plan, and (after the build) the files and tests that back it.

Spec: Overview (O) and Backend (B) in the Elysium spec set, DEV-TIPS, PORTING-NOTES.

## Findings at base 50b09ea

| # | Claim (site copy) | Already built (file:line) | Missing | Plan |
|---|---|---|---|---|
| 1 | Plain-language mandate (O:34, B:6, B:17) | Strict template parser `app/src/mandate/parse.ts:126` (parseMandate); LLM intent proposer, provider-agnostic, no provider compiled in `app/src/mandate/proposer.ts:1-30`; policy gate `sdk/src/policy.ts` dispose(); mandate route `app/src/enclave/api.ts:344` | No sentence -> policy object path anywhere. Dashboard mandate modal has no sentence box (`site/DASHBOARD-WIRING.md` "no plain-language box"); web `web/src/pages/Mandate.tsx` templates only | `app/src/mandate/sentence.ts`: the enclave LLM (same ModelClient contract) turns a sentence into `{template, params}`; the output goes through parseMandate (same bounds as the templates) and is clamped; a readable rule list is returned. New owner route `POST /v1/masters/:m/mandate/parse` returns the preview only (nothing saved). The user confirms, then the existing signed `mandate` route saves it. Web Mandate page: sentence box, parsed rules, Confirm |
| 2 | "Access: ElysiumCoreWriter" (O:59,67,134,138,175; B:54,72,121,126,181,278,282) | `AgentVault.bindHyperCoreAccount` `contracts/src/AgentVault.sol:117`, gasless `bindHyperCoreAccountBySig` with factory nonce `contracts/src/AgentVaultFactory.sol:138`, revoke clears binding `AgentVault.sol:108`; tests `contracts/test/HyperCoreBind.t.sol` (11); predeploy stub `contracts/src/hypercore/ElysiumCoreWriterStub.sol` (bind, emitIntent with nonce, settle once); keeper `app/src/venues/keeper.ts` (IntentNonces, CallbackDedupe, CoreWriterKeeper refuses until the predeploy exists) | Callback gas escrow and its refund (B:181 "pre-funded HYPE gas escrow", B:282 "callback with escrow refund"): neither the stub nor the keeper has it | Stub: per-master HYPE escrow (fund, reserve per intent, pay the registrar on settle, unused part back to the escrow, owner refund of the free escrow). Keeper: callback carries the escrow outcome; dedupe stays by nonce. Predeploy address and ABI do not exist yet: stays stubbed (B:278), the HyperCore path uses the Hyperliquid API from the enclave |
| 3 | "Elysium spot via AgentVault" (O:95,133,176; B:30,122,183) | `AgentVault.swap` `contracts/src/AgentVault.sol:151` (listed adapter, registry oracle valuation, dayCap/maxTrade, oracle-based min out); timelocked listing `contracts/src/AgentRegistry.sol:87-94`; HyperCore price source `contracts/src/prices/HyperCorePriceSource.sol`; adapters `contracts/src/adapters/*` | App side: no `venues/elysium-spot.ts` (B:122); the mandate parser refuses venue `elysium-spot` (`app/src/mandate/parse.ts:107`, D45/D46 default); no keeper/exec path builds an `AgentVault.swap` child (B:183); policy default slippage 1% not tied to the vault policy builder | `app/src/venues/elysium-spot.ts`: exec child -> `AgentVault.swap(adapter, tokenIn, tokenOut, amountIn, data)` calldata, adapter and tokens read from the registry listing only, refuses unlisted; default policy 1% slippage, dayCap/maxTrade from the plan. Mandate parser accepts `elysium-spot` for quiet-dip (spec wins over D45/D46); trading on it still needs a listed token with a price source on chain (the vault refuses otherwise) |
| 4 | Plus "custom mandates" (O:149,176) | Plan specs `sdk/src/subscription.ts:11` (customMandates flag), `mandateAllowed` `sdk/src/subscription.ts:33`; plan gate `app/src/enclave/subscription.ts:12` returns `plan_custom_mandate`; mandate route calls it `app/src/enclave/api.ts:348` | No custom mandate exists (parser accepts the 3 templates only), so the gate can never fire; with no plan gate configured a mandate is not gated at all | New template `custom`: the user's own set of 1 to 3 rules, each a template rule with the user's own limits, every field inside the same parser bounds. Plan gate: `custom` needs `customMandates` (Plus); with no plan gate configured a custom mandate is refused (fail closed), templates unchanged. Web: "Save as custom mandate" |
| 5 | "weekly performance attestation" (O:149) | Daily statements job `app/src/statements/job.ts` (seal, tree, post to ReceiptBoard, verify root), public bundle API `app/src/statements/http.ts`, browser decrypt + proof `web/src/wiring/statements.ts` | Nothing weekly | `app/src/statements/weekly.ts`: WeeklyAttestationJob, week N = 7 days from the weekly book's start; statement `kind: "weekly"` with NAV, PnL vs the previous week, fills over the week, for Plus holders only; same sealBundle + postEpoch path to its own ReceiptBoard book. API serves `/v1/weekly/epochs/...` like the daily routes; web reads them the same way. Opening the weekly book on chain is an owner/deploy step: with `STATEMENTS_WEEKLY_BOOK_ID` unset the job is off |

## Spec vs DECISIONS differences

- D45/D46 (Elysium spot refused until W2 and an on-chain price): the spec lists Elysium spot via AgentVault with a
  HyperCore-price oracle floor "where available" (B:122, O:133). The parser now accepts it; the vault still refuses
  any token without a listed price source, so nothing trades without an on-chain price.
- D47 (store-only bind, no call to the predeploy): consistent with B:278 ("initially stubbed against Hyperliquid API in
  the enclave"); kept.
- Plan names: the brief says Free/Basic/Plus; the spec (O:146-149) has Solo and Plus only. Code follows the spec.

## Built (after)

Filled in per claim below as each lands.
