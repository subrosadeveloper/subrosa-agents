# Exit with no website

These scripts take everything out of your Subrosa strategy accounts with nothing of ours running: no website, relayer
or enclave. You need your wallet, a public RPC and (for Hyperliquid) Hyperliquid's own public API. Every run is a dry
run that changes nothing unless you add `--execute`.

1. See your strategy accounts: `/bin/bash app/scripts/exit/derive.sh --index 0 --count 3`.
2. Dry run, to see what would move:
   `/bin/bash app/scripts/exit/exit.sh --chain 99901 --rpc https://rpc.elysium.kinetiq.xyz --to 0xYOUR_WALLET --venues`
3. Do it, sending from your own wallet (your wallet pays the gas):
   add `--execute --self-submit --wallet ledger` to the same line. The script prints the destination in full and asks
   for its last 6 characters before it sends anything. Use a plain wallet address for `--to`: Hyperliquid's
   withdrawal pays the same address on Arbitrum.
4. Run it again. A run after a full exit prints "nothing left". Every option: `/bin/bash app/scripts/exit/exit.sh --help`.

Vault money arrives in your wallet on Elysium; Hyperliquid money arrives on Arbitrum. Moving funds from Elysium back
to HyperEVM over the canonical bridge takes about 24 hours.

If Elysium itself will not take your transactions, there is a slower route around its sequencer through the HyperEVM
delayed inbox (forced inclusion): `/bin/bash app/scripts/exit/exit.sh --forced-inclusion` prints it, and SECURITY.md
"If Elysium will not take your transactions" has the same steps.
