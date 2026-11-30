import { useState } from "react";
import type { AppState } from "../types";
import { LinkTelegram } from "../components/LinkTelegram";
import { useActions, errorText } from "../wiring/actions";
import { SERVICE_COPY } from "../wiring/live-map";
import { AccountPick } from "./Accounts";
import { EnclaveBuild } from "../components/EnclaveBuild";

export function Status({ state }: { state: AppState }) {
  const act = useActions();
  const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null);
  const sel = state.selected ?? state.accounts[0]?.index ?? 0;
  const account = state.accounts.find((a) => a.index === sel);
  const keyActive = state.keys.some((k) => k.account === sel && k.status === "active");
  const paused = state.killSwitch;
  // the user's own reduce-only brake (the bot's /pause sends users here): closing and reducing stay open either way
  const brake = () => {
    const on = !paused;
    setMsg(null);
    act?.brake(on).then(() => setMsg({ text: on ? "Agent paused" : "Agent resumed", err: false }), (e) => setMsg({ text: errorText(e), err: true }));
  };
  const lim = state.mandate?.perOrderUsd !== undefined && state.mandate.dayUsd !== undefined ? state.mandate : null;
  return (
    <>
      <AccountPick state={state} />
      <dl className="card">
        <dt>Kill switch</dt><dd>{state.killSwitch ? "On: no new orders" : "Off"}</dd>
        <dt>Relayer</dt><dd>{state.relayerUnset ? "Not configured. Exit does not depend on it." : state.relayer === "up" ? "Running" : "Down. Exit does not depend on it."}</dd>
        {state.service && <><dt>Service</dt><dd>{SERVICE_COPY[state.service]}</dd></>}
        <dt>Next run</dt><dd>{state.nextRun ?? "Nothing scheduled"}</dd>
      </dl>
      <EnclaveBuild />
      <section className="gw-panel">
        <h2>Agent</h2>
        <p className="row"><button className="btn secondary" disabled={!act || !keyActive} onClick={brake}>{paused ? "Resume agent" : "Pause agent"}</button></p>
        {msg && (msg.err ? <p role="alert" className="err">{msg.text}</p> : <p role="status">{msg.text}</p>)}
        <p className="muted">Closing or reducing a position remains available in every session, including after a drawdown stop.</p>
      </section>
      <section className="gw-panel">
        <h2>Mandate</h2>
        {state.mandate ? (
          <p>{state.mandate.template}: {state.mandate.summary}{lim && <> Limits: {lim.perOrderUsd!.toLocaleString("en-US")} USDC per order, {lim.dayUsd!.toLocaleString("en-US")} USDC per day.</>}</p>
        ) : <p className="muted">No mandate set.</p>}
      </section>
      <section className="gw-panel">
        <h2>Positions</h2>
        {state.positions.length === 0 ? <p className="muted">No open positions.</p> : (
          <ul className="list">
            {state.positions.map((p) => <li key={p.market + p.venue} className="card">{p.market}, {p.side}, {p.notional}, on {p.venue}</li>)}
          </ul>
        )}
      </section>
      <LinkTelegram getCode={act ? () => act.telegramCode(sel) : null} master={account?.master} />
    </>
  );
}
