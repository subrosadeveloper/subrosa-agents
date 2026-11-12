import { RegionClosed } from "../components/Layout";
import type { AppState } from "../types";
import { HL_AGENT_ACTIONS, HL_USER_ONLY_ACTIONS, brand } from "../sdk";
import { useState } from "react";
import { isoDate, timeLeft } from "../format";
import { useActions, errorText } from "../wiring/actions";

export function Agents({ state }: { state: AppState }) {
  const closed = state.region === "closed";
  const act = useActions();
  const [msg, setMsg] = useState<string | null>(null);
  const approve = (name: string) => () => { setMsg(null); act?.approve(name === "Arcus" ? "arcus" : "hl", 0).catch((e) => setMsg(errorText(e))); };
  const venues: { name: "Hyperliquid (trade.xyz)" | "Arcus"; can: string; cannot: string }[] = [
    {
      name: "Hyperliquid (trade.xyz)",
      can: `Place, change and cancel orders; set leverage and isolated margin (${HL_AGENT_ACTIONS.length} order actions).`,
      cannot: `Withdraw, send, transfer or approve anything (${HL_USER_ONLY_ACTIONS.length} actions only you can sign).`,
    },
    {
      name: "Arcus",
      can: "Trade on one sub-account only (scoped 0 to 9, never all).",
      cannot: "Move funds out of your vault or pick another sub-account. Treat withdrawals from the scoped sub-account as possible and fund only that one.",
    },
  ];
  return (
    <>
      <h1>Approve agent keys</h1>
      {closed && <RegionClosed />}
      <p>Each key lasts {brand.agentKeyDays.hyperliquid} days, then stops working. You can revoke it any time from Exit.</p>
      {msg && <p role="alert" className="err">{msg}</p>}
      {venues.map((v) => {
        const key = state.keys.find((k) => k.venue === v.name);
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
            {key?.status === "active" && key.requestKey === "not-armed" && (
              <p role="status" className="err">
                Request key: <code>not-armed</code>. Your requests still work and nothing about your exit changes, but the enclave is not using
                this account's request key yet, so a flood of other people's requests can slow your brake. It is armed when a place frees up.
              </p>
            )}
            {key?.status === "active" && key.requestKey === "armed" && <p className="muted">Request key: <code>armed</code>.</p>}
            {renew
              ? <button className="btn" disabled={closed} onClick={approve(v.name)}>Approve a new key</button>
              : approved
                ? <p className="muted">A key is active. Approve a new one after it expires.</p>
                : <button className="btn" disabled={closed} onClick={approve(v.name)}>Approve key</button>}
          </article>
        );
      })}
    </>
  );
}
