'use client';
// The spec flows the zip's dashboard has no screen for (connect, fund, statements, revoke and withdraw, agent keys,
// and the connected versions of mandate, limits and account). Each is a modal body made only from the zip's own
// classes (db-modal, modal-kicker, mandates, form-grid, modal-stat, primary-agent, outline-agent, policy-note).
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AppState } from '@/types';
import { DERIVE_MESSAGE, brand } from '@/sdk';
import { useActions, errorText } from '@/wiring/actions';
import { WC_UNAVAILABLE, wcProjectId } from '@/wiring/env';
import { discoverWallets, type InstalledWallet, type WalletDiscovery } from '@/wiring/eip6963';
import { LINKAGE_WARNING, type ExitStep } from '@/wiring/exit';
import { SERVICE_COPY } from '@/wiring/live-map';
import { suggestAmounts } from '@/funding';
import { checkLimit, MAX_GROSS_USD, MAX_ORDER_USD, MIN_ORDER_USD } from '@/limits';
import { isoDate, timeLeft } from '@/format';
import { hasSavedPasskey, passkeySupported } from '@/wiring/passkey';

export type Note = (message: string) => void;
const NONE: InstalledWallet[] = [];

function useInstalledWallets(): InstalledWallet[] {
  const [d, setD] = useState<WalletDiscovery | null>(null);
  useEffect(() => { const x = discoverWallets(window); setD(x); return () => x.stop(); }, []);
  return useSyncExternalStore((f) => (d ? d.subscribe(f) : () => {}), () => (d ? d.list() : NONE), () => NONE);
}

/** Connect a wallet (EIP-6963 or WalletConnect), then the one derive signature. */
export function ConnectFlow({ live, note }: { live: AppState; note: Note }) {
  const act = useActions();
  const installed = useInstalledWallets();
  const [err, setErr] = useState('');
  const run = (f: () => Promise<void>, done: string) => () => { setErr(''); f().then(() => note(done), (e) => setErr(errorText(e))); };
  return <>
    <p className="modal-kicker">YOUR WALLET</p>
    <h2>{live.wallet.connected ? 'Sign once' : 'Connect a wallet'}</h2>
    <p>Your wallet signs one message. Your fresh strategy accounts are derived from that signature on this device; it never leaves your browser, nothing is sent and nothing costs gas.</p>
    {!live.wallet.connected && <div className="mandates" role="group" aria-label="Choose a wallet">
      {installed.length === 0 && <p className="empty">No browser wallet found on this device.</p>}
      {installed.map((w) => <button key={w.id} onClick={act ? run(() => act.connect(w.provider), 'Wallet connected') : undefined}>{w.name}<span>Installed</span></button>)}
      <button onClick={wcProjectId() ? (act ? run(() => act.connectWalletConnect(), 'Wallet connected') : undefined) : () => setErr(WC_UNAVAILABLE)}>WalletConnect<span>QR code or phone</span></button>
    </div>}
    {live.wallet.connected && <>
      <div className="modal-stat"><span>Message to sign</span></div>
      <p aria-label="Message to sign">{DERIVE_MESSAGE(brand.name)}</p>
      <p>If the text in your wallet differs from the text above, do not sign.</p>
      <button className="primary-agent" onClick={act ? run(() => act.derive(), 'Accounts derived') : undefined}>Sign the message</button>
      {hasSavedPasskey() && <button className="outline-agent" onClick={act ? run(async () => { const r = await act.unlockPasskey(); if (r !== 'unlocked') throw new Error(NO_PRF); }, 'Accounts derived') : undefined}>Unlock with your passkey</button>}
    </>}
    {err && <p className="form-error" role="alert">{err}</p>}
  </>;
}

/** The connected account menu: wallet, derived accounts, lock. */
export function ProfileFlow({ live, masters, open }: { live: AppState; masters: number; open: (m: 'connect' | 'keys' | 'exit' | 'plan') => void }) {
  const act = useActions();
  return <>
    <p className="modal-kicker">YOUR ACCOUNT</p>
    <h2>Subrosa account</h2>
    <div className="modal-stat"><span>Wallet</span><b>{short(live.wallet.address)}</b></div>
    {live.accounts.map((a) => <div className="modal-stat" key={a.index}><span>{a.label}{a.opened === false ? ' (vault not open yet)' : ''}</span><b>{short(a.master)}</b></div>)}
    {masters === 0 && <p>Sign the message once to derive your fresh strategy accounts.</p>}
    {masters > 0 && <PasskeySave/>}
    <div className="secondary-actions">
      {masters === 0 ? <button className="primary-agent" onClick={() => open('connect')}>Sign the message</button> : <button className="outline-agent" onClick={() => act?.lock()}>Lock</button>}
      <button className="outline-agent" onClick={() => open('keys')}>Agent keys</button>
      <button className="outline-agent" onClick={() => open(masters ? 'plan' : 'connect')}>Plan</button>
      <button className="outline-agent" onClick={() => open('exit')}>Revoke and withdraw</button>
    </div>
  </>;
}

