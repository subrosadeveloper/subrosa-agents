# Threat model

What Subrosa protects, who can act on it, where each trust boundary sits, and the test or file that shows each
defence. Keys and roles are in [SECURITY.md](../SECURITY.md); each invariant and its test is in
[INVARIANTS.md](INVARIANTS.md); the pause levers are in [RUNBOOK-TIMELOCK.md](RUNBOOK-TIMELOCK.md); what to do when
something goes wrong is in [INCIDENT-RUNBOOK.md](INCIDENT-RUNBOOK.md).

Subrosa is pre-launch: nothing in this repository is deployed, and no external audit has been done.

## Assets

| Asset | Where it sits | Worst case |
| --- | --- | --- |
| Vault funds | One `AgentVault` per owner and strategy on Elysium (W1 lists USDC only) | Theft; an exit that is blocked or delayed |
| The owner's Hyperliquid account | Hyperliquid core and HIP-3 dexes, traded by an approved agent key | Funds sent out by the agent key; losses from trades outside the mandate |
| Agent, reporter and keeper keys | Derived and held inside the enclave (dstack confidential VM) | A key leaves the enclave or signs something outside its role |
| The strategy and mandate rules | The enclave's sealed state | Read or changed by the operator |
| Statements | One commitment per epoch on `ReceiptBoard`; each holder's own leaf | A false or rewritten statement; one holder reading another's |
| Registry and router settings | `AgentRegistry`, `SubscriptionRouter`, owned by a Safe | A bad asset, adapter, plan or payee added without notice |
| Subscription payments | `SubscriptionRouter` (holds nothing between calls) | Overcharging; a split that creates or loses value |
| Relayer gas | The relayer's HYPE balance and daily gas allowance | Drained by junk requests, so relayed exits stop |
| The link between a person and a vault | On-chain events, relayer logs, bot storage | Exposed beyond what the owner chose to publish |

## Actors and what they can do

| Actor | Can | Trusted with | Defence (shown in) |
| --- | --- | --- | --- |
| Owner (user wallet) | Derive accounts, set the policy, revoke the agent, withdraw any token at any time | Everything: the wallet is the root of trust | No pause, delay or registry check on the exit (`invariant_owner_exit_never_blocked`, `test_owner_withdraws_anytime_agent_never`) |
| Agent key on the vault | Swap listed assets through listed adapters inside the owner's per-trade and per-day limits and slippage bound | Nothing beyond its policy | `test_only_live_agent`, `test_unlisted_adapter_or_token`, `invariant_day_cap`, `test_slippage_floor_is_oracle_based` (INVARIANTS.md rows 2 to 4) |
| Agent key on Hyperliquid | Place, cancel and modify orders; set leverage | Trading only | Hyperliquid's own rule: an agent key cannot withdraw. Our signer signs L1 trading actions only and refuses sends and staking (`app/test/enclave/venue-signer-l1-only.test.ts`; SECURITY.md accepted risk 2) |
| Relayer | Submit owner-signed calls and pay gas | Liveness only, never funds | Any change to a signed call fails the signature check (`app/test/relayer/immutability.fuzz.test.ts`, `test_withdrawBySig_and_replay`); exits pass no gate of ours (`app/test/relayer/exit-no-gates.test.ts`); limits and the gas allowance (`rate-limits.test.ts`, `exit-allowance.test.ts`, `junk-exits.test.ts`) |
| Enclave operator | Run the host; flip the reduce-only kill switch with the operator token | Liveness; not the keys or strategy | Keys never leave the enclave (`app/test/enclave/keys-never-leave.test.ts`); the kill switch only stops new risk (`kill.reduce-only.test.ts`, `kill.unpause.test.ts`); the exit does not pass through the enclave (`exit-independent.test.ts`) |
| Someone with physical access to the enclave host | Attack the trusted hardware; roll back sealed state | Not trusted | Accepted risks 5 and 9 in SECURITY.md: safety rests on the vault and venue rules, not on the enclave |
| Safe signers (registry and router owner, book admin) | Queue additions, remove instantly, deactivate plans, rotate the reporter after a delay | Listing decisions | Additions wait out a public delay; removals cannot touch vault funds (`test_adding_power_waits`, `test_delay_change_is_timelocked`, `RouterDelay.t.sol`, `test_rotation_is_public_and_delayed`); a plain Safe 1.4.1 only (`test_deploy_owners_are_safe.sh`) |
| Reporter key (enclave) | Post one commitment per epoch | Honest statements | One post per epoch, in order, reporter only (`test_epochs_sequential_and_reporter_only`); the reporter's attestation is published with each rotation |
| Elysium sequencer | Order or refuse Elysium transactions | Liveness | Forced inclusion through the HyperEVM delayed inbox, about 24 hours (`app/scripts/exit/exit.sh --forced-inclusion`; SECURITY.md) |
| Stranger | Call any public function or endpoint, spam, replay, send junk tokens | Nothing | Signature binding and nonces (row 9), rate limits, seat admission (`app/test/enclave/admission.test.ts`, `admission-model.test.ts`), junk tokens are skipped by the exit (`app/scripts/exit/test/test_junk_token.sh`) |
| AI agent or any caller of the public MCP server (`app/src/mcp/`) | Read chain facts, a vault's policy and balances, and receipt-board roots; get UNSIGNED transactions prepared for the vault owner's wallet | Nothing: the server is keyless and signs and sends nothing | Refuses to start with any key, keystore, password or 64-hex value in its environment (`app/test/mcp/config.test.ts`); limits per /64, per /48, in flight and per call (`app/test/mcp/dr2-limits.anvil.test.ts`); not on the exit path |
| Bridged USDC owner | Upgrade the USDC beacon on Elysium | Not trusted, but unavoidable | Accepted in SECURITY.md (trust assumptions); fee-on-transfer leaves the router holding nothing (`SubscriptionRouterToken.t.sol`) |

