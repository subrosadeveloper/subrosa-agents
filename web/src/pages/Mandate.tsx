import { useState } from "react";
import { RegionClosed } from "../components/Layout";
import type { AppState } from "../types";
import { brand } from "../sdk";
import { BOUNDS, MAX_GROSS_USD, MAX_ORDER_USD, MIN_ORDER_USD, checkLimit, checkRange } from "../limits";

function Field({ id, label, value, set, hint, error }: { id: string; label: string; value: string; set: (v: string) => void; hint: string; error: string | null }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={`${id}-h`} />
      <span id={`${id}-h`} className={error ? "err" : "muted"}>{error ?? hint}</span>
    </div>
  );
}

export function Mandate({ state }: { state: AppState }) {
  const closed = state.region === "closed";
  const [order, setOrder] = useState(String(state.mandate?.perOrderUsd ?? 500));
  const [gross, setGross] = useState(String(state.mandate?.grossUsd ?? 5000));
  const [hedge, setHedge] = useState("0.5");
  const [drop, setDrop] = useState("10");
  const [dip, setDip] = useState("8");
  const [weekly, setWeekly] = useState("500");
  const e = {
    order: checkLimit("order", order), gross: checkLimit("gross", gross),
    hedge: checkRange(hedge, BOUNDS.hedgeRatio), drop: checkRange(drop, BOUNDS.dropPct), dip: checkRange(dip, BOUNDS.dipPct),
    weekly: checkLimit("gross", weekly),
  };
  const [weekend, protect, quiet] = brand.templates;
  return (
    <>
      <h1>Templates and limits</h1>
      {closed && <RegionClosed />}
      <p>Pick a template and set its numbers. The agent can only act inside the limits below, and the limits are checked again before every order.</p>
      <section className="card" aria-labelledby="t1">
        <h2 id="t1">{weekend.title}</h2><p>{weekend.mandate}</p>
        <Field id="hedge" label="Hedge ratio" value={hedge} set={setHedge} hint={`From ${BOUNDS.hedgeRatio[0]} to ${BOUNDS.hedgeRatio[1]}`} error={e.hedge} />
      </section>
      <section className="card" aria-labelledby="t2">
        <h2 id="t2">{protect.title}</h2><p>{protect.mandate}</p>
        <Field id="drop" label="Drop from high (percent)" value={drop} set={setDrop} hint={`From ${BOUNDS.dropPct[0]} to ${BOUNDS.dropPct[1]}`} error={e.drop} />
      </section>
      <section className="card" aria-labelledby="t3">
        <h2 id="t3">{quiet.title}</h2><p>{quiet.mandate}</p>
        <Field id="dip" label="Dip from 20-day high (percent)" value={dip} set={setDip} hint={`From ${BOUNDS.dipPct[0]} to ${BOUNDS.dipPct[1]}`} error={e.dip} />
        <Field id="weekly" label="Weekly limit (USDG)" value={weekly} set={setWeekly} hint={`From ${MIN_ORDER_USD} to ${MAX_GROSS_USD.toLocaleString("en-US")}`} error={e.weekly} />
      </section>
      <section className="card" aria-labelledby="lim">
        <h2 id="lim">Limits</h2>
        <Field id="order" label="Per order (USDG)" value={order} set={setOrder} hint={`From ${MIN_ORDER_USD} to ${MAX_ORDER_USD.toLocaleString("en-US")}`} error={e.order} />
        <Field id="gross" label="Gross exposure (USDG)" value={gross} set={setGross} hint={`From ${MIN_ORDER_USD} to ${MAX_GROSS_USD.toLocaleString("en-US")}`} error={e.gross} />
        <button className="btn" disabled={closed || Object.values(e).some(Boolean)}>Save mandate</button>
      </section>
    </>
  );
}