const NO_PRF = 'This browser cannot keep your key with a passkey. Sign the message with your wallet: the same wallet re-derives everything on any device; nothing is stored server-side.';

/** Web app with passkeys (Overview W1): the derived root stays on this device, sealed under the passkey. */
function PasskeySave() {
  const act = useActions();
  const [msg, setMsg] = useState('');
  const [saved, setSaved] = useState(() => hasSavedPasskey());
  if (!passkeySupported()) return null;
  if (saved) return <p className="policy-note">A passkey on this device unlocks your accounts. Nothing is stored server-side.</p>;
  return <>
    <button className="outline-agent" onClick={() => { setMsg(''); act?.savePasskey().then((r) => { if (r === 'saved') setSaved(true); else setMsg(NO_PRF); }, (e) => setMsg(errorText(e))); }}>Save with a passkey</button>
    {msg && <p className="form-error" role="alert">{msg}</p>}
  </>;
}

/** Pricing (Overview §7): a flat monthly subscription in USDC on Elysium, from a separate account (Backend §9). */
export function PlanFlow({ live, note }: { live: AppState; note: Note }) {
  const act = useActions();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState<number | null>(null);
  useEffect(() => { act?.paidUntil().then(setUntil, () => setUntil(null)); }, [act, busy]);
  const pay = (id: number) => { if (!act) return; setErr(''); setBusy(true); act.payPlan(id, 1).then(() => note('Plan paid'), (e) => setErr(errorText(e))).finally(() => setBusy(false)); };
  return <>
    <p className="modal-kicker">PRICING</p><h2>Your plan</h2>
    <p>A flat monthly subscription, settled in USDC on Elysium from a separate account than any strategy master.</p>
    <div className="modal-stat"><span>Paying from</span><b>{short(live.wallet.address)}</b></div>
    {until !== null && <div className="modal-stat"><span>Paid until</span><b>{until > 0 ? isoDate(until * 1000) : 'Not paid yet'}</b></div>}
    <div className="mandates" role="group" aria-label="Choose a plan">
      {brand.plans.map((p) => <button key={p.id} disabled={busy} onClick={() => pay(p.id)}>{p.name} · {p.priceUsd6 / 1e6} / month<span>{PLAN_INCLUDES[p.name]}</span></button>)}
    </div>
    <ul className="policy-note"><li>Never a percentage of P&amp;L.</li><li>Never a fee on each trade.</li></ul>
    {err && <p className="form-error" role="alert">{err}</p>}
  </>;
}
const PLAN_INCLUDES: Record<string, string> = {
  Solo: '1 agent, 1 strategy account, all templates, daily statements',
  Plus: 'Up to 3 strategy accounts, custom mandates, weekly performance attestation',
};

/** Trade-only HyperCore agent keys: 30 days, a fresh address every time (approvals.ts refuses a reused one). */
export function KeysFlow({ live, note }: { live: AppState; note: Note }) {
  const act = useActions();
  const [err, setErr] = useState('');
  const key = live.keys.find((k) => k.venue === 'Hyperliquid');
  const renew = key?.status === 'expired' || (key?.status === 'active' && key.expiresSoon === true);
  const active = key?.status === 'active';
  const approve = () => { setErr(''); act?.approve('hl', 0).then(() => note('Agent key approved'), (e) => setErr(errorText(e))); };
  return <>
    <p className="modal-kicker">AGENT KEY</p>
    <h2>Trade-only agent</h2>
    <p>The key can: Place and cancel orders on Hyperliquid perps and HIP-3 markets, and set leverage. The key cannot: Withdraw or send funds out of your account, or approve other keys; HyperCore enforces that. Each key lasts {brand.agentKeyDays.hyperliquid} days and has a fresh address every time.</p>
    {(live.service === 'full' || live.service === 'busy') && <p className="form-error" role="status">{SERVICE_COPY[live.service]}</p>}
    <div className="modal-stat"><span>Hyperliquid</span><b>{key && key.expiresAtMs !== null && key.status !== 'pending' ? `${isoDate(key.expiresAtMs)} · ${timeLeft(key.expiresAtMs, live.nowMs)}` : 'No key approved yet'}</b></div>
    {renew || !active ? <button className="primary-agent" onClick={approve}>{renew ? 'Approve a new key' : 'Approve key'}</button> : <p>A key is active. Approve a new one after it expires.</p>}
    {err && <p className="form-error" role="alert">{err}</p>}
  </>;
}

