import { useRef, useState } from "react";
import type { AppState } from "../types";
import { useActions, errorText } from "../wiring/actions";
import type { ExitStep } from "../wiring/exit";
import { LINKAGE_WARNING } from "../wiring/exit";

// The no-website guide: a static site page (site/src/app/exit-without-website), served when this app is down.
export const EXIT_GUIDE_URL = "/exit-without-website/";

const GROUPS: [string, string][] = [["vault", "Vault withdrawals"], ["venue", "Venue withdrawals"], ["revoke", "Key revokes"]];

export function Exit({ state }: { state: AppState }) {
  const act = useActions();
  const [dest, setDest] = useState("");
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<ExitStep[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const valid = /^0x[0-9a-fA-F]{40}$/.test(dest.trim());
  // r2-r2_web_exit-02: "send it myself" is offered from the start and stays usable during a run: choosing it stops
  // the current run at once and starts again from the user's own wallet, so our relayer never holds the exit.
  const run = useRef<AbortController | null>(null);
  const go = (selfSubmit: boolean) => {
    if (!act) return;
    run.current?.abort();
    const ac = new AbortController(); run.current = ac;
    setBusy(true); setErr(null); setSteps([]);
    act.runExit({ destination: dest.trim(), confirmed: ok ? dest.trim() : "", selfSubmit, signal: ac.signal }, (s) => { if (!ac.signal.aborted) setSteps((all) => [...all.filter((x) => x.id !== s.id), s]); })
      .catch((e) => { if (!ac.signal.aborted) setErr(errorText(e)); }).finally(() => { if (run.current === ac) setBusy(false); });
  };
  const relayerDown = state.relayer === "down";
  return (
    <>
      <section className="gw-panel exit-guide">
        <p>This works in every state: with the relayer down, with the kill switch on, and with no mandate set.</p>
        <p id="exit-time">Your vault on Elysium pays out to the address you type. If you then move those funds back from Elysium to HyperEVM over the canonical bridge, that takes about 24 hours. Nothing here can make it faster, and nothing here can stop it.</p>
        <p id="exit-hl">The exit also checks Hyperliquid: your spot balance and every dex. USDC there moves to your main Hyperliquid account with your own signature, then Hyperliquid pays it out on Arbitrum. That leg does not wait for the bridge.</p>
      </section>
      <div className="gw-panel exit-form">
        {act && (
          <section aria-labelledby="dest">
            <h2 id="dest">Where your funds go</h2>
            <div className="field">
              <label htmlFor="dest-in">Send everything to this address</label>
              <input id="dest-in" value={dest} onChange={(e) => { setDest(e.target.value); setOk(false); }} spellCheck={false} autoComplete="off" aria-invalid={dest !== "" && !valid ? true : undefined} />
            </div>
            {valid && (
              <>
                <p>Check every character. Your funds will go to:</p>
                <pre className="msg" aria-label="Destination address">{dest.trim()}</pre>
                <p><label><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> This is my address, and I checked it.</label></p>
              </>
            )}
          </section>
        )}
        {relayerDown && <p role="status">Our relayer is not answering right now. Send it yourself from your wallet below; it does not need the relayer.</p>}
        <p><button className="btn exit-btn" disabled={!!act && (!valid || !ok || busy)} onClick={() => go(false)}>Withdraw everything and revoke</button></p>
        <p><button className="btn secondary" disabled={!!act && (!valid || !ok)} onClick={() => go(true)}>Send it myself from my wallet</button></p>
        <p className="muted">{LINKAGE_WARNING} You can switch to this at any time, also during a run.</p>
        <p className="muted">Your wallet will ask for each signature. Nothing here can delay or block it.</p>
        {err && <p role="alert" className="err">{err}</p>}
      </div>
      {steps.length > 0 && (
        <section aria-labelledby="prog">
          <h2 id="prog">Progress</h2>
          <ul>{steps.map((s) => <li key={s.id}>{s.label}: {s.status === "running" ? "in progress" : s.status === "ok" ? "done" : s.status === "skipped" ? "not needed" : "did not go through"}{s.detail ? `. ${s.detail}` : ""}</li>)}</ul>
        </section>
      )}
      <section aria-labelledby="steps">
        <h2 id="steps">What it does, step by step</h2>
        {state.exitSteps.length === 0 && <p>Nothing to withdraw yet: no accounts or keys were found for this wallet.</p>}
        {GROUPS.map(([g, title]) => {
          const items = state.exitSteps.filter((s) => s.group === g);
          return items.length ? (
            <div key={g}><h3>{title}</h3><ul>{items.map((s) => <li key={s.id}>{s.label}</li>)}</ul></div>
          ) : null;
        })}
      </section>
      <p>Without this website: <a href={EXIT_GUIDE_URL}>read the guide to exiting with only your wallet and a block explorer</a>.</p>
    </>
  );
}
