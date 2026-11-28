# fork run on 86bceb1: SUBROSA_FORK_PORT=49710 /bin/bash app/scripts/fork/run.sh (local anvil fork of Elysium mainnet state)
121 of 121 passed (exit 0)

# forge fork suite: ELYSIUM_RPC_URL=<public Elysium RPC> forge test --match-path 'test/fork/*'
[PASS] test_fork_subscription_with_permit() (gas: 1415928)
[PASS] test_fork_usdc_is_the_bridged_token() (gas: 66559)
[PASS] test_fork_vault_lifecycle() (gas: 1620681)
Suite result: ok. 3 passed; 0 failed; 0 skipped; finished in 18.64s (27.59s CPU time)
