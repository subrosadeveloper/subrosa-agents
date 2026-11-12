import { NavLink, Link } from "react-router-dom";
import type { ReactNode } from "react";
import type { AppState } from "../types";

const NAV: [string, string][] = [
  ["/", "Home"], ["/connect", "Connect"], ["/accounts", "Accounts"], ["/agents", "Agent keys"],
  ["/mandate", "Mandate"], ["/fund", "Funding"], ["/statements", "Statements"], ["/status", "Status"],
];

export function Notice({ kind, children }: { kind: "closed" | "warn"; children: ReactNode }) {
  return <div className={`notice ${kind}`} role="status">{children}</div>;
}

export function RegionClosed() {
  return (
    <Notice kind="closed">
      <strong>Not available in your region.</strong> New accounts, agent keys, mandates and funding are closed here.
      Exit, statements and status stay open, so you can always withdraw and read your records.{" "}
      <Link to="/exit">Go to Exit</Link>
    </Notice>
  );
}

export function Layout({ state, children }: { state: AppState; children: ReactNode }) {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="bar">
          <Link to="/" className="brand">Subrosa Agents</Link>
          <Link to="/exit" className="exit-link">Exit and revoke</Link>
        </div>
        <nav aria-label="Main">
          {NAV.map(([to, label]) => (
            <NavLink key={to} to={to} end={to === "/"}>{label}</NavLink>
          ))}
        </nav>
      </header>
      <div className="banners">
        {state.region === "closed" && <Notice kind="closed">This service is closed in your region. Exit, statements and status still work.</Notice>}
        {state.relayer === "down" && <Notice kind="warn">The relayer is down. Your exit does not depend on it: you can withdraw and revoke directly from your wallet.</Notice>}
        {state.killSwitch && <Notice kind="warn">The kill switch is on. The agent is not placing new orders. Exit is unaffected.</Notice>}
        {!state.wallet.connected && <Notice kind="warn">No wallet connected. You can still open Exit to withdraw with your wallet.</Notice>}
      </div>
      <main id="main">{children}</main>
      <footer>
        <p>Subrosa Agents. Trading carries risk of loss. Nothing here is investment advice.</p>
      </footer>
    </>
  );
}
