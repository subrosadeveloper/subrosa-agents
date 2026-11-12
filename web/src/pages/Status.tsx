import type { AppState } from "../types";
import { LinkTelegram } from "../components/LinkTelegram";
import { useActions } from "../wiring/actions";
import { lastAgentAddress } from "../wiring/approvals";

export function Status({ state }: { state: AppState }) {
  const act = useActions();
  return (
    <>
      <h1>Status</h1>
      <dl className="card">
        <dt>Kill switch</dt><dd>{state.killSwitch ? "On: no new orders" : "Off"}</dd>
        <dt>Relayer</dt><dd>{state.relayer === "up" ? "Running" : "Down. Exit does not depend on it."}</dd>
        <dt>Next run</dt><dd>{state.nextRun ?? "Nothing scheduled"}</dd>
      </dl>
      <h2>Mandate</h2>
      {state.mandate ? (
        <p>{state.mandate.template}: {state.mandate.summary} Limits: {state.mandate.perOrderUsd.toLocaleString("en-US")} USDG per order, {state.mandate.grossUsd.toLocaleString("en-US")} USDG gross.</p>
      ) : <p className="muted">No mandate set.</p>}
      <h2>Positions</h2>
      {state.positions.length === 0 ? <p className="muted">No open positions.</p> : (
        <ul className="list">
          {state.positions.map((p) => <li key={p.market + p.venue} className="card">{p.market}, {p.side}, {p.notional}, on {p.venue}</li>)}
        </ul>
      )}
      <LinkTelegram getCode={act ? () => act.telegramCode(0) : null} agent={lastAgentAddress()} />
    </>
  );
}
