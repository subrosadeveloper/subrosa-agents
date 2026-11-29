# Dashboard wiring: zip element -> spec flow -> data source

The zip's `/dashboard` (src/app/dashboard/screen.tsx) is the app. Its markup, classes and copy stay. This file maps
every element to the spec flow it serves and the wiring that feeds it once a wallet is connected. With no wallet the
dashboard renders the zip's own preview unchanged (the mock holdings in `src/lib/markets/hyperliquid.ts`, the
default limits, the localStorage activity).

Spec: Overview sections 2-5 and 8 (W1), Backend sections 4, 5, 7, 8, DEV-TIPS. Wiring: `src/wiring/*` (ported
from backend/web/src/wiring, unchanged logic), sdk imports through `src/sdk.ts` (browser-safe modules only).

## Rail pages

| Zip element | Spec flow | Connected data source |
|---|---|---|
| Overview / Portfolio: chart, quote line, Markets 24h list | Market data (zip, Hyperliquid info API) | `useMarketData` in `src/lib/markets/hyperliquid.ts`, unchanged |
| Portfolio: asset cards and rows (position value, allocation) | Positions per fresh account (Overview 5: public on HyperCore) | `live.tsx` state `positions` (empty today: the keeper view of HyperCore positions is not wired in backend/web either) -> empty state "No positions yet." |
| Balance: total, Positions, Available | Account balances (vault on Elysium) | `factory.ts vaultBalances` via `live.tsx` `accounts[].balances` (USDC summed); positions value from `positions` |
| Balance: Agent Active / Paused | Agent key state | `live.tsx` `keys` (active key = Active; kill switch = Paused; no key = "No key") |
| Balance: "Manage agent" | Limits | opens settings modal |
| Activity: rows | Agent and account updates | real wallet: actions taken in this session (derive, approve, mandate, open, exit, statements) plus statement epochs from `live.tsx statements`; no stored mock rows |
| Activity: Export (CSV) | Same rows | unchanged CSV builder over the rows shown |
| Markets: rows | Market data | unchanged |
| Agent: mandate title, status pill | Mandate (Overview 2), agent key | `live.tsx mandate` (enclave `/status` mandateHash) and `keys` |
| Agent: setting grid (daily, per trade, leverage, drawdown, liquidation buffer, gross cap, per-market cap, max positions) | Limits (Overview 2, Backend 5) | daily and per-trade: the user's saved limits (`saveLimits` -> vault `dayCap`, `maxTrade` on open), "Not set" until saved; leverage, liquidation buffer, drawdown stop, gross, per-market, positions: the enforced `brand.policy` values (the enclave mandate API has no per-user field for them yet) |
| Agent: Edit limits | Limits | settings modal |
| Agent: Change mandate | 3 templates + plain-language mandate | mandate modal -> `approvals.ts setMandate` |
| Agent: Pause / Resume toggle | The user's reduce-only brake (closing stays open) | `actions.brake(on)` -> enclave `POST /v1/masters/:m/reduce-only`; the status API never reports the brake, so the label shows it only once set in this session; beside it: Agent key, Revoke and withdraw |
| Agent: session risk table | Policy gate session table (Overview 3) | static, unchanged |

## Modals

| Zip modal | Spec flow | Connected data source |
|---|---|---|
| mandate | 3 templates + plain-language mandate | `setMandate(m, template, params)` for the 3 templates; no plain-language box (the enclave parser refuses unknown fields; custom mandates are W2 in Overview 8) |
| settings | Limits: day, per trade, leverage, liquidation buffer, drawdown stop | `actions.saveLimits(perTrade, day)`, checked against `brand.policy` caps; the other three are shown as the enforced policy values |
| profile | Account | disconnected: header button reads Connect and opens the connect modal; connected: wallet address, derived accounts, Lock |
| notifications | Service state | relayer up/down, service state (`SERVICE_COPY`), key expiry warnings |
| info | About | unchanged copy |

## Header buttons

| Element | Connected source |
|---|---|
| Search | filters the rows shown (real positions when connected) |
| Bell | notifications modal |
| Avatar | disconnected: aria-label "Connect wallet", opens the connect modal (same icon, so the preview is pixel-identical); connected: account menu |

## Spec flows with no home in the zip, and where they go

| Spec flow | Home | Wiring |
|---|---|---|
| Connect wallet (EIP-6963 + WalletConnect) and the one derive signature | new `connect` modal, zip classes (`db-modal`, `mandates`, `primary-agent`) | `eip6963.ts discoverWallets`, `actions.connect`, `actions.connectWalletConnect`, `session.ts derive` |
| Approve trade-only HyperCore agent (30 days, fresh address) | Agent page button + `keys` modal | `approvals.ts approveHl` |
| Fund: private route guide first, direct deposit second ("less private") | new `fund` modal, opened from Balance | `funding.ts suggestAmounts`, account address from `live.tsx accounts`; `actions.openVault` |
| Statements: list, decrypt in browser, proof check | new `statements` modal, opened from Activity | `statements.ts loadStatements` via `actions.decrypt` |
| Revoke and withdraw (exit never gated, ~24 h Elysium to HyperEVM) | new `exit` modal, opened from Agent and Balance; always enabled when a wallet is connected | `exit.ts exitAll` via `actions.runExit` (withdrawBySig, revoke, Hyperliquid leg) |
| Agent keys list (expiry) | `keys` modal | `live.tsx keys` |
| Web app with passkeys (Overview W1): the derived root stays on this device, sealed under a WebAuthn PRF passkey; nothing is stored server-side (Backend §4) | profile modal "Save with a passkey", connect modal "Unlock with your passkey"; no PRF = sign with the wallet again | `passkey.ts savePasskey`, `unlockPasskey` -> `session.ts unlockWithRoot` (same Backend §4 derivation) |
| Plans (Overview §7): Solo 19 / Plus 49 USDC a month on Elysium, paid from a different account than any strategy master (Backend §9) | new `plan` modal, opened from the profile modal ("Plan") | `subscription.ts payPlan` (USDC approve of the exact price, then `SubscriptionRouter.pay` with that cap; refuses a payer that is a derived master), `paidUntil` |
