import type { AppState } from "../types";
import { useEffect, useState, useSyncExternalStore } from "react";
import { DERIVE_MESSAGE, brand } from "../sdk";
import { useActions, errorText } from "../wiring/actions";
import { WC_UNAVAILABLE, wcProjectId } from "../wiring/env";
import { discoverWallets, type InstalledWallet, type WalletDiscovery } from "../wiring/eip6963";
import { hasSavedPasskey, passkeySupported } from "../wiring/passkey";
import { useDerive } from "../wiring/hooks";

const NO_PRF = "This browser cannot keep your key with a passkey. Sign the message with your wallet: the same wallet re-derives everything on any device; nothing is stored server-side.";

const NONE: InstalledWallet[] = [];

/** The installed browser wallets (EIP-6963, else window.ethereum), live while the page is open. */
function useInstalledWallets(): InstalledWallet[] {
  const [d, setD] = useState<WalletDiscovery | null>(null);
  useEffect(() => { const x = discoverWallets(window); setD(x); return () => x.stop(); }, []);
  return useSyncExternalStore((f) => (d ? d.subscribe(f) : () => {}), () => (d ? d.list() : NONE));
}

export function Connect({ state }: { state: AppState }) {
  const act = useActions();
  const unlocked = useDerive().masters.length > 0; // the session holds the derived accounts (not a chain read)
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const installed = useInstalledWallets();
  const run = (f: () => Promise<void>) => () => { setMsg(null); f().catch((e) => setMsg(errorText(e))); };
  const pick = (f: () => Promise<void>) => run(async () => { await f(); setOpen(false); });
  return (
    <>
      <section className="gw-panel">
        <p>Connect a wallet, then sign one message. The wallet is only used to sign; nothing is sent and nothing costs gas.</p>
        {act && !unlocked && hasSavedPasskey() && (
          <p className="row"><button className="btn" onClick={run(async () => { const r = await act.unlockPasskey(); if (r !== "unlocked") throw new Error(NO_PRF); })}>Unlock with your passkey</button></p>
        )}
        <p className="row">
          <button className="btn" aria-expanded={open} aria-controls="wallet-picker" onClick={() => { setMsg(null); setOpen((o) => !o); }}>Connect wallet</button>
        </p>
        {open && (
          <div id="wallet-picker" className="picker" role="group" aria-label="Choose a wallet">
            {installed.length === 0 && <p className="muted">No browser wallet found on this device.</p>}
            <ul>
              {installed.map((w) => (
                <li key={w.id}>
                  <button className="pick" onClick={act ? pick(() => act.connect(w.provider)) : undefined}>
                    {w.icon ? <img src={w.icon} alt="" width={28} height={28} /> : <span className="pick-icon" aria-hidden="true">{w.name.slice(0, 1)}</span>}
                    <span className="pick-name">{w.name}</span>
                    <span className="tag">Installed</span>
                  </button>
                </li>
              ))}
              <li>
                <button className="pick" onClick={wcProjectId() ? (act ? pick(() => act.connectWalletConnect()) : undefined) : () => setMsg(WC_UNAVAILABLE)}>
                  <span className="pick-icon" aria-hidden="true">W</span>
                  <span className="pick-name">WalletConnect<span className="muted pick-sub">QR code on a computer, wallet app on a phone</span></span>
                </button>
              </li>
            </ul>
          </div>
        )}
        {act && state.wallet.connected && <p className="row"><button className="btn" onClick={run(() => act.derive())}>Sign the message</button><button className="btn secondary" onClick={() => act.lock()}>Lock</button></p>}
        {act && unlocked && <PasskeySave />}
        {msg && <p role="alert" className="err">{msg}</p>}
      </section>
      <section aria-labelledby="sig">
        <h2 id="sig">The one signature</h2>
        <p>This is the exact text your wallet will show. Your private strategy accounts are derived from the signature on your device. The signature never leaves your browser.</p>
        <pre className="msg" aria-label="Message to sign">{DERIVE_MESSAGE(brand.name)}</pre>
        <p className="muted">If the text in your wallet differs from the text above, do not sign.</p>
      </section>
    </>
  );
}

/** Web app with passkeys (Overview W1): the derived root stays on this device, sealed under the passkey. */
function PasskeySave() {
  const act = useActions();
  const [msg, setMsg] = useState("");
  const [saved, setSaved] = useState(() => hasSavedPasskey());
  if (!passkeySupported()) return null;
  if (saved) return <p className="muted">A passkey on this device unlocks your accounts. Nothing is stored server-side.</p>;
  return (
    <>
      <p className="row"><button className="btn secondary" onClick={() => { setMsg(""); act?.savePasskey().then((r) => { if (r === "saved") setSaved(true); else setMsg(NO_PRF); }, (e) => setMsg(errorText(e))); }}>Save with a passkey</button></p>
      {msg && <p role="alert" className="err">{msg}</p>}
    </>
  );
}
