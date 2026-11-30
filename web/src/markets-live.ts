// Live numbers for the portfolio view: trade[XYZ] quotes and candles from the Hyperliquid info API, and the user's own
// balance, positions and agent key on that venue. Ported from site/src/lib/markets/hyperliquid.ts (candleSnapshot ranges,
// metaAndAssetCtxs quotes); the seconds view polls allMids instead of a socket. Nothing here is ever made up: a market
// the venue does not list, or an answer that cannot be read, has no number at all.
// Checked live 2026-11-30: metaAndAssetCtxs {dex:"xyz"} lists xyz:AAPL, NVDA, TSLA, SP500, GOOGL, META, AMD; allMids
// takes {dex:"xyz"}; clearinghouseState takes {dex}; extraAgents lists named agent keys with validUntil.
import { useEffect, useState, useSyncExternalStore } from "react";
import { hlApi } from "./wiring/env";
import { currentMasters, sessionVersion, subscribeSession, type Master } from "./wiring/session";

export type Range = "Live · seconds" | "1 hour" | "1 day" | "1 week" | "1 month" | "1 year";
export type Point = { time: number; price: number };
export type Quote = { mid: number; prev: number | null };
export type LoadState = "loading" | "ready" | "unavailable";

export const coinOf = (symbol: string): string => `xyz:${symbol}`;

const RANGE_SPEC: Record<Exclude<Range, "Live · seconds">, { interval: string; ms: number }> = {
  "1 hour": { interval: "1m", ms: 60 * 60 * 1000 },
  "1 day": { interval: "15m", ms: 24 * 60 * 60 * 1000 },
  "1 week": { interval: "1h", ms: 7 * 24 * 60 * 60 * 1000 },
  "1 month": { interval: "4h", ms: 30 * 24 * 60 * 60 * 1000 },
  "1 year": { interval: "1d", ms: 365 * 24 * 60 * 60 * 1000 },
};
const LIVE_WINDOW_MS = 60_000;

