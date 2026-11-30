# Staging stack (stand-in for Elysium testnet 99801)

The spec asks for testnet checks on Elysium testnet (Backend 12 step 6, B:280-284; Overview W0, O:173; DEV-TIPS
Testing, T:24 and T:63-66). The Elysium faucet refuses addresses with no mainnet HyperEVM/Hyperliquid balance, so the
owner decided to stage it on our side (D78). This folder runs every check the spec lists on this Mac, as close to the
real chain as a fork allows. The report states which checks only real testnet can prove, and why.

## Run it

```
/bin/bash app/scripts/staging/up.sh        # boots the stack (about 2 minutes); --no-enclave / --no-site to skip parts
/bin/bash app/scripts/staging/checks.sh    # runs the checks in order; writes out/staging-report-<UTC date>.md
/bin/bash app/scripts/staging/down.sh      # stops only what up.sh started (pids in out/pids; never by pattern)
```

Needs anvil, forge and cast in `~/.foundry/bin`, bun, Homebrew Postgres (`/opt/homebrew/bin/initdb`), docker
(colima) with the pinned enclave and simulator images (`app/scripts/enclave/sim-build.sh`), and `bun install` in app/,
sdk/ and web/. Staging is not part of ci-local.

## What up.sh starts

| Part | Port (first free from) | How |
|---|---|---|
| anvil fork of Elysium mainnet, chain id 31337 | 19545 | `fork/run.sh --setup-only`: the real `deploy.sh`, `queue-listings.sh`, `apply-listings.sh` |
| owner Safe, burn escrow Safe | - | real Safe 1.4.1 proxies from the chain's ProxyFactory with the 99901 signers and threshold (`SUBROSA_FORK_REAL_SAFE=1`); owner calls go out as the Safe address (impersonated) |
| registry, factory, router with plans, ReceiptBoard | - | `Deploy.s.sol` through `deploy.sh` |
| CoreWriter stub, DepositWalletGateway, HyperCorePriceSource over MockBboPrecompile | - | `forge create` (W1.5 parts; not in the W1 deploy) |
| Postgres (private cluster in out/pg) | 19632 | `initdb` + `pg_ctl`, then `src/bin/migrate.ts` |
| statements service | 19790 | `src/bin/statements.ts`, dev sealer; its reporter is the receipt book's reporter |
| relayer | 19645 | `fork/relayer.ts` (the real `createRelayer`, fresh in-memory hot wallet) |
| enclave on the dstack simulator | 19787 | `enclave/sim-up.sh`: containers subrosa-dstack-sim, subrosa-enclave-sim, subrosa-keeper-sim |
| site | 19173 | `vite build` with `VITE_*` pointed at the services above, then `vite preview` |

The site build swaps in the staging addresses for chain 31337 in `web/src/generated/contracts.json` and restores the
file right after the build.

## What each check proves

| Check | Spec | Proves on staging | Only real testnet proves |
|---|---|---|---|
| approveAgent expiry round trip | B:281, T:24 | the master signs the approve, the signature recovers, the name ends `valid_until <unix ms>` equal to the validity (25-30 days); the Hyperliquid TESTNET exchange's answer to one POST from an unfunded master is recorded | the venue accepting the approve (needs a funded testnet master) with the keeper as submitter |
| bind + intent + callback dedupe | B:282 | bind once, intent nonce 1, keeper callback settles, duplicate, stranger and unknown callbacks revert, gateway deposit, on the fork; forge suites CoreWriterAndGateway and HyperCoreBind | the escrow refund on the real ElysiumCoreWriter (not deployed anywhere yet) |
| precompile read gas | B:283 | CANNOT. Gas of HyperCorePriceSource over a mock precompile, the mid price, the wide-spread refusal | real precompile gas and staleness |
| canonical bridge round trip, ~24 h | B:284, T:65 | CANNOT. Bridge contracts have code on the fork, USDC's gateway is the documented one, the built Exit page says "about 24 hours" | both legs and the challenge window (a fork has no sequencer or outbox) |
| fork test of listed assets and pools | B:285 | every 99901 listing live on the fork registry, Uniswap contracts live, HYPE book readable (info API, read only) | - |
| plans pay + gate | O:148-149 | the fork exercise's Subscriptions steps and the enclave's Paid-event reader tests | - |
| every transaction on the fork | O:173 W0 | `fork/run.sh --again`: N of N | - |
| exit with the relayer down | exit never gated | relayer stopped, `exit.sh --execute --self-submit` empties the vault to the typed address | - |
| keeper load, 5-10 updates/s per master | T:66 | 3 masters x 10 intents/s for 20 s into the CoreWriter stub, every intent mined and settled once, duplicates refused | real HyperCore testnet order rates (W1 submits no intents, D47) |
| sealed statement end to end | T:64 | the staging statements service runs with the book's reporter; statements e2e (post root, decrypt, Merkle proof) and board-compat tests | - |
| enclave on the simulator | O:173 W0 | 3 containers up with the pinned image, health ok | a fresh TDX quote from a real CVM |

## Safety

Fork only: chain id 31337, every send goes to the local anvil (`need_fork`), senders are fresh impersonated addresses
(never anvil's default accounts). One request leaves the Mac with a signature: the approveAgent POST to the Hyperliquid
TESTNET exchange from a fresh, unfunded, in-memory master. No key is printed or written.
