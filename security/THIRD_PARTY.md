# Third-party and vendored code

What the repository carries that looks like library code, where it comes from, and what is and is not known.

## Solidity helpers

These five files are small, self-contained and live in the repository. For none of them is an upstream project, commit
or version recorded, and none carries a third-party copyright notice. They are treated as part of this repository
(MIT, see `LICENSE`). Each file header says the same, and names the specification it follows.

| File | What it does | Specification it follows |
|---|---|---|
| `contracts/src/libraries/ECDSA.sol` | `ecrecover` wrapper for 65-byte signatures | EIP-2 low-s rule; v in {27, 28}; rejects the zero address |
| `contracts/src/libraries/SafeTransferLib.sol` | ERC-20 `safeTransfer`, `safeTransferFrom` and `safeTransferETH`; tolerate tokens returning nothing and reject false | ERC-20 |
| `contracts/src/utils/EIP712.sol` | Domain separator with a chain-id check | EIP-712 |
| `contracts/src/utils/Owned2Step.sol` | Two-step ownership transfer | Common two-step ownership pattern |
| `contracts/test/utils/TestBase.sol` | Subset of the Foundry cheatcode interface, so tests compile without `forge install` | Foundry `Vm` interface (tested with Foundry 1.8.x) |

`contracts/test/utils/VmExt.sol` adds a few more cheatcode declarations in the same way.

If one of these is later found to derive from a published library, this table gets the project, version and licence in
the same change that names it.

## Interfaces declared against an upstream ABI

| File | Upstream | Licence upstream | What is in this repository |
|---|---|---|---|
| `contracts/src/interfaces/IPyth.sol` | Pyth's `IPyth` and `PythStructs.Price` in `@pythnetwork/pyth-sdk-solidity` (github.com/pyth-network/pyth-crosschain, `target_chains/ethereum/sdk/solidity`; npm 4.3.1 checked 2026-11-27) | Apache-2.0 | One struct (`Price`: `price`, `conf`, `expo`, `publishTime`) and one function (`getPriceUnsafe`), declared so the ABI matches Pyth's contract. No upstream code is copied and the file carries no Pyth notice; it is marked MIT with the rest of the repository. Used only by `contracts/src/prices/PythPriceSource.sol`. Elysium has no Pyth contract today, so nothing deployed reads it. |

## Dependencies installed from registries

Declared in `app/package.json`, `sdk/package.json` and `web/package.json`; resolved versions are in each `bun.lock`.
Every dependency is pinned to the exact version in its lockfile (no `^` or `~` range; `.github/scripts/check-hygiene.py`
fails on one). Installs use `--frozen-lockfile` (the release gate and the deploy add `--ignore-scripts`), and every `bunfig.toml`
sets `minimumReleaseAge` to 7 days. There are no git submodules and no vendored npm packages.

`web/` pins `@walletconnect/ethereum-provider` 2.26.0 (which brings `@reown/appkit` 1.8.19 for the QR modal). These are
not open-source licences: they ship under the WalletConnect Community License and the Reown Community License (Reown,
Inc., August 2025; the `LICENSE.md` in each package). The code is loaded only when the user presses "Connect with
WalletConnect" and only when the build has a Reown project id (`VITE_WC_PROJECT_ID`).

## Toolchain

Foundry (solc 0.8.28, evm_version cancun), Bun 1.4.4 (`packageManager` and `engines`), Node for the SDK compile step.

The enclave image is built on `oven/bun:1.4.4-alpine`, pinned by digest in `app/Dockerfile`. The dstack simulator used
for local runs is built from the dstack source (github.com/Dstack-TEE/dstack, Apache-2.0) at the commit pinned in
`app/enclave-sim/Dockerfile.simulator`, on `rust:1.92-bookworm` and `debian:bookworm-slim`, both pinned by digest. None
of that source is copied into this repository, and the simulator image is never deployed.
