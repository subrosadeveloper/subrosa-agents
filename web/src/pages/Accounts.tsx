import type { AppState } from "../types";
import { countdown } from "../format";
import { Link } from "react-router-dom";
import { useState } from "react";
import { useActions, errorText } from "../wiring/actions";

export function Accounts({ state }: { state: AppState }) {
  const act = useActions();
  const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const closed = state.region === "closed";
  const open = (i: number, selfSubmit: boolean) => () => {
    setMsg(null); setBusy(true);
    act?.openVault(i, selfSubmit).then(() => setMsg({ text: "The vault is open.", err: false }), (e) => setMsg({ text: errorText(e), err: true })).finally(() => setBusy(false));
  };
  return (
    <>
      <h1>Strategy accounts</h1>
      <p>You can have one to three accounts. Each is derived in your wallet and holds its own funds.</p>
      {state.accounts.length === 0 && <p className="muted">No accounts yet. Connect a wallet to derive your account.</p>}
      {msg && (msg.err ? <p role="alert" className="err">{msg.text}</p> : <p role="status">{msg.text}</p>)}
      {state.accounts.map((a) => (
        <article key={a.index} className="card" aria-labelledby={`acc-${a.index}`}>
          <h2 id={`acc-${a.index}`}>{a.label}</h2>
          <dl>
            <dt>Master address</dt><dd className="addr">{a.master}</dd>
            <dt>{a.opened === false ? "Vault address to fund" : "Vault address"}</dt><dd className="addr">{a.vault}</dd>
            <dt>Balances</dt><dd>{a.balances.length ? a.balances.map((b) => `${b.amount} ${b.token}`).join(", ") : "None yet"}</dd>
          </dl>
          {a.opened === false && (
            <section aria-labelledby={`open-${a.index}`}>
              <h3 id={`open-${a.index}`}>Open the vault</h3>
              <p>This vault is not open yet. Its address is fixed by your account, so you can deposit to it before it opens (see Funding). Once it holds funds, the relayer opens it and pays the gas. You can also open it now and pay the gas from your wallet.</p>
              <p className="row">
                <button className="btn" disabled={closed || busy || a.balances.length === 0} onClick={open(a.index, false)}>Open with the relayer</button>
                <button className="btn secondary" disabled={closed || busy} onClick={open(a.index, true)}>Open and pay the gas myself</button>
              </p>
              {a.balances.length === 0 && <p className="muted">The relayer opens a vault only after a deposit arrives.</p>}
            </section>
          )}
          <h3>Venue keys</h3>
          <ul>
            {state.keys.filter((k) => k.account === a.index).map((k) => (
              <li key={k.id}>{k.venue}: {k.status === "expired" ? "expired" : k.status === "pending" ? "waiting for your approval" : countdown(k.expiresAtMs, state.nowMs)}</li>
            ))}
            {state.keys.filter((k) => k.account === a.index).length === 0 && <li>No venue keys. <Link to="/agents">Approve one</Link></li>}
          </ul>
        </article>
      ))}
      <p><Link to="/exit">Withdraw everything and revoke</Link></p>
    </>
  );
}
