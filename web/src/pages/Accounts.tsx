import type { AppState } from "../types";
import { countdown } from "../format";
import { Link } from "react-router-dom";

export function Accounts({ state }: { state: AppState }) {
  return (
    <>
      <h1>Strategy accounts</h1>
      <p>You can have one to three accounts. Each is derived in your wallet and holds its own funds.</p>
      {state.accounts.length === 0 && <p className="muted">No accounts yet. Connect a wallet to derive your account.</p>}
      {state.accounts.map((a) => (
        <article key={a.index} className="card" aria-labelledby={`acc-${a.index}`}>
          <h2 id={`acc-${a.index}`}>{a.label}</h2>
          <dl>
            <dt>Master address</dt><dd className="addr">{a.master}</dd>
            <dt>Vault address</dt><dd className="addr">{a.vault}</dd>
            <dt>Balances</dt><dd>{a.balances.map((b) => `${b.amount} ${b.token}`).join(", ")}</dd>
          </dl>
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