## Trust boundaries

1. **User wallet to vault contracts.** The owner signs; the contracts check. Nothing of ours sits between the owner's
   `withdraw` or `revoke` and the vault. Shown by INVARIANTS.md row 1 and
   `app/scripts/deploy/test/test_fork_exit_after_delist_all.sh` (withdraw works with every asset and adapter removed).
2. **Relayer.** It carries owner-signed calls and cannot change them. If it is down, out of gas or refuses, the owner
   sends the same call from their own wallet (`exit.sh --execute --self-submit`;
   `app/scripts/exit/test/test_self_submit.sh`, `app/test/relayer/runway-empty-exit.test.ts`).
3. **Enclave (TEE) and its attestation.** The enclave holds the agent keys and runs the mandate. What runs is pinned:
   the image digest in `app/compose.yaml`, the compose hash and the app id, all recomputed from this tree by
   `app/scripts/enclave/attest-check.sh` and compared with the running enclave's quote. On the dstack simulator that
   check is not a hardware attestation and the script says so. The reporter's attestation is published on
   `ReceiptBoard` with every rotation, after the book's delay.
4. **Statements board.** `ReceiptBoard` holds one commitment per epoch; each holder checks their own statement against
   it with `bun src/bin/verify-statement.ts` (`app/test/statements/verify-cli.test.ts`, `reporter-match.test.ts`).
   There is no per-tag route that lets one holder read another's (`no-per-tag-route.test.ts`).
5. **Hyperliquid agent keys.** Trade-only by Hyperliquid's protocol rule. The approval is per venue and expires; the
   owner revokes it at Hyperliquid from their own wallet without us.
6. **Registry and router (Safe).** Adding power is queued in public for the delay; removing power is instant and never
   reaches a vault balance (RUNBOOK-TIMELOCK.md section 6).
7. **The exit path.** `app/scripts/exit/` reads and signs from the owner's wallet against a public RPC and
   Hyperliquid's public API. It never calls a Subrosa host (`app/scripts/exit/test/test_no_subrosa_hosts.sh`) and
   works with the registry emptied and the relayer down (`test_exit_after_delist_all.sh`). If the Elysium sequencer
   refuses, forced inclusion goes around it.
