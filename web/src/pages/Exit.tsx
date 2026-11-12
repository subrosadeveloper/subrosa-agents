import type { AppState } from "../types";

// The no-website guide is todo 18. Until it is published this points at the guide's planned path.
export const EXIT_GUIDE_URL = "/exit-without-website";

const GROUPS: [string, string][] = [["vault", "Vault withdrawals"], ["venue", "Venue withdrawals"], ["revoke", "Key revokes"]];

export function Exit({ state }: { state: AppState }) {
  return (
    <>
      <h1>Exit and revoke</h1>
      <p>This works in every region and in every state: with the relayer down, with the kill switch on, and with no mandate set.</p>
      <p><button className="btn exit-btn">Withdraw everything and revoke</button></p>
      <p className="muted">Your wallet will ask for each signature. Nothing here can delay or block it.</p>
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
