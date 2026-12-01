import { useEffect, useState } from "react";
import { hlMainnet } from "../wiring/env";
import { PERP_VENUES, VENUE_LABEL, indexMarkets, marketLabel, refusal, stockMarkets, type Network, type PerpVenue } from "../markets";
import type { AppState } from "../types";
import { brand } from "../sdk";
import { useActions, errorText } from "../wiring/actions";
import { BOUNDS, MAX_DAY_USD, MAX_GROSS_USD, MAX_ORDER_USD, MIN_ORDER_USD, checkDay, checkLimit, checkRange } from "../limits";
import { AccountPick } from "./Accounts";
import type { MandatePreview } from "../wiring/approvals";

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
// W1 has one venue (D46): it is shown, not picked; the saved params still name it.
function Venue({ id, venue }: { id: string; venue: PerpVenue }) {
  return <p className="muted" id={id}>Venue: {VENUE_LABEL[venue]}</p>;
}

export function Mandate({ state }: { state: AppState }) {
  const act = useActions();
  const [msg, setMsg] = useState<string | null>(null);
  const save = (t: "weekend-hedge" | "protect" | "quiet-dip" | "custom", params: unknown) => () => { setMsg(null); act?.saveMandate(t, params).then(() => setMsg("Saved.")).catch((x) => setMsg(errorText(x))); };
  const [order, setOrder] = useState(String(state.limits?.perOrderUsd ?? state.mandate?.perOrderUsd ?? 500));
  const [day, setDay] = useState(String(state.limits?.dayUsd ?? state.mandate?.dayUsd ?? 5000));
  // the limits shown follow the selected account: what this browser saved for it
  const savedOrder = state.limits?.perOrderUsd, savedDay = state.limits?.dayUsd;
  useEffect(() => { if (savedOrder !== undefined && savedDay !== undefined) { setOrder(String(savedOrder)); setDay(String(savedDay)); } }, [state.selected, savedOrder, savedDay]);
  const [hedge, setHedge] = useState("0.5");
  const [drop, setDrop] = useState("10");
  const [dip, setDip] = useState("8");
  const [weekly, setWeekly] = useState("500");
  const e = {
    order: checkLimit("order", order), day: checkDay(day, order),
    hedge: checkRange(hedge, BOUNDS.hedgeRatio), drop: checkRange(drop, BOUNDS.dropPct), dip: checkRange(dip, BOUNDS.dipPct),
    weekly: checkLimit("gross", weekly),
  };
  const network: Network = hlMainnet() ? "mainnet" : "testnet";
  const indexes = indexMarkets(), stocks = stockMarkets();
  const [hedgeIndex, setHedgeIndex] = useState(indexes[0]);
  const hedgeVenue: PerpVenue = PERP_VENUES[0];
  const [protectStock, setProtectStock] = useState(stocks.includes("TSLA") ? "TSLA" : stocks[0]);
  const [dipStock, setDipStock] = useState(stocks.includes("TSLA") ? "TSLA" : stocks[0]);
  const dipVenue: PerpVenue = PERP_VENUES[0];
  const hedgeRefusal = refusal(network, hedgeVenue, hedgeIndex);
  const dipRefusal = refusal(network, dipVenue, dipStock);
  const protectRefusal = PERP_VENUES.some((v) => refusal(network, v, protectStock) === null) ? null : `${protectStock} is not listed on any venue here.`;
  const [weekend, protect, quiet] = brand.templates;
  // the plain-language mandate: the enclave reads the sentence, the user reads the rules, then confirms
  const [sentence, setSentence] = useState("");
  const [preview, setPreview] = useState<MandatePreview | null>(null);
  const read = () => { setMsg(null); setPreview(null); act?.previewMandate(sentence).then(setPreview).catch((x) => setMsg(errorText(x))); };
  // a custom mandate (Plus): the user's own set of the rules above, each with the values entered in its card
  const [pickRules, setPickRules] = useState<Record<string, boolean>>({});
  const p = brand.policy;
  return (
    <>
      <AccountPick state={state} />
      <p className="gw-intro">Pick a template and set its numbers. The agent can only act inside the limits below, and the limits are checked again before every order.</p>
      <section className="card" aria-labelledby="t0">
        <h2 id="t0">In your own words</h2>
        <p>Tell the agent what you want in a sentence. You see the rules it reads before anything is saved, and the same limits apply.</p>
        <div className="field">
          <label htmlFor="sentence">Your mandate</label>
          <textarea id="sentence" maxLength={500} value={sentence} onChange={(x) => { setSentence(x.target.value); setPreview(null); }} />
        </div>
        <button className="btn" disabled={!sentence.trim()} onClick={read}>Read my sentence</button>
        {preview && (
          <div id="sentence-preview">
            <ul>{preview.rules.map((r) => <li key={r}>{r}</li>)}</ul>
            {preview.clamped.length > 0 && <p className="muted">Moved to the nearest allowed value: {preview.clamped.join(", ")}.</p>}
            <button className="btn" onClick={save(preview.template as "custom", preview.params)}>Confirm these rules</button>
          </div>
        )}
      </section>
      <section className="card" aria-labelledby="t1">
        <h2 id="t1">{weekend.title}</h2><p>{weekend.mandate}</p>
        <Field id="hedge" label="Hedge ratio" value={hedge} set={setHedge} hint={`From ${BOUNDS.hedgeRatio[0]} to ${BOUNDS.hedgeRatio[1]}`} error={e.hedge} />
        <Pick id="hedge-index" label="Index to hedge with" value={hedgeIndex} set={setHedgeIndex} options={indexes.map((m) => ({ value: m, label: marketLabel(m) }))} />
        <Venue id="hedge-venue" venue={hedgeVenue} />
        {hedgeRefusal && <p className="err" role="alert" id="hedge-refusal">{hedgeRefusal}</p>}
        <button className="btn" disabled={!!e.hedge || !!hedgeRefusal} onClick={save("weekend-hedge", { hedgeRatio: Number(hedge), index: hedgeIndex, venue: hedgeVenue })}>Save {weekend.title}</button>
      </section>
      <section className="card" aria-labelledby="t2">
        <h2 id="t2">{protect.title}</h2><p>{protect.mandate}</p>
        <Field id="drop" label="Drop from high (percent)" value={drop} set={setDrop} hint={`From ${BOUNDS.dropPct[0]} to ${BOUNDS.dropPct[1]}`} error={e.drop} />
        <Pick id="protect-stock" label="Stock to protect" value={protectStock} set={setProtectStock} options={stocks.map((m) => ({ value: m, label: m }))} />
        {protectRefusal && <p className="err" role="alert" id="protect-refusal">{protectRefusal}</p>}
        <button className="btn" disabled={!!e.drop || !!protectRefusal} onClick={save("protect", { dropPct: Number(drop), coverRatio: 0.5, stocks: [protectStock] })}>Save {protect.title}</button>
      </section>
      <section className="card" aria-labelledby="t3">
        <h2 id="t3">{quiet.title}</h2><p>{quiet.mandate}</p>
        <Field id="dip" label="Dip from 20-day high (percent)" value={dip} set={setDip} hint={`From ${BOUNDS.dipPct[0]} to ${BOUNDS.dipPct[1]}`} error={e.dip} />
        <Field id="weekly" label="Weekly limit (USDC)" value={weekly} set={setWeekly} hint={`From ${MIN_ORDER_USD} to ${MAX_GROSS_USD.toLocaleString("en-US")}`} error={e.weekly} />
        <Pick id="dip-stock" label="Stock to watch" value={dipStock} set={setDipStock} options={stocks.map((m) => ({ value: m, label: m }))} />
        <Venue id="dip-venue" venue={dipVenue} />
        {dipRefusal && <p className="err" role="alert" id="dip-refusal">{dipRefusal}</p>}
        <button className="btn" disabled={!!e.dip || !!e.weekly || !!dipRefusal} onClick={save("quiet-dip", { watchlist: [dipStock], dipPct: Number(dip), weeklyLimitUsd: Number(weekly), venue: dipVenue })}>Save {quiet.title}</button>
      </section>
      <section className="card" aria-labelledby="t4">
        <h2 id="t4">Custom mandate</h2>
        <p>Plus plan: combine the rules above, each with the numbers you set in its card.</p>
        {[["weekend-hedge", weekend.title], ["protect", protect.title], ["quiet-dip", quiet.title]].map(([id, title]) => (
          <label key={id} className="check"><input type="checkbox" checked={!!pickRules[id]} onChange={(x) => setPickRules({ ...pickRules, [id]: x.target.checked })} /> {title}</label>
        ))}
        <button className="btn" disabled={!Object.values(pickRules).some(Boolean) || (pickRules["weekend-hedge"] && (!!e.hedge || !!hedgeRefusal)) || (pickRules.protect && (!!e.drop || !!protectRefusal)) || (pickRules["quiet-dip"] && (!!e.dip || !!e.weekly || !!dipRefusal))}
          onClick={save("custom", { rules: [
            ...(pickRules["weekend-hedge"] ? [{ template: "weekend-hedge", params: { hedgeRatio: Number(hedge), index: hedgeIndex, venue: hedgeVenue } }] : []),
            ...(pickRules.protect ? [{ template: "protect", params: { dropPct: Number(drop), coverRatio: 0.5, stocks: [protectStock] } }] : []),
            ...(pickRules["quiet-dip"] ? [{ template: "quiet-dip", params: { watchlist: [dipStock], dipPct: Number(dip), weeklyLimitUsd: Number(weekly), venue: dipVenue } }] : []),
          ] })}>Save custom mandate</button>
      </section>
      {msg && <p role="status">{msg}</p>}
      <section className="card" aria-labelledby="lim">
        <h2 id="lim">Limits</h2>
        <Field id="order" label="Per order (USDC)" value={order} set={setOrder} hint={`From ${MIN_ORDER_USD} to ${MAX_ORDER_USD.toLocaleString("en-US")}`} error={e.order} />
        <Field id="day" label="Daily limit (USDC)" value={day} set={setDay} hint={`From ${MIN_ORDER_USD} to ${MAX_DAY_USD.toLocaleString("en-US")}`} error={e.day} />
        <dl>
          <dt>Maximum leverage</dt><dd>{p.regimes.rth.maxLeverage}×</dd>
          <dt>Liquidation buffer</dt><dd>{p.minLiqBufferPct * 100}%</dd>
          <dt>Drawdown stop</dt><dd>{p.drawdownKillPct * 100}%</dd>
        </dl>
        <p className="muted">Maximum leverage {p.regimes.rth.maxLeverage}×, liquidation buffer {p.minLiqBufferPct * 100}%, drawdown stop {p.drawdownKillPct * 100}% and gross exposure {MAX_GROSS_USD.toLocaleString("en-US")} USDC are enforced by the policy gate for every account.</p>
        <button className="btn" disabled={Object.values(e).some(Boolean)} onClick={() => { setMsg(null); act?.saveLimits(Number(order), Number(day)).then(() => setMsg(state.accounts.some((a) => a.opened !== false) ? "Saved. A vault that is already open keeps the limits it opened with." : "Saved. These limits go into your vault when it opens.")).catch((x) => setMsg(errorText(x))); }}>Save mandate</button>
      </section>
    </>
  );
}
