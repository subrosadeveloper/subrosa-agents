import type { AppState } from "../types";
import { HL_AGENT_ACTIONS, HL_USER_ONLY_ACTIONS, brand } from "../sdk";
import { useState } from "react";
import { isoDate, timeLeft } from "../format";
import { useActions, errorText } from "../wiring/actions";
import { SERVICE_COPY } from "../wiring/live-map";
import { AccountPick } from "./Accounts";
import { useRegion } from "../components/RegionCheck";

export function Agents({ state }: { state: AppState }) {
  const act = useActions();
  const closed = useRegion() === "closed";
  const [msg, setMsg] = useState<string | null>(null);
  const sel = state.selected ?? state.accounts[0]?.index ?? 0;
  const approve = () => () => { setMsg(null); act?.approve("hl", sel).catch((e) => setMsg(errorText(e))); };
  // W1 has one venue: Hyperliquid perps and HIP-3 markets (trade.xyz, Markets by Kinetiq), reached through the Hyperliquid
  // API (D46). The agent key signs only HL_AGENT_ACTIONS: order, cancel, cancelByCloid and updateLeverage (D51).
  const venues: { name: "Hyperliquid"; can: string; cannot: string }[] = [
    {
      name: "Hyperliquid",
      can: `Place and cancel orders on Hyperliquid perps and HIP-3 markets, and set leverage (${HL_AGENT_ACTIONS.length} order actions).`,
      cannot: `Withdraw or send funds out of your account, or approve other keys (${HL_USER_ONLY_ACTIONS.length} actions only you can sign). Our signer also refuses moving funds between your own Hyperliquid balances and staking.`,
    },
  ];
  return (
    <>
      <section className="gw-panel">
        <AccountPick state={state} />
        <p>Each key lasts {brand.agentKeyDays.hyperliquid} days, then stops working. You can revoke it any time from Exit.</p>
        {msg && <p role="alert" className="err">{msg}</p>}
        {(state.service === "full" || state.service === "busy") && <p role="status" className="err">{SERVICE_COPY[state.service]}</p>}
        {state.service === "seat" && <p className="muted">{SERVICE_COPY.seat}</p>}
      </section>
      {venues.map((v) => {
        const key = state.keys.find((k) => k.venue === v.name && k.account === sel);
        const expired = key?.status === "expired";
        const renew = expired || (key?.status === "active" && key.expiresSoon === true);
        const approved = key?.status === "active" || expired;
        return (
          <article key={v.name} className="card" aria-labelledby={`v-${v.name}`}>
            <h2 id={`v-${v.name}`}>{v.name}</h2>
            <p><strong>The key can:</strong> {v.can}</p>
            <p><strong>The key cannot:</strong> {v.cannot}</p>
            <p>
              {approved && key && key.expiresAtMs !== null
                ? <>Expiry: <time dateTime={isoDate(key.expiresAtMs)}>{isoDate(key.expiresAtMs)}</time>. ({timeLeft(key.expiresAtMs, state.nowMs)})</>
                : "No key approved yet. A new key will expire 30 days after you approve it."}
            </p>
            {renew
              ? <button className="btn" disabled={closed} onClick={approve()}>Approve a new key</button>
              : approved
                ? <p className="muted">A key is active. Approve a new one after it expires.</p>
                : <button className="btn" disabled={closed} onClick={approve()}>Approve key</button>}
          </article>
        );
      })}
    </>
  );
}
