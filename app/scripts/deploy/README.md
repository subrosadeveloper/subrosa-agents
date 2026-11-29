# Deploy from a fresh clone

Nothing is deployed to mainnet. These steps are what the owner scripts do; run them first against a local anvil
(chain 31337), where they always broadcast. Requirements: Foundry (`~/.foundry/bin/forge` and `cast`), `jq`, `/bin/bash`.

1. Fill the config. `contracts/script/config/<chainId>.json` needs `safe`, `usdc` and the four `payees` (ops, treasury,
   perks, burn), plus the venue addresses; a missing or zero field stops the script. `registryDelaySecs` is 172800 (2 days).
   On 99901 it also needs `safeThreshold` (2 or more) and `safeOwners` (the Safe's signers); the committed file has
   them, and `safe` stays the zero address until the Safe is created (the file's `_note` says how).
   `payees.burn` is the burn escrow Safe (D74): `burnEscrow` `0xd6db303D4EDA9407353306BE58EB31bd16268f6b` with `burnEscrowSaltNonce` 1, the owner
   Safe's signers and threshold (the owner Safe uses saltNonce 0). The 5% burn share is held there until the project token and a
   pool exist, then used to buy and burn. Deploy.s.sol creates it before the router when it has no code yet and stops
   unless its address, threshold and signers equal the config; deploy.sh refuses a dead or zero burn payee on 99901.
   `contracts/script/listings/<chainId>.json` is the list of assets, adapters and venues to queue.
2. Dry run. `/bin/bash app/scripts/deploy/deploy.sh <chainId> <rpcUrl>` simulates against the live chain, sends nothing and
   ends with `DRY RUN`. It checks the chain id, the config and that the Safe has code.
3. Arm. Off 31337 nothing is broadcast unless `SUBROSA_ARM=<chainId>` is set. On 99901 the chain id is typed again at a
   prompt. A mismatched value stops with nothing sent. The signer is the Foundry keystore account `subrosa-deployer`;
   forge asks for its password at a hidden prompt.
   On testnet 99801 use `SUBROSA_ACCOUNT=subrosa-testnet-deployer` (keystore linked into `~/.foundry/keystores`).
   Before arming, `/bin/bash app/scripts/deploy/doctor.sh` (or `doctor.sh mainnet`) checks the testnet wallets read-only: each keystore and its
   password file exist with mode 600, each opens to the address in the private wallet runbook (or `SUBROSA_WALLETS_ENV`,
   lines `<role>=0x<address>`), and each balance on 99801. It never signs or sends.
4. Deploy. With the arm set, the same command deploys every contract that is not already live and writes
   `app/deployments/<chainId>.json`. Re-running skips a stage only when its recorded address still holds code and its recorded init-code digest equals this build's creation code plus constructor arguments, so a code or config change deploys that stage again. It then
   checks that the registry and router are owned by the Safe, with no pending owner, and that the delay matches the config.
   The deployer key never owns a contract. Afterwards, `/bin/bash app/scripts/deploy/check-deploy.sh <chainId> <rpcUrl>` reads the chain (no
   transaction) and fails on any mismatch in bytecode hashes, owners, delays, links or immutables.
5. Queue listings. `/bin/bash app/scripts/deploy/queue-listings.sh <chainId> <rpcUrl>` reads the chain, leaves out what is
   already listed or pending, and writes a Safe Transaction Builder batch to
   `app/scripts/deploy/out/<chainId>/queue-batch.json` (also `queue-calls.txt`, one call per line). It sends nothing; the
   Safe signers sign and execute the batch. The batch holds only `queueAsset`, `queueAdapter`, `queueVenue` and `openBook`
   calls. A listed asset whose on-chain config differs from the file is
   reported, not re-queued.
6. Apply listings. After the delay, `/bin/bash app/scripts/deploy/apply-listings.sh <chainId> <rpcUrl>` applies every queued
   item whose eta has passed (the apply calls are permissionless) and prints the UTC eta of any that must still wait.
   It is armed the same way as step 3.

Checks that run in the test suite: `app/scripts/deploy/test/` (owners are the Safe, unarmed is a dry run, a re-run skips,
the batch holds only queue calls, apply waits for the eta, the wallet doctor). Local public CI steps: `bash .github/scripts/ci-local.sh`.