export async function info(payload: unknown, signal?: AbortSignal): Promise<unknown> {
  const r = await fetch(`${hlApi().replace(/\/+$/, "")}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), credentials: "omit", signal });
  if (!r.ok) throw new Error(`market data error ${r.status}`);
  return r.json();
}

const num = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== "" && Number.isFinite(n) ? n : null; };
const pos = (v: unknown): number | null => { const n = num(v); return n !== null && n > 0 ? n : null; };

/** Candle rows to points; a row without a positive close or a time is dropped. */
export function parseCandles(rows: unknown): Point[] {
  if (!Array.isArray(rows)) return [];
  const out: Point[] = [];
  for (const c of rows as { t?: unknown; c?: unknown }[]) {
    const price = pos(c?.c), time = num(c?.t);
    if (price !== null && time !== null) out.push({ time, price });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** metaAndAssetCtxs to quotes for the given symbols; a symbol the venue does not list is left out. */
export function parseQuotes(data: unknown, symbols: readonly string[]): Record<string, Quote> {
  const out: Record<string, Quote> = {};
  if (!Array.isArray(data)) return out;
  const universe = (data[0] as { universe?: { name?: unknown }[] } | undefined)?.universe, ctxs = data[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) return out;
  for (const s of symbols) {
    const i = universe.findIndex((u) => u?.name === coinOf(s));
    const c = i >= 0 ? (ctxs[i] as { midPx?: unknown; markPx?: unknown; prevDayPx?: unknown } | undefined) : undefined;
    if (!c) continue;
    const mid = pos(c.midPx) ?? pos(c.markPx);
    if (mid !== null) out[s] = { mid, prev: pos(c.prevDayPx) };
  }
  return out;
}

/** allMids to mids for the given symbols. */
export function parseMids(data: unknown, symbols: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  if (!data || typeof data !== "object") return out;
  for (const s of symbols) { const m = pos((data as Record<string, unknown>)[coinOf(s)]); if (m !== null) out[s] = m; }
  return out;
}

async function candles(coin: string, range: Exclude<Range, "Live · seconds">, signal?: AbortSignal): Promise<Point[]> {
  const spec = RANGE_SPEC[range], now = Date.now();
  return parseCandles(await info({ type: "candleSnapshot", req: { coin, interval: spec.interval, startTime: now - spec.ms, endTime: now } }, signal));
}

/** Quotes for every symbol (refreshed every 30 s) and, in the seconds view, the selected market's mid each second. */
export function useQuotes(symbols: readonly string[], selected: string, range: Range) {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [status, setStatus] = useState<LoadState>("loading");
  const [live, setLive] = useState<Point[]>([]);
  const key = symbols.join(",");

  useEffect(() => {
    let closed = false;
    const ctrl = new AbortController();
    const load = () => info({ type: "metaAndAssetCtxs", dex: "xyz" }, ctrl.signal)
      .then((d) => { if (closed) return; setQuotes(parseQuotes(d, symbols)); setStatus("ready"); })
      .catch(() => { if (!closed) setStatus((s) => (s === "ready" ? s : "unavailable")); });
    void load();
    const t = setInterval(load, 30_000);
    return () => { closed = true; ctrl.abort(); clearInterval(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setLive([]);
    if (range !== "Live · seconds") return;
    let closed = false;
    const ctrl = new AbortController();
    const poll = () => info({ type: "allMids", dex: "xyz" }, ctrl.signal).then((d) => {
      if (closed) return;
      const mids = parseMids(d, symbols);
      if (!Object.keys(mids).length) return;
      setQuotes((old) => { const next = { ...old }; for (const [s, mid] of Object.entries(mids)) next[s] = { mid, prev: old[s]?.prev ?? null }; return next; });
      setStatus("ready");
      const mid = mids[selected];
      if (mid === undefined) return;
      const now = Date.now(), second = Math.floor(now / 1000) * 1000;
      setLive((old) => {
        const kept = old.filter((p) => p.time >= now - LIVE_WINDOW_MS && p.time !== second);
        return [...kept, { time: second, price: mid }];
      });
    }).catch(() => { /* the last answer stays; nothing is filled in */ });
    void poll();
    const t = setInterval(poll, 1000);
    return () => { closed = true; ctrl.abort(); clearInterval(t); };
  }, [selected, range, key]); // eslint-disable-line react-hooks/exhaustive-deps

  return { quotes, status, live };
}

/** The selected market's candles for a range (the seconds view is built by useQuotes). */
export function useCandles(symbol: string, range: Range) {
  const [state, setState] = useState<{ key: string; points: Point[]; status: LoadState }>({ key: "", points: [], status: "loading" });
  const key = `${symbol}:${range}`;
  useEffect(() => {
    if (range === "Live · seconds") return;
    let closed = false;
    const ctrl = new AbortController();
    candles(coinOf(symbol), range, ctrl.signal)
      .then((points) => { if (!closed) setState({ key, points, status: points.length ? "ready" : "unavailable" }); })
      .catch(() => { if (!closed) setState({ key, points: [], status: "unavailable" }); });
    return () => { closed = true; ctrl.abort(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state : { key, points: [] as Point[], status: "loading" as LoadState };
}

/** The last 24 hourly candles of each market, for the small trend lines. */
export function useSparks(symbols: readonly string[]) {
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  const key = symbols.join(",");
  useEffect(() => {
    let closed = false;
    const ctrl = new AbortController();
    const end = Date.now();
    for (const s of symbols) {
      info({ type: "candleSnapshot", req: { coin: coinOf(s), interval: "1h", startTime: end - 24 * 60 * 60 * 1000, endTime: end } }, ctrl.signal)
        .then((rows) => { if (!closed) setSparks((x) => ({ ...x, [s]: parseCandles(rows).map((p) => p.price) })); })
        .catch(() => { /* no line without candles */ });
    }
    return () => { closed = true; ctrl.abort(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return sparks;
}

export type Holding = { symbol: string; units: number; value: number };
export type AccountView = { status: "none" | LoadState; holdings: Holding[]; invested: number; available: number; total: number; agentActive: boolean };
export const NO_ACCOUNT: AccountView = { status: "none", holdings: [], invested: 0, available: 0, total: 0, agentActive: false };

/** One master's place on the venue: trade[XYZ] positions and margin, main-dex margin, spot USDC and named agent keys. */
export function parseAccount(a: { xyz: unknown; main: unknown; spot: unknown; agents: unknown }, symbols: readonly string[], nowMs: number): Omit<AccountView, "status"> {
  const holdings: Holding[] = [];
  const xyz = a.xyz as { assetPositions?: { position?: { coin?: unknown; szi?: unknown; positionValue?: unknown } }[]; withdrawable?: unknown; marginSummary?: { accountValue?: unknown } } | null;
  const main = a.main as { withdrawable?: unknown; marginSummary?: { accountValue?: unknown } } | null;
  for (const p of xyz?.assetPositions ?? []) {
    const coin = p?.position?.coin, units = num(p?.position?.szi), value = num(p?.position?.positionValue);
    const symbol = symbols.find((s) => coinOf(s) === coin);
    if (symbol && units !== null && units !== 0 && value !== null) holdings.push({ symbol, units, value: Math.abs(value) });
  }
  const spotUsdc = (() => {
    const bal = (a.spot as { balances?: { coin?: unknown; total?: unknown }[] } | null)?.balances;
    const u = Array.isArray(bal) ? bal.find((b) => b?.coin === "USDC") : undefined;
    return num(u?.total) ?? 0;
  })();
  const available = (num(xyz?.withdrawable) ?? 0) + (num(main?.withdrawable) ?? 0) + spotUsdc;
  const equity = (num(xyz?.marginSummary?.accountValue) ?? 0) + (num(main?.marginSummary?.accountValue) ?? 0) + spotUsdc;
  const invested = holdings.reduce((s, h) => s + h.value, 0);
  const agents = Array.isArray(a.agents) ? (a.agents as { validUntil?: unknown }[]) : [];
  const agentActive = agents.some((g) => { const u = num(g?.validUntil); return u !== null && u > nowMs; });
  return { holdings, invested, available, total: equity, agentActive };
}

function merge(views: Omit<AccountView, "status">[]): Omit<AccountView, "status"> {
  const bySymbol = new Map<string, Holding>();
  for (const v of views) for (const h of v.holdings) {
    const had = bySymbol.get(h.symbol);
    bySymbol.set(h.symbol, had ? { symbol: h.symbol, units: had.units + h.units, value: had.value + h.value } : h);
  }
  return {
    holdings: [...bySymbol.values()],
    invested: views.reduce((s, v) => s + v.invested, 0),
    available: views.reduce((s, v) => s + v.available, 0),
    total: views.reduce((s, v) => s + v.total, 0),
    agentActive: views.some((v) => v.agentActive),
  };
}

/** The unlocked accounts' own balance, positions and agent key on the venue. No unlocked account: all zero. */
export function useAccount(symbols: readonly string[]): AccountView {
  const version = useSyncExternalStore(subscribeSession, sessionVersion);
  const [view, setView] = useState<AccountView>(NO_ACCOUNT);
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const masters: readonly Master[] = currentMasters();
    if (!masters.length) { setView(NO_ACCOUNT); return; }
    let closed = false;
    const ctrl = new AbortController();
    setView((v) => (v.status === "ready" ? v : { ...NO_ACCOUNT, status: "loading" }));
    Promise.all(masters.map(async (m) => {
      const user = m.address;
      const [xyz, main, spot, agents] = await Promise.all([
        info({ type: "clearinghouseState", user, dex: "xyz" }, ctrl.signal),
        info({ type: "clearinghouseState", user }, ctrl.signal),
        info({ type: "spotClearinghouseState", user }, ctrl.signal),
        info({ type: "extraAgents", user }, ctrl.signal),
      ]);
      return parseAccount({ xyz, main, spot, agents }, symbols, Date.now());
    }))
      .then((views) => { if (!closed) setView({ status: "ready", ...merge(views) }); })
      .catch(() => { if (!closed) setView({ ...NO_ACCOUNT, status: "unavailable" }); });
    return () => { closed = true; ctrl.abort(); };
  }, [version, tick, symbols.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  return view;
}
