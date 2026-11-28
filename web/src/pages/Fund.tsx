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
      <p>Moving money in is where most traces are left. Each strategy account is a fresh address derived from your signature, so fund that fresh address, never your main wallet. This page never asks for a private key and never shows your signature.</p>

      <section aria-labelledby="path">
        <h2 id="path">Where the money goes</h2>
        <ol className="steps">
          <li><strong>Vault on Elysium.</strong> Your vault holds USDC on Elysium. Bring USDC from HyperEVM to Elysium over the canonical bridge, sending it to the fresh strategy account address shown on the Accounts page, then deposit it into the vault.</li>
          <li><strong>Trading margin on Hyperliquid.</strong> The agent trades Hyperliquid perps and HIP-3 markets from the same fresh account. Fund that account's Hyperliquid balance yourself with the standard HyperEVM to Hyperliquid deposit. The vault does not move margin for you.</li>
          <li><strong>Gas.</strong> Gas on Elysium is paid in HYPE. Our relayer pays it for the actions the app sends, so the fresh account does not need HYPE to open a vault or to exit.</li>
        </ol>
      </section>

      {!lessPrivate && (
        <section aria-labelledby="route">
          <h2 id="route">An optional private route</h2>
          <p>This is a guide only. You do these steps in your own wallet; this app never connects to Railgun and never sees those steps.</p>
          <ol className="steps">
            <li>Shield USDC into Railgun on Arbitrum from the wallet you already use.</li>
            <li>Unshield to the fresh strategy account address shown on the Accounts page, not to your main wallet.</li>
            <li>From that fresh account, move the USDC to HyperEVM, then over the canonical bridge to Elysium, or deposit it to Hyperliquid for margin.</li>
            <li>Wait between pieces. Use the suggested amounts and delays below.</li>
          </ol>
          <h3>Suggested pieces</h3>
          <label htmlFor="target">Total to move (USDC, 50 to 25,000)</label>
          <input id="target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} />
          {plan ? (
            <ul className="pieces">
              {plan.amounts.map((a, i) => (
                <li key={i}>Piece {i + 1}: {a.toFixed(2)} USDC, then wait {plan.delaysHours[i]} hours</li>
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
            <p><strong>Less private: direct deposit.</strong> Send USDC on Elysium from your wallet to the account address on the Accounts page. This links the two addresses publicly.</p>
          </div>
        )}
      </section>

      <section aria-labelledby="slow">
        <h2 id="slow">Getting funds back out</h2>
        <p>Withdrawing from the vault and from Hyperliquid takes one signature. Hyperliquid pays its withdrawal out on Arbitrum, so that part does not wait for the bridge. Moving funds back from Elysium to HyperEVM over the canonical bridge takes about 24 hours. It needs no third party. Plan for that wait before you fund.</p>
      </section>
    </>
  );
}
