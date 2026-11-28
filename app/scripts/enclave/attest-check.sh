#!/bin/bash
# Recomputes the measurement this repo expects and compares it with a fresh quote from the running enclave's guest
# agent (start it with app/scripts/enclave/sim-up.sh). macOS bash 3.2 safe.
#
# Expected, from the repo alone:
#   image digest  = reproducible build of app/Dockerfile from this tree; must equal the digest in app/compose.yaml
#   compose hash  = sha256(app/app-compose.json), which embeds app/compose.yaml (and so the image digest)
#   app id        = first 20 bytes of the compose hash (dstack's default; a real deployment may use an app contract)
# Compared with: MRCONFIGID and the RTMR3 event log in the quote, the guest agent's Info, and /v1/health.
#
# ON THE SIMULATOR THIS IS NOT A TDX ATTESTATION. The output says so; never publish a simulator quote as proof.
set -eu
. "$(dirname "$0")/lib.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

echo "== expected measurement (from this repo)"
HASH="$(bash "$ROOT/app/scripts/enclave/app-compose.sh" --check)"
PIN="$(pinned_digest "$COMPOSE" "$ENCLAVE_REPO")"
[ -n "$PIN" ] || die "app/compose.yaml does not pin the enclave image by digest"
BUILT="$(build_enclave)" || die "image build failed"
[ "$BUILT" = "$PIN" ] || die "image built from this tree is $BUILT but app/compose.yaml pins $PIN"
APPID="$(python3 -I "$ROOT/app/scripts/enclave/attest_lib.py" app-id "$HASH")"
echo "image digest  $PIN (rebuilt from this tree: same)"
echo "compose hash  $HASH"
echo "app id        $APPID"

echo "== running enclave"
RUNNING="$(docker inspect --format '{{.Image}}' "$SIM_ENCLAVE" 2>/dev/null)" || die "container $SIM_ENCLAVE is not running (app/scripts/enclave/sim-up.sh)"
[ "$RUNNING" = "$PIN" ] || die "container $SIM_ENCLAVE runs image $RUNNING, not the pinned $PIN"
echo "PASS  container $SIM_ENCLAVE runs the pinned image digest"
HEALTH="$(curl -fsS -m 5 "http://127.0.0.1:$SIM_PORT/v1/health" | sed -n 's/.*"composeHash":"\([0-9a-f]*\)".*/\1/p')"

# fresh report data: sha256("subrosa-attest-check-v1" | compose hash | nonce), then 32 zero bytes
NONCE="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
RD="$(printf 'subrosa-attest-check-v1|%s|%s' "$HASH" "$NONCE" | shasum -a 256 | cut -d' ' -f1)0000000000000000000000000000000000000000000000000000000000000000"
docker exec -i -e RD="$RD" "$SIM_ENCLAVE" bun run - > "$TMP/dump.json" <<'JS' || die "could not fetch a quote from the guest agent"
const call = async (m, b) => {
  const r = await fetch(`http://localhost/${m}`, { unix: process.env.DSTACK_SIMULATOR_ENDPOINT || "/var/run/dstack.sock", method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  if (!r.ok) throw new Error(`${m} http ${r.status}`);
  return r.json();
};
const info = await call("Info", {});
const quote = await call("GetQuote", { report_data: process.env.RD });
delete info.app_cert; delete info.tcb_info;
console.log(JSON.stringify({ info, quote }));
JS
echo "== quote from the guest agent"
RC=0
python3 -I "$ROOT/app/scripts/enclave/attest_lib.py" verify "$TMP/dump.json" "$HASH" "$RD" "$HEALTH" || RC=1

KIND="real"
if [ "$(docker inspect --format '{{.Config.Image}}' "$SIM_DSTACK" 2>/dev/null | cut -d@ -f1)" = "$SIM_REPO" ]; then KIND="simulator"; fi
echo "== what this is worth"
if [ "$KIND" = "simulator" ]; then
  echo "SIMULATOR: THIS IS NOT A TDX ATTESTATION."
  echo "  - The quote is a recorded fixture replayed by the dstack simulator. No hardware measured anything."
  echo "  - Its signature is NOT valid and was NOT checked (the simulator rewrites report data without re-signing)."
  echo "  - sim-up.sh wrote this repo's compose hash and app id into the fixture, as a dstack host would at launch;"
  echo "    the checks above prove the chain repo -> image digest -> compose hash -> MRCONFIGID/RTMR3 and that this"
  echo "    script reads a quote correctly. They do not prove that any machine ran this code."
  echo "  - MRTD and RTMR0-2 (firmware, kernel, OS image) are the fixture's and are not compared to anything."
  echo "  - Keys from the simulator come from public test keys: data sealed here is not confidential."
fi
if [ "$RC" -ne 0 ]; then echo "attest-check: FAILED"; exit 1; fi
echo "attest-check: ok ($KIND): quote binds compose hash $HASH"
