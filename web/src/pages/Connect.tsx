import { RegionClosed } from "../components/Layout";
import type { AppState } from "../types";
import { useState } from "react";
import { DERIVE_MESSAGE, brand } from "../sdk";
import { useActions, errorText } from "../wiring/actions";

export function Connect({ state }: { state: AppState }) {
  const act = useActions();
  const [msg, setMsg] = useState<string | null>(null);
  const run = (f: () => Promise<void>) => () => { setMsg(null); f().catch((e) => setMsg(errorText(e))); };
  // A closed region only hides new-risk actions (Agents, Mandate, Fund). Connect and derive are never gated: they are
  // the only way to the master keys, and the exit needs them in every region.
  const closedForNew = state.region === "closed" && state.accounts.length === 0;
  return (
    <>
      <h1>Connect</h1>
      {closedForNew && <RegionClosed />}
      <p>Connect a wallet, then sign one message. The wallet is only used to sign; nothing is sent and nothing costs gas.</p>
      <p className="row">
        <button className="btn" onClick={() => setMsg("WalletConnect is not set up in this build yet. Use a browser wallet.")}>Connect with WalletConnect</button>
        <button className="btn secondary" onClick={act ? run(() => act.connect()) : undefined}>Use browser wallet</button>
      </p>
      {act && state.wallet.connected && <p className="row"><button className="btn" onClick={run(() => act.derive())}>Sign the message</button><button className="btn secondary" onClick={() => act.lock()}>Lock</button></p>}
      {msg && <p role="alert" className="err">{msg}</p>}
      <section aria-labelledby="sig">
        <h2 id="sig">The one signature</h2>
        <p>This is the exact text your wallet will show. Your private strategy accounts are derived from the signature on your device. The signature never leaves your browser.</p>
        <pre className="msg" aria-label="Message to sign">{DERIVE_MESSAGE(brand.name)}</pre>
        <p className="muted">If the text in your wallet differs from the text above, do not sign.</p>
      </section>
    </>
  );
}