export interface RealLimits { dayLimit: number; tradeLimit: number }

/** Day and per-trade limits go into the vault policy (dayCap, maxTrade) when the vault opens. */
export function LimitsFlow({ live, limits, onSaved }: { live: AppState; limits: RealLimits | null; onSaved: (l: RealLimits) => void }) {
  const act = useActions();
  const [day, setDay] = useState(String(limits?.dayLimit ?? ''));
  const [trade, setTrade] = useState(String(limits?.tradeLimit ?? ''));
  const [err, setErr] = useState('');
  const p = brand.policy;
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = checkLimit('order', trade) ?? (Number(day) > p.dayCapUsd ? `The daily limit cannot exceed ${p.dayCapUsd.toLocaleString('en-US')} USDC.` : checkLimit('gross', day)) ?? (Number(trade) > Number(day) ? 'The per-trade limit cannot exceed the daily limit.' : null);
    if (bad) { setErr(bad); return; }
    act?.saveLimits(Number(trade), Number(day)).then(() => onSaved({ dayLimit: Number(day), tradeLimit: Number(trade) }), (x) => setErr(errorText(x)));
  }
  return <form onSubmit={submit} className="settings-form">
    <p className="modal-kicker">YOUR POLICY</p><h2>Agent limits</h2>
    <p>{live.accounts.some((a) => a.opened !== false) ? 'A vault that is already open keeps the limits it opened with.' : 'These limits go into your vault when it opens.'} From {MIN_ORDER_USD} USDC; at most {MAX_ORDER_USD.toLocaleString('en-US')} per trade and {p.dayCapUsd.toLocaleString('en-US')} per day.</p>
    <div className="form-grid">
      <label>Daily limit <span>USDC</span><input type="number" min="1" required value={day} onChange={(e) => setDay(e.target.value)}/></label>
      <label>Per-trade limit <span>USDC</span><input type="number" min="1" required value={trade} onChange={(e) => setTrade(e.target.value)}/></label>
    </div>
    <p className="policy-note">Maximum leverage {p.regimes.rth.maxLeverage}×, liquidation buffer {p.minLiqBufferPct * 100}%, drawdown stop {p.drawdownKillPct * 100}% and gross exposure {MAX_GROSS_USD.toLocaleString('en-US')} USDC are enforced by the policy gate for every account.</p>
    {err && <p className="form-error" role="alert">{err}</p>}
    <button type="submit" className="primary-agent">Save limits</button>
  </form>;
}

type TemplateId = 'weekend-hedge' | 'protect' | 'quiet-dip';
/** One of the three W1 templates, with its parameters (the enclave parser checks every field and bound). */
export function MandateFlow({ note, chosen }: { note: Note; chosen: string | null }) {
  const act = useActions();
  const [pick, setPick] = useState<TemplateId | null>(null);
  const [a, setA] = useState(''); const [b, setB] = useState('');
  const [err, setErr] = useState('');
  const t = brand.templates.find((x) => x.id === pick);
  const fields: Record<TemplateId, [string, string, string, string]> = {
    'weekend-hedge': ['Hedge ratio', '0.25 to 1', '', ''],
    protect: ['Drop from high', '%', '', ''],
    'quiet-dip': ['Dip from 20-day high', '%', 'Weekly limit', 'USDC'],
  };
  const params = (): unknown => pick === 'weekend-hedge' ? { hedgeRatio: Number(a), index: 'SPX', venue: 'hl-tradexyz' }
    : pick === 'protect' ? { dropPct: Number(a), coverRatio: 0.5, stocks: ['TSLA'] }
    : { watchlist: ['TSLA'], dipPct: Number(a), weeklyLimitUsd: Number(b), venue: 'hl-tradexyz' };
  const save = (e: React.FormEvent) => { e.preventDefault(); if (!pick) return; setErr(''); act?.saveMandate(pick, params()).then(() => note('Mandate updated'), (x) => setErr(errorText(x))); };
  return <>
    <p className="modal-kicker">YOUR AGENT</p><h2>Choose a mandate</h2><p>Select the strategy your agent follows.</p>
    <div className="mandates">{brand.templates.map((m) => <button key={m.id} type="button" onClick={() => { setPick(m.id as TemplateId); setA(''); setB(''); }} className={pick === m.id || (!pick && chosen === m.title) ? 'chosen' : ''}>{m.title}<span>{pick === m.id ? 'Selected' : '→'}</span></button>)}</div>
    {pick && t && <form onSubmit={save} className="settings-form">
      <p>{t.mandate}</p>
      <div className="form-grid">
        <label>{fields[pick][0]} <span>{fields[pick][1]}</span><input type="number" step="any" required value={a} onChange={(e) => setA(e.target.value)}/></label>
        {fields[pick][2] && <label>{fields[pick][2]} <span>{fields[pick][3]}</span><input type="number" step="any" required value={b} onChange={(e) => setB(e.target.value)}/></label>}
      </div>
      {err && <p className="form-error" role="alert">{err}</p>}
      <button type="submit" className="primary-agent">Save mandate</button>
    </form>}
  </>;
}

