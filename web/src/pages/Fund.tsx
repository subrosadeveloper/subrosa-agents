import { useMemo, useState } from "react";
import { RegionClosed } from "../components/Layout";
import type { AppState } from "../types";
import { suggestAmounts } from "../funding";

export function Fund({ state }: { state: AppState }) {
  const closed = state.region === "closed";
  const [target, setTarget] = useState("1000");
  const [seed, setSeed] = useState(1);
  const [lessPrivate, setLessPrivate] = useState(false);
  const plan = useMemo(() => {
    const t = Number(target);
    if (!Number.isFinite(t) || t < 50 || t > 25_000) return null;
    let s = seed * 2654435761 >>> 0;
    const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    try { return suggestAmounts(t, rand); } catch { return null; }
  }, [target, seed]);
  return (
    <>
      <h1>Funding guide</h1>
      {closed && <RegionClosed />}
      <p>Moving money in is where most traces are left. This guide uses a private route and irregular amounts. This page never asks for a private key and never shows your signature.</p>

      {!lessPrivate && (
        <section aria-labelledby="route">
          <h2 id="route">The private route</h2>
          <ol className="steps">
            <li>Shield your funds into Railgun on Arbitrum from the wallet you already use.</li>
            <li>Unshield to the fresh strategy account address shown on the Accounts page, not to your main wallet.</li>
            <li>Bridge from that fresh account to Robinhood Chain (4663) with a LI.FI route.</li>
            <li>Wait between pieces. Use the suggested amounts and delays below.</li>
          </ol>
          <h3>Suggested pieces</h3>
          <label htmlFor="target">Total to move (USDG, 50 to 25,000)</label>
          <input id="target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} />
          {plan ? (
            <ul className="pieces">
              {plan.amounts.map((a, i) => (
                <li key={i}>Piece {i + 1}: {a.toFixed(2)} USDG, then wait {plan.delaysHours[i]} hours</li>
              ))}
            </ul>
          ) : <p className="err">Enter a total from 50 to 25,000.</p>}
          <button className="btn secondary" onClick={() => setSeed((s) => s + 1)}>Suggest a different split</button>
        </section>
      )}

      <section aria-labelledby="mode">
        <h2 id="mode">Direct deposit (less private)</h2>
        <p>Sending straight from your main wallet is faster and simpler, but your main wallet address and your strategy account are then linked on chain for anyone to see. Use it only if you accept that trade-off.</p>
        <label className="check"><input type="checkbox" checked={lessPrivate} onChange={(e) => setLessPrivate(e.target.checked)} /> Show me the less private direct deposit</label>
        {lessPrivate && (
          <div className="card warn-card" role="note">
            <p><strong>Less private: direct deposit.</strong> Send USDG on Robinhood Chain from your wallet to the account address on the Accounts page. This links the two addresses publicly.</p>
          </div>
        )}
      </section>

      <section aria-labelledby="slow">
        <h2 id="slow">The slow route</h2>
        <p>The canonical Robinhood Chain bridge goes through Ethereum and takes about 7 days to bring funds out. It works without any third party, so it is a good fallback for exits too.</p>
      </section>
    </>
  );
}
