# Run the enclave on the dstack simulator

The enclave service is built to run in a dstack confidential VM. Until a real TDX host is rented it runs on the free
dstack simulator: the official guest-agent simulator, built from the dstack source at one pinned commit. Needs Docker
with buildx (`brew install docker-buildx`) and python3. Everything is local: two containers, one loopback port, test
keys only.

| Step | Command |
|---|---|
| Build the enclave image and prove the build is reproducible | `bash app/scripts/enclave/build.sh --prove` |
| Check that this tree builds the digest pinned in `app/compose.yaml` | `bash app/scripts/enclave/build.sh --check` |
| Build the simulator image (first time: 10 to 20 minutes) | `bash app/scripts/enclave/sim-build.sh` |
| Start the simulator and the enclave | `bash app/scripts/enclave/sim-up.sh` |
| Compare a fresh quote with the measurement this repo expects | `bash app/scripts/enclave/attest-check.sh` |
| Smoke test through the running enclave | `bash app/scripts/enclave/smoke.sh` |
| Stop and remove both containers, the network and the volumes | `bash app/scripts/enclave/sim-down.sh` |

What runs: containers `subrosa-dstack-sim` (no network, read-only, uid 1000) and `subrosa-enclave-sim` (the image
exactly as `app/compose.yaml` pins it), compose project `subrosa-enclave-sim`, API on `127.0.0.1:48787`
(`SUBROSA_SIM_PORT` changes it). `app/compose.sim.yaml` is a simulator-only overlay: it is not measured and never
deployed.

How the measurement is built, and what `attest-check.sh` recomputes from the repo:

1. Image digest. `app/Dockerfile` pins its base image by digest, installs from the frozen lockfile with no package
   scripts, and is built with a fixed `SOURCE_DATE_EPOCH` and rewritten layer timestamps, so the same sources give the
   same digest (`build.sh --prove` builds twice with no cache and compares).
2. Compose hash. `app/compose.yaml` names that image by digest. `app/scripts/enclave/app-compose.sh` embeds the compose
   file byte for byte in `app/app-compose.json`; the compose hash is the sha256 of that file. A change to any enclave
   source changes the image digest, so `build.sh --pin` and a commit of both files are part of every enclave release.
3. Quote. dstack puts the compose hash in MRCONFIGID and extends RTMR3 with the events `app-id` and `compose-hash`
   before the app starts. The script asks the guest agent for a quote over fresh report data, replays the event log
   against RTMR0-3, and compares MRCONFIGID, the two events, the agent's `Info` and `/v1/health` with the expected
   values. It also checks that the running container is the pinned digest.

A simulator quote is not a TDX attestation, and the script prints that every time. The simulator replays a recorded
quote: no hardware measures anything, the signature is not valid and is not checked, the firmware and OS measurements
are the recording's, and its keys come from public test keys, so data sealed on the simulator is not confidential.
`sim-up.sh` writes this repo's compose hash and app id into the recording the way a dstack host would at launch (the
stock recording names another app); what the check proves is the chain from sources to image digest to compose hash to
the fields of a quote, and that the script reads a quote correctly.

The smoke test uses a fresh throwaway wallet per run, kept in `~/.subrosa/enclave-test/sim` (mode 600, never printed),
and sends nothing to any chain or venue, so its wallet never gets a seat (a seat needs a venue to accept an agent
approval). It checks what a master with no seat can see: health; a signed `/agents` call that derives an agent key and
answers the approval and a ticket, storing nothing; that a forged ticket and a wrong approval are refused before any
venue call; that the brake, status, mandate and Telegram link routes answer 401 without a seat; and, after a container
restart, that a ticket from before it is still the enclave's own (the root the keys derive from comes from the key
service, not from a file). The enclave serves no statements; those come from the statements service.

The venue the enclave gives a seat for: `hl-tradexyz` (Hyperliquid perps and the trade.xyz HIP-3 dex). The vault's
policy agent on Elysium yields no seat: nothing confirms its approval yet (an on-chain read of the
vault policy is not wired), so its activation is refused and it is left out of `ENCLAVE_VENUES` by default. See
SECURITY.md, accepted risk 11.

Left for a real TDX host (nothing here is a claim about one):

- Build the image for `linux/amd64` on the release machine (a digest is per platform; a build on Apple silicon gives
  the `linux/arm64` one), push it to a registry and name it `<registry>/subrosa-enclave@sha256:...` in
  `app/compose.yaml`. That changes the compose hash. Repeat the two-build proof on a second machine.
- Verify the quote signature and Intel collateral (DCAP), and the TCB status. `attest-check.sh` does not do this.
- Compare MRTD, RTMR0-2 and the `os-image-hash` and `key-provider` events with the published dstack OS image and the
  key service in use.
- The app id on a real deployment may be an app contract address rather than the first 20 bytes of the compose hash;
  the compose hash must then be allow-listed there, and published where users can compare it.
- Serve the quote to users (today the check reads it from inside the container) with report data bound to a value
  the user picks or to the enclave's own public key.

If Docker reports `docker-credential-desktop: executable file not found`, point `DOCKER_CONFIG` at a directory whose
`config.json` has no `credsStore` (every image here is public or local).
