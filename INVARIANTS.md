# Invariants and the tests that check them

Each row is a property the contracts and owner scripts are meant to keep, with the test that fails if it breaks.
Test names are exact; run one with `cd contracts && forge test --match-test <name>`. Shell tests run with
`/bin/bash scripts/deploy/test/<name>.sh`.

Stateful invariants (`invariant_*`) run with the profile in `contracts/foundry.toml` (currently 64 runs, depth 64,
`fail_on_revert = false`). Fuzz tests (`testFuzz_*`) use 256 runs. Fork tests skip unless `ELYSIUM_RPC_URL` is set.

| # | Invariant | Tests |
|---|---|---|
| 1 | The owner can always take everything out. No pause, delay, registry check or allow-list sits on `withdraw`, `withdrawBySig`, `revoke` or `revokeBySig`. The agent can never withdraw. | `invariant_owner_exit_never_blocked`, `test_owner_withdraws_anytime_agent_never` (`contracts/test/AgentVault.t.sol`, `contracts/test/invariant/AgentVaultInvariants.t.sol`); `test_withdrawBySig_and_replay`, `test_revokeBySig`, `test_revoke_kills_agent`; `scripts/deploy/test/test_fork_exit_after_delist_all.sh` |
| 2 | Every agent action is inside the per-trade cap and the rolling day cap (no 24 hours holds more than the cap), and the vault's window counter covers the actions. | `invariant_day_cap`, `testFuzz_day_cap_holds`, `testFuzz_any_24h_stays_inside_the_day_cap`, `test_day_cap_rolls_and_cannot_double_at_midnight`, `test_trade_and_day_caps`, `test_partial_pull_is_fine_but_counted_on_actual` |
| 3 | A swap returns at least the oracle price minus the owner's slippage bound; the agent cannot move that floor. | `test_slippage_floor_is_oracle_based`, `test_oracle_moves_floor_not_agent` |
| 4 | The agent can use only listed adapters and tokens, and only while it is the live agent; swap is its only call that moves funds. | `test_unlisted_adapter_or_token`, `test_only_live_agent`, `test_no_venue_route_in_bytecode` |
| 5 | Registry additions wait out the timelock and need the owner; removals are instant; a delay change is itself timelocked. | `test_adding_power_waits`, `test_only_owner_queues`, `test_delay_change_is_timelocked`, `test_delist_is_instant`, `test_registry_removal_is_instant`, `test_removal_cancels_pending` |
| 6 | Stale feeds and corporate-action windows stop stock trading; a stock listing needs the corporate-action guard. | `test_stale_feed_stops_stock_trading`, `test_corporate_action_window_blocks_trading`, `test_corporate_action_window_edges`, `test_corporate_action_guard_holds_after_effective_time`, `test_stock_listing_requires_action_guard`, `test_bad_and_future_prices` |
| 7 | n/a since the Elysium port: the vault routes no margin (D48: the owner funds their HyperCore account directly), so there is no venue funding to bound. `fundVenue`, `setVenueAccount`, `setVenueAccountBySig` and the registry venue list are gone from the bytecode; the test proves no venue call answers, and check-deploy refuses a deployment whose listings name a venue. | `test_no_venue_route_in_bytecode` (`contracts/test/AgentVault.t.sol`), `scripts/deploy/test/test_check_deploy.sh` |
| 8 | Adapters and gateways hold no tokens after a call, leave zero approvals, refund unused input and cannot be redirected. | `invariant_adapters_hold_nothing` (`contracts/test/adapters/AdaptersInvariant.t.sol`), `test_v3_approval_zero_after_swap`, `test_v4_approval_zero_after_swap`, `test_0x_approval_zero_after_swap`, `test_lifi_approval_zero_after_swap`, `test_partial_fills_refund_the_vault`, `test_v3_redirected_output_reverts`, `test_v4_redirected_output_reverts`, `test_0x_redirected_output_reverts`, `test_lifi_redirected_output_reverts`, `test_no_admin_surface` (`contracts/test/adapters/Adapters.t.sol`) |
| 9 | Owner-signed actions cannot be replayed or altered: the policy, destination and nonce are bound by the signature. | `test_openBySig_gasless_and_no_replay`, `test_openBySig_rejects_tampered_policy`, `test_withdrawBySig_cannot_redirect`, `test_cannot_open_twice_or_reinit` |
| 10 | A vault address is predictable before it is opened and differs per owner. | `test_address_is_predictable_before_open`, `test_same_salt_different_owner_different_vault` |
| 11 | The subscription split is exact (no wei created or lost) and plans do not link to vaults. | `testFuzz_split_exact`, `test_no_link_to_vaults` (`contracts/test/SubscriptionRouter.t.sol`) |
| 12 | The receipt board takes one commitment per epoch, in order, from the reporter only; each leaf is bound to its book and epoch; reporter rotation is public and delayed. | `test_epochs_sequential_and_reporter_only`, `test_leaf_bound_to_book_and_epoch`, `test_rotation_is_public_and_delayed`, `test_book_id_owned_by_admin` (`contracts/test/ReceiptBoard.t.sol`) |
| 13 | Value conversion round-trips within rounding. | `testFuzz_value_roundtrip` (`contracts/test/AgentRegistry.t.sol`) |
| 14 | Deploys end with the Safe as owner of the registry and router, nothing is broadcast unless armed for that chain, a re-run skips what is live, and the batch holds only queue calls. | `test_deploy_owners_are_safe.sh`, `test_unarmed_is_dry_run.sh`, `test_arm_mismatch_stops.sh`, `test_deploy_twice_skips.sh`, `test_batch_has_only_queue_calls.sh`, `test_apply_waits_for_eta.sh` (`scripts/deploy/test/`) |
| 15 | Nothing unsafe is listed by script: on Elysium (W1) only USDC at a fixed 1 USD and 6 decimals is queued, no adapter (even one with a passing fork proof) and no venue, and check-deploy fails on a chain whose registry or listings say otherwise. | `test_listing_gates.sh`, `test_adapter_without_fork_proof_refused.sh`, `test_check_deploy_w1.sh`, `test_testnet_usdc_standin.sh` |

Not covered by an invariant test today: symbolic checks of the value math, and the services under `app/` and `web/`
(they have unit tests, not stateful invariants).
