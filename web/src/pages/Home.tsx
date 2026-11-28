import { Link } from "react-router-dom";

export const CLAIMS: { id: string; claim: string; check: string; href: string }[] = [
  { id: "exit", claim: "Your exit is always one signature away.", check: "Read the vault contract: withdraw and revoke have no pause, delay or allow-list.", href: "#check-registry" },
  { id: "keys", claim: "Agent keys can trade, and cannot withdraw or send funds.", check: "See the exact allowed and refused actions on the agent keys page.", href: "/agents" },
  { id: "receipts", claim: "Each day's statement is committed on chain before you read it.", check: "Compare your statement hash with the ReceiptBoard root.", href: "#check-receipts" },
  { id: "source", claim: "The code that holds your funds is open to read.", check: "Read the source repository and compare the deployed bytecode.", href: "#check-source" },
];

const STEPS = [
  ["Derive", "Sign one message in your wallet. Your private strategy accounts are derived from it on your device."],
  ["Approve", "Give the agent a trade-only key on each venue. It expires after 30 days."],
  ["Set a mandate", "Pick a template and set your limits."],
  ["Read statements", "A daily statement you decrypt in your browser."],
  ["Exit", "One button withdraws everything and revokes every key."],
];

export function Home() {
  return (
    <>
      <section className="hero">
        <h1>Your private agent for stock and RWA perps on Hyperliquid.</h1>
        <p className="lead">Copy-proof by design, and your exit is always one signature away.</p>
        <p className="row">
          <Link className="btn" to="/connect">Connect a wallet</Link>
          <Link className="btn secondary" to="/exit">Exit and revoke</Link>
        </p>
      </section>

      <section aria-labelledby="how">
        <h2 id="how">How it works</h2>
        <ol className="steps">
          {STEPS.map(([t, d]) => (
            <li key={t}><strong>{t}.</strong> {d}</li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="claims">
        <h2 id="claims">What we say, and how to check it</h2>
        <ul className="claims">
          {CLAIMS.map((c) => (
            <li key={c.id} data-claim={c.id}>
              <p>{c.claim}</p>
              {c.href.startsWith("#") ? <a href={c.href}>How to check</a> : <Link to={c.href}>How to check</Link>}
            </li>
          ))}
        </ul>
        <div className="checks">
          <h3 id="check-registry">Check the registry on chain</h3>
          <p>The agent registry and vault addresses are published with each release. Read the withdraw and revoke functions on the Elysium explorer.</p>
          <h3 id="check-receipts">Check the ReceiptBoard root</h3>
          <p>Each statement carries a hash. The matching root is posted on chain by the ReceiptBoard contract.</p>
          <h3 id="check-source">Check the source repository</h3>
          <p>The source is published when the code is released. Build it yourself and compare.</p>
        </div>
      </section>

      <section aria-labelledby="pricing">
        <h2 id="pricing">Pricing</h2>
        <div className="grid2">
          <div className="card"><h3>Solo</h3><p className="price">19 USDC per month</p><p>One agent, one strategy account, all templates, daily statements.</p></div>
          <div className="card"><h3>Plus</h3><p className="price">49 USDC per month</p><p>Up to three strategy accounts. Custom mandates and a weekly performance attestation as they ship.</p></div>
        </div>
        <p className="muted">Paid in USDC on Elysium. Fees are flat; there is no cut of your trades.</p>
      </section>

      <section aria-labelledby="exit-time">
        <h2 id="exit-time">How long an exit takes</h2>
        <p>Withdrawing from your vault and from Hyperliquid takes one signature. Hyperliquid pays its withdrawal out on Arbitrum, so that part does not wait for the bridge. Moving funds back from Elysium to HyperEVM over the canonical bridge takes about 24 hours. Plan for that wait.</p>
      </section>

      <section aria-labelledby="region">
        <h2 id="region">Where it is available</h2>
        <p>Not available in the United States, Canada, the United Kingdom, Switzerland, the UAE, Singapore or in sanctioned jurisdictions. If you are in a closed region, the app lets you withdraw and read your records but opens nothing new.</p>
      </section>
    </>
  );
}