/** Funding: the private route first (Overview 5, Backend 8), direct deposit second and labelled less private. */
export function FundFlow({ live, note }: { live: AppState; note: Note }) {
  const act = useActions();
  const [target, setTarget] = useState('');
  const [seed, setSeed] = useState(1);
  const [err, setErr] = useState('');
  const acct = live.accounts[0];
  const plan = useMemo(() => {
    const t = Number(target);
    if (!target || !Number.isFinite(t) || t < 50 || t > 25_000) return null;
    let s = (seed * 2654435761) >>> 0;
    const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    try { return suggestAmounts(t, rand); } catch { return null; }
  }, [target, seed]);
  return <>
    <p className="modal-kicker">FUND YOUR AGENT</p><h2>The private route</h2>
    <p>Fund the fresh account your wallet derived, never your main wallet. You do these steps in your own wallet; this app never connects to Railgun.</p>
    <div className="modal-stat"><span>Fresh account</span><b>{acct ? short(acct.master) : 'Sign the message first'}</b></div>
    <ol className="policy-note">
      <li>Shield USDC on Arbitrum through Railgun (Proofs of Innocence screening, no identity).</li>
      <li>Unshield to the fresh account above.</li>
      <li>Bridge to HyperEVM, then over the canonical bridge to Elysium (lock on HyperEVM, mint 1:1 on Elysium).</li>
      <li>For HyperCore margin, deposit USDC to the fresh account&apos;s HyperCore spot wallet with the standard deposit.</li>
    </ol>
    <div className="form-grid"><label>Total to move <span>USDC</span><input type="number" min="50" max="25000" value={target} onChange={(e) => setTarget(e.target.value)}/></label></div>
    {plan ? <ol className="policy-note">{plan.amounts.map((x, i) => <li key={i}>{x.toFixed(2)} USDC, then wait {plan.delaysHours[i]} hours</li>)}</ol> : <p className="policy-note">Enter a total from 50 to 25,000 for irregular pieces and delays.</p>}
    {plan && <button className="outline-agent" onClick={() => setSeed((x) => x + 1)}>Suggest a different split</button>}
    <h2>Direct deposit (less private)</h2>
    <p>Sending USDC on Elysium straight from your main wallet to the fresh account is simpler, but it links the two addresses publicly.</p>
    {acct && acct.opened === false && <>
      <p>Your vault opens once it holds funds. Gas comes from our relayer; or send it yourself from your wallet.</p>
      <div className="secondary-actions">
        <button className="primary-agent" onClick={() => { setErr(''); act?.openVault(0, false).then(() => note('Vault opened'), (e) => setErr(errorText(e))); }}>Open my vault</button>
        <button className="outline-agent" onClick={() => { setErr(''); act?.openVault(0, true).then(() => note('Vault opened'), (e) => setErr(errorText(e))); }}>Open it from my wallet</button>
      </div>
    </>}
    {err && <p className="form-error" role="alert">{err}</p>}
  </>;
}

/** Daily sealed statements: decrypted in this browser and checked against the ReceiptBoard root. */
export function StatementsFlow({ live }: { live: AppState }) {
  const act = useActions();
  const [out, setOut] = useState<Record<number, string>>({});
  const open = (epoch: number) => { setOut((o) => ({ ...o, [epoch]: 'Decrypting in this browser.' })); act?.decrypt(epoch).then((r) => setOut((o) => ({ ...o, [epoch]: (r.proofOk ? 'Proof checked against the root on chain.\n' : 'Proof failed: do not rely on this one.\n') + JSON.stringify(r.statement, null, 2) })), (e) => setOut((o) => ({ ...o, [epoch]: errorText(e) }))); };
  return <>
    <p className="modal-kicker">STATEMENTS</p><h2>Sealed daily statements</h2>
    <p>One statement per day, encrypted to you and decrypted in this browser. One public fingerprint per day on Elysium proves it was not edited.</p>
    {live.statements.length === 0 ? <p className="empty">No statements yet.</p> : <div className="mandates">{live.statements.map((s) => <div key={s.epoch}>
      <button onClick={() => open(s.epoch)}>Epoch {s.epoch} · {s.period}<span>{s.proof === 'verified' ? 'Verified' : s.proof === 'failed' ? 'Proof failed' : 'Decrypt'}</span></button>
      {out[s.epoch] && <pre className="policy-note">{out[s.epoch]}</pre>}
    </div>)}</div>}
  </>;
}

