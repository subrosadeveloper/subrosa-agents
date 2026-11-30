// The enclave build line (spec B§4). Mounted on /statements; Status can mount it too: <EnclaveBuild />.
import { useEffect, useState } from "react";
import { enclaveBuild, type EnclaveBuildState } from "../wiring/attestation";

export function EnclaveBuild() {
  const [b, setB] = useState<EnclaveBuildState | null>(null);
  useEffect(() => { let live = true; void enclaveBuild().then((x) => { if (live) setB(x); }); return () => { live = false; }; }, []);
  return (
    <section className="gw-panel" aria-labelledby="enclave-build">
      <h2 id="enclave-build">Enclave build</h2>
      {b === null && <p className="muted">Reading the build from the enclave.</p>}
      {b?.kind === "measured" && (
        <>
          <p>Compose hash: <code>{b.composeHash}</code>{b.version ? `. Version ${b.version}.` : ""}</p>
          <p className="muted">This is the measured build the enclave reports it runs. A different hash here means a different build.</p>
        </>
      )}
      {b?.kind === "unmeasured" && <p role="status" className="err">The enclave reports no measured build{b.version ? ` (version ${b.version})` : ""}. Do not approve an agent key for it.</p>}
      {b?.kind === "down" && <p className="muted">The enclave did not answer, so its build is unknown right now.</p>}
      {b?.kind === "unset" && <p className="muted">This app build has no enclave address, so there is no enclave build to show.</p>}
    </section>
  );
}