8. **Public MCP server (`app/src/mcp/`, `mcp.subrosa-agents.com/mcp`).** Keyless by construction: it starts only with
   `MCP_PUBLIC=1` and refuses any key, keystore, password, mnemonic or secret variable and any 64-hex value
   (`app/test/mcp/config.test.ts`). It reads the chain through its own `MCP_RPC_URL` (the public RPC by default, refused
   when equal to `RELAYER_RPC_URL`) and returns unsigned transactions that only the vault owner's wallet can sign. It
   is not on the exit path: an exit never calls it. Limits: 60 tool calls a minute per IPv4 address or IPv6 /64, 240 a
   minute per IPv6 /48, 32 tool calls in flight (`BUSY`), 32 upstream RPC requests per call (`RPC_BUDGET`), 5 tokens per
   `sbr_vault`, 64 KB body, 20 messages per batch, the caller address from `X-Forwarded-For` only from loopback (Caddy).
   Text a token contract chooses (its symbol) is untrusted: only a plain ticker of up to 16 characters reaches the
   caller (`app/test/mcp/dr2-limits.anvil.test.ts`).

## Threats and mitigations

| # | Threat | Mitigation | Shown in |
| --- | --- | --- | --- |
| T1 | The agent key takes funds out of the vault | No agent withdraw path; only listed swaps inside the policy | `test_owner_withdraws_anytime_agent_never`, `test_only_live_agent` |
| T2 | The agent key sends funds out of the Hyperliquid account | Protocol rule; our signer signs trading actions only | `app/test/enclave/venue-signer-l1-only.test.ts` |
| T3 | The agent trades outside the owner's limits | Per-trade and rolling 24 h limits checked in the vault | `invariant_day_cap`, `testFuzz_any_24h_stays_inside_the_day_cap` |
| T4 | A swap is sandwiched or priced badly | Minimum output from the registry's price minus the owner's slippage bound | `test_slippage_floor_is_oracle_based`, `test_oracle_moves_floor_not_agent` |
| T5 | A bad price source is listed or a good one fails | Additions are timelocked; a refused, zero or stale price stops new risk and never an exit | `test_source_swap_waits_out_the_timelock`, `test_source_refusals_pass_through` |
| T6 | A malicious adapter or asset is added | Public delay before it applies; the watcher raises every queue; the Safe cancels | `test_adding_power_waits`, `app/scripts/monitor/test/monitor.test.ts` |
| T7 | An adapter keeps tokens or approvals | Adapters end every call holding nothing with zero approvals | `invariant_adapters_hold_nothing` |
| T8 | A signed owner action is replayed, altered or redirected | Policy, destination and nonce bound into the EIP-712 signature | `test_withdrawBySig_and_replay`, `HeldSignatures.t.sol` |
| T9 | A held signature lands after the owner revoked | `revokeBySig`, or a direct revoke plus `invalidateNonce()`; the exit script's `--direct` mode does the second | `test_direct_revoke_then_invalidateNonce_kills_a_held_bind`, `app/scripts/exit/test/test_direct_burns_nonce.sh` |
| T10 | The relayer changes, drops or delays an exit | Signature check; self-submit fallback; exit lane priority | `app/test/relayer/immutability.fuzz.test.ts`, `exit-lane.priority.test.ts`, `test_self_submit.sh` |
| T11 | The relayer is drained by junk requests | Rate limits, pending limits, a shared gas allowance per vault | `app/test/relayer/rate-limits.test.ts`, `junk-exits.test.ts`, `exit-value-fairness.test.ts` |
| T12 | A key leaves the enclave | Keys are derived and used inside; no route returns them | `app/test/enclave/keys-never-leave.test.ts` |
| T13 | The operator runs a different enclave build | Reproducible image; digest pinned in `app/compose.yaml`; recomputed and compared with the quote | `app/scripts/enclave/attest-check.sh`, `app/test/enclave/compose.test.ts` |
| T14 | The operator uses the kill switch to trap funds | It only makes agents reduce-only; closes and every exit keep working | `app/test/enclave/kill.reduce-only.test.ts`, `exit-independent.test.ts` |
| T15 | A false or rewritten statement | One commitment per epoch, in order, reporter only, leaves bound to book and epoch | `test_epochs_sequential_and_reporter_only`, `test_leaf_bound_to_book_and_epoch` |
| T16 | The reporter key is swapped quietly | Rotation is queued in public with its attestation and waits the book's delay | `test_rotation_is_public_and_delayed` |
| T17 | The Safe is weakened (module, guard, odd handler) | Deploy refuses it; check-deploy and the watcher alert | `app/scripts/deploy/test/test_deploy_owners_are_safe.sh`, `test_safe_powers_fork.sh` |
| T18 | An unarmed or wrong-chain broadcast | Owner scripts are dry runs unless armed for that chain | `test_unarmed_is_dry_run.sh`, `test_forge_scripts_refuse_unarmed_99901.sh` |
| T19 | Our servers or website go away | The exit needs only the wallet, a public RPC and Hyperliquid's API | `app/scripts/exit/README.md`, `test_no_subrosa_hosts.sh`, `test_exit_after_delist_all.sh` |
| T20 | The Elysium sequencer refuses exits | Forced inclusion through the HyperEVM delayed inbox, about 24 hours | SECURITY.md "If Elysium will not take your transactions"; `exit.sh --forced-inclusion` |
| T21 | Subscriptions overcharge or link to vaults | Exact split, no link to vaults, payer charged exactly the quote | `testFuzz_split_exact`, `test_no_link_to_vaults` |
| T22 | Logs or the bot leak who owns what | Redacted logs, minimal bot storage, no keys in the bot | `app/test/relayer/log-redaction.test.ts`, `app/test/bot/storage-minimal.test.ts`, `app/test/bot/no-keys.test.ts` |
| T23 | The public MCP server is used to amplify load onto the chain RPC or to starve the relayer's RPC | Per /64 and per /48 buckets, a process-wide in-flight cap, a per-call RPC ceiling, its own RPC endpoint (never the relayer's); the MCP is not on the exit path, so the worst case is a slow convenience API (DR2-L1) | `app/test/mcp/dr2-limits.anvil.test.ts` |
| T24 | A token's symbol carries instructions into an AI agent's tool result (prompt injection) | Symbols are shown only as a plain ticker of up to 16 of `[A-Za-z0-9._-]`, else null, marked `symbolUntrusted`; the server signs nothing, so any transaction still needs the owner's wallet (DR2-L2) | `app/test/mcp/dr2-limits.anvil.test.ts` |
| T25 | The MCP server is run with a key and signs or sends for a caller | Keyless mode only; start refused on any key-like name or 64-hex value; prepare tools return unsigned transactions | `app/test/mcp/config.test.ts`, `app/test/mcp/tools.anvil.test.ts` |
| T26 | One vault's relayer refusal sends every later vault's exit to self-submit (wallet linkage) | Every relayer code is classified; per-step refusals (`dust`, `no_value`, `not_relayed`, `too_costly`, `reverted`) never mark the relayer stalled; self-submit always stays available (DR-1, DR2-L4) | `web/test/wiring/exit.refusal-codes.test.ts`, `web/test/wiring/exit.dust.test.ts` |

## Accepted and out of scope

- Physical access to the enclave host and rollback of its sealed state (SECURITY.md accepted risks 5 and 9).
- No on-chain price on Elysium yet, so W1 lists USDC only (accepted risk 6).
- The bridged USDC token's own owner and the canonical bridge's 24 hour challenge period.
- Hyperliquid's own correctness and availability; the owner's Hyperliquid exit follows Hyperliquid.
- No external audit yet (accepted risk 7). Reviews so far are listed in [AUDITS.md](AUDITS.md).