/** Revoke and withdraw: one run, never gated on the relayer, the kill switch or a mandate. */
export function ExitFlow({ live }: { live: AppState }) {
  const act = useActions();
  const [dest, setDest] = useState('');
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<ExitStep[]>([]);
  const [err, setErr] = useState('');
  const valid = /^0x[0-9a-fA-F]{40}$/.test(dest.trim());
  const run = useRef<AbortController | null>(null);
  const go = (selfSubmit: boolean) => {
    if (!act) return;
    run.current?.abort();
    const ac = new AbortController(); run.current = ac;
    setBusy(true); setErr(''); setSteps([]);
    act.runExit({ destination: dest.trim(), confirmed: ok ? dest.trim() : '', selfSubmit, signal: ac.signal }, (s) => { if (!ac.signal.aborted) setSteps((all) => [...all.filter((x) => x.id !== s.id), s]); })
      .catch((e) => { if (!ac.signal.aborted) setErr(errorText(e)); }).finally(() => { if (run.current === ac) setBusy(false); });
  };
  return <>
    <p className="modal-kicker">REVOKE AND WITHDRAW</p><h2>Your exit</h2>
    <p>This works in every state: with the relayer down, with the kill switch on, and with no mandate set. Your vault on Elysium pays out to the address you type; moving funds from Elysium back to HyperEVM over the canonical bridge takes about 24 hours. The exit also withdraws your Hyperliquid balance with your own signature, which follows Hyperliquid&apos;s own withdrawal timing.</p>
    <div className="form-grid"><label>Send everything to <input value={dest} onChange={(e) => { setDest(e.target.value); setOk(false); }} spellCheck={false} autoComplete="off" aria-label="Destination address"/></label></div>
    {valid && <p><label><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)}/> This is my address, and I checked it: {dest.trim()}</label></p>}
    {live.relayer === 'down' && <p role="status">Our relayer is not answering right now. Send it yourself from your wallet; it does not need the relayer.</p>}
    <div className="secondary-actions">
      <button className="primary-agent" disabled={!valid || !ok || busy} onClick={() => go(false)}>Withdraw everything and revoke</button>
      <button className="outline-agent" disabled={!valid || !ok} onClick={() => go(true)}>Send it myself from my wallet</button>
    </div>
    <p className="policy-note">{LINKAGE_WARNING} Your wallet asks for each signature. Nothing here can delay or block it.</p>
    {live.exitSteps.length === 0 && <p className="policy-note">Nothing to withdraw yet: no accounts or keys were found for this wallet.</p>}
    {err && <p className="form-error" role="alert">{err}</p>}
    {steps.length > 0 && <ol className="policy-note">{steps.map((s) => <li key={s.id}>{s.label}: {s.status === 'running' ? 'in progress' : s.status === 'ok' ? 'done' : s.status === 'skipped' ? 'not needed' : 'did not go through'}{s.detail ? `. ${s.detail}` : ''}</li>)}</ol>}
  </>;
}

export function NotificationsFlow({ live }: { live: AppState }) {
  const expiring = live.keys.filter((k) => k.expiresSoon || k.status === 'expired');
  const items = [
    live.relayer === 'down' ? 'Our relayer is not answering. Your exit does not need it.' : null,
    live.service && live.service !== 'seat' && live.service !== 'none' ? SERVICE_COPY[live.service] : null,
    live.killSwitch ? 'New risk is paused for this account. Closing and reducing stay open.' : null,
    ...expiring.map((k) => (k.status === 'expired' ? 'Your agent key has expired. Approve a new one.' : 'Your agent key expires soon. Approve a new one.')),
  ].filter(Boolean) as string[];
  return <>
    <p className="modal-kicker">NOTIFICATIONS</p>
    <h2>{items.length ? 'Updates' : 'All caught up.'}</h2>
    {items.length ? items.map((x) => <p key={x}>{x}</p>) : <p>Your account updates will appear here.</p>}
  </>;
}

export const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
