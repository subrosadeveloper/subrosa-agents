import type { AppState } from "../types";
import { countdown } from "../format";
import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { useActions, errorText } from "../wiring/actions";
import { brand } from "../sdk";
import { isoDate } from "../format";
import { WorkspaceDialog } from "../components/ui/adjustable-glass-dashboard";
import { useDerive } from "../wiring/hooks";

export function Accounts({ state }: { state: AppState }) {
  const act = useActions();
  const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState(false);
  const unlocked = useDerive().masters.length > 0; // a plan is paid for the derived accounts (subscriptionTag)
  const open = (i: number, selfSubmit: boolean) => () => {
    setMsg(null); setBusy(true);
    act?.openVault(i, selfSubmit).then(() => setMsg({ text: "The vault is open.", err: false }), (e) => setMsg({ text: errorText(e), err: true })).finally(() => setBusy(false));
  };
  return (
    <>
      <section className="gw-panel wide">
        <p>You can have one to three accounts. Each is derived in your wallet and holds its own funds.</p>
        {state.accounts.length === 0 && <p className="muted">No accounts yet. Connect a wallet to derive your account.</p>}
        {msg && (msg.err ? <p role="alert" className="err">{msg.text}</p> : <p role="status">{msg.text}</p>)}
      </section>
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
                <button className="btn" disabled={busy || a.balances.length === 0} onClick={open(a.index, false)}>Open with the relayer</button>
                <button className="btn secondary" disabled={busy} onClick={open(a.index, true)}>Open and pay the gas myself</button>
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
      {unlocked && (
        <section className="gw-panel wide" aria-labelledby="plan-h">
          <h2 id="plan-h">Your plan</h2>
          <p>A flat monthly subscription, settled in USDC on Elysium from a separate account than any strategy master.</p>
          <p className="row"><button className="btn" onClick={() => setPlan(true)}>Pay for a plan</button></p>
        </section>
      )}
      {plan && <WorkspaceDialog title="Your plan" close={() => setPlan(false)}><PlanFlow state={state} /></WorkspaceDialog>}
      <p><Link to="/exit">Withdraw everything and revoke</Link></p>
    </>
  );
}

const PLAN_INCLUDES: Record<string, string> = {
  Solo: "1 agent, 1 strategy account, all templates, daily statements",
  Plus: "Up to 3 strategy accounts, custom mandates, weekly performance attestation",
};

/** Pricing (Overview §7): a flat monthly subscription in USDC on Elysium, from a separate account (Backend §9). */
function PlanFlow({ state }: { state: AppState }) {
  const act = useActions();
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState<number | null>(null);
  useEffect(() => { act?.paidUntil().then(setUntil, () => setUntil(null)); }, [act, busy]);
  const pay = (id: number) => { if (!act) return; setErr(""); setDone(false); setBusy(true); act.payPlan(id, 1).then(() => setDone(true), (e) => setErr(errorText(e))).finally(() => setBusy(false)); };
  return (
    <>
      <p>A flat monthly subscription, settled in USDC on Elysium from a separate account than any strategy master.</p>
      <dl>
        <dt>Paying from</dt><dd className="addr">{state.wallet.address}</dd>
        {until !== null && <><dt>Paid until</dt><dd>{until > 0 ? isoDate(until * 1000) : "Not paid yet"}</dd></>}
      </dl>
      <div role="group" aria-label="Choose a plan">
        {brand.plans.map((p) => (
          <article key={p.id} className="card">
            <h3>{p.name}</h3>
            <p>{PLAN_INCLUDES[p.name]}</p>
            <p className="row"><button className="btn" disabled={busy} onClick={() => pay(p.id)}>{p.name} · {p.priceUsd6 / 1e6} / month</button></p>
          </article>
        ))}
      </div>
      <ul className="muted"><li>Never a percentage of P&amp;L.</li><li>Never a fee on each trade.</li></ul>
      {done && <p role="status">Plan paid</p>}
      {err && <p role="alert" className="err">{err}</p>}
    </>
  );
}
