import { RegionClosed } from "../components/Layout";
import type { AppState } from "../types";
import { DERIVE_MESSAGE, brand } from "../sdk";

export function Connect({ state }: { state: AppState }) {
  const closedForNew = state.region === "closed" && state.accounts.length === 0;
  return (
    <>
      <h1>Connect</h1>
      {closedForNew && <RegionClosed />}
      <p>Connect a wallet, then sign one message. The wallet is only used to sign; nothing is sent and nothing costs gas.</p>
      <p className="row">
        <button className="btn" disabled={closedForNew}>Connect with WalletConnect</button>
        <button className="btn secondary" disabled={closedForNew}>Use browser wallet</button>
      </p>
      <section aria-labelledby="sig">
        <h2 id="sig">The one signature</h2>
        <p>This is the exact text your wallet will show. Your private strategy accounts are derived from the signature on your device. The signature never leaves your browser.</p>
        <pre className="msg" aria-label="Message to sign">{DERIVE_MESSAGE(brand.name)}</pre>
        <p className="muted">If the text in your wallet differs from the text above, do not sign.</p>
      </section>
    </>
  );
}
