import { useState } from "react";
import { hlMainnet } from "../wiring/env";
import { PERP_VENUES, VENUE_LABEL, indexMarkets, marketLabel, refusal, stockMarkets, type Network, type PerpVenue } from "../markets";
import { RegionClosed } from "../components/Layout";
import type { AppState } from "../types";
import { brand } from "../sdk";
import { useActions, errorText } from "../wiring/actions";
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

function Pick({ id, label, value, set, options }: { id: string; label: string; value: string; set: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => set(e.target.value)}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
    </div>
  );
}
const venueOptions = PERP_VENUES.map((v) => ({ value: v, label: VENUE_LABEL[v] }));

export function Mandate({ state }: { state: AppState }) {
  const closed = state.region === "closed";
  const act = useActions();
  const [msg, setMsg] = useState<string | null>(null);
  const save = (t: "weekend-hedge" | "protect" | "quiet-dip", params: unknown) => () => { setMsg(null); act?.saveMandate(t, params).then(() => setMsg("Saved.")).catch((x) => setMsg(errorText(x))); };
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
  const network: Network = hlMainnet() ? "mainnet" : "testnet";
  const indexes = indexMarkets(), stocks = stockMarkets();
  const [hedgeIndex, setHedgeIndex] = useState(indexes[0]);
  const [hedgeVenue, setHedgeVenue] = useState<PerpVenue>("hl-tradexyz");
  const [protectStock, setProtectStock] = useState(stocks.includes("TSLA") ? "TSLA" : stocks[0]);
  const [dipStock, setDipStock] = useState(stocks.includes("TSLA") ? "TSLA" : stocks[0]);
  const [dipVenue, setDipVenue] = useState<PerpVenue>("hl-tradexyz");
  const hedgeRefusal = refusal(network, hedgeVenue, hedgeIndex);
  const dipRefusal = refusal(network, dipVenue, dipStock);
  const protectRefusal = PERP_VENUES.some((v) => refusal(network, v, protectStock) === null) ? null : `${protectStock} is not listed on any venue here.`;
  const [weekend, protect, quiet] = brand.templates;
  return (
    <>
      <h1>Templates and limits</h1>
      {closed && <RegionClosed />}
      <p>Pick a template and set its numbers. The agent can only act inside the limits below, and the limits are checked again before every order.</p>
      <section className="card" aria-labelledby="t1">
        <h2 id="t1">{weekend.title}</h2><p>{weekend.mandate}</p>
        <Field id="hedge" label="Hedge ratio" value={hedge} set={setHedge} hint={`From ${BOUNDS.hedgeRatio[0]} to ${BOUNDS.hedgeRatio[1]}`} error={e.hedge} />
        <Pick id="hedge-index" label="Index to hedge with" value={hedgeIndex} set={setHedgeIndex} options={indexes.map((m) => ({ value: m, label: marketLabel(m) }))} />
        <Pick id="hedge-venue" label="Venue" value={hedgeVenue} set={(v) => setHedgeVenue(v as PerpVenue)} options={venueOptions} />
        {hedgeRefusal && <p className="err" role="alert" id="hedge-refusal">{hedgeRefusal}</p>}
        <button className="btn" disabled={closed || !!e.hedge || !!hedgeRefusal} onClick={save("weekend-hedge", { hedgeRatio: Number(hedge), index: hedgeIndex, venue: hedgeVenue })}>Save {weekend.title}</button>
      </section>
      <section className="card" aria-labelledby="t2">
        <h2 id="t2">{protect.title}</h2><p>{protect.mandate}</p>
        <Field id="drop" label="Drop from high (percent)" value={drop} set={setDrop} hint={`From ${BOUNDS.dropPct[0]} to ${BOUNDS.dropPct[1]}`} error={e.drop} />
        <Pick id="protect-stock" label="Stock to protect" value={protectStock} set={setProtectStock} options={stocks.map((m) => ({ value: m, label: m }))} />
        {protectRefusal && <p className="err" role="alert" id="protect-refusal">{protectRefusal}</p>}
        <button className="btn" disabled={closed || !!e.drop || !!protectRefusal} onClick={save("protect", { dropPct: Number(drop), coverRatio: 0.5, stocks: [protectStock] })}>Save {protect.title}</button>
      </section>
      <section className="card" aria-labelledby="t3">
        <h2 id="t3">{quiet.title}</h2><p>{quiet.mandate}</p>
        <Field id="dip" label="Dip from 20-day high (percent)" value={dip} set={setDip} hint={`From ${BOUNDS.dipPct[0]} to ${BOUNDS.dipPct[1]}`} error={e.dip} />
        <Field id="weekly" label="Weekly limit (USDG)" value={weekly} set={setWeekly} hint={`From ${MIN_ORDER_USD} to ${MAX_GROSS_USD.toLocaleString("en-US")}`} error={e.weekly} />
        <Pick id="dip-stock" label="Stock to watch" value={dipStock} set={setDipStock} options={stocks.map((m) => ({ value: m, label: m }))} />
        <Pick id="dip-venue" label="Venue" value={dipVenue} set={(v) => setDipVenue(v as PerpVenue)} options={venueOptions} />
        {dipRefusal && <p className="err" role="alert" id="dip-refusal">{dipRefusal}</p>}
        <button className="btn" disabled={closed || !!e.dip || !!e.weekly || !!dipRefusal} onClick={save("quiet-dip", { watchlist: [dipStock], dipPct: Number(dip), weeklyLimitUsd: Number(weekly), venue: dipVenue })}>Save {quiet.title}</button>
      </section>
      {msg && <p role="status">{msg}</p>}
      <section className="card" aria-labelledby="lim">
        <h2 id="lim">Limits</h2>
        <Field id="order" label="Per order (USDG)" value={order} set={setOrder} hint={`From ${MIN_ORDER_USD} to ${MAX_ORDER_USD.toLocaleString("en-US")}`} error={e.order} />
        <Field id="gross" label="Gross exposure (USDG)" value={gross} set={setGross} hint={`From ${MIN_ORDER_USD} to ${MAX_GROSS_USD.toLocaleString("en-US")}`} error={e.gross} />
        <button className="btn" disabled={closed || Object.values(e).some(Boolean)} onClick={() => { setMsg(null); act?.saveLimits(Number(order), Number(gross)).then(() => setMsg(state.accounts.some((a) => a.opened !== false) ? "Saved. A vault that is already open keeps the limits it opened with." : "Saved. These limits go into your vault when it opens.")).catch((x) => setMsg(errorText(x))); }}>Save mandate</button>
      </section>
    </>
  );
}
