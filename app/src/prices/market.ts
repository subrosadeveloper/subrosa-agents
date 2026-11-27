// Market data for the mandate rules (board line 79): 20-day highs of the HIP-3 perps the rules trade.
// Free, keyless source only: Hyperliquid info `candleSnapshot` (1d candles of the trade.xyz perp, e.g. xyz:NVDA).
// Holdings are not read here: the rules size from the master's own Hyperliquid positions, which the runner reads
// through the Hyperliquid adapter every tick (a perp has no split multiplier, so no share basis is tracked).
// Every accepted read is appended to the replay log (`MARKET_LOG_ID`), and `marketFromLog` rebuilds the same state
// with no fetch, so a replay needs no live call. No wall clock: every time is the injected `nowMs`.
// Fail closed: a high that is missing or too old is left out of the view; the view is marked `strict`, and the rules
// then propose nothing new for that market (closes are never held back).
import type { ReplayEntry, ReplayLog } from "../enclave/replay";
import { VENUE_MARKETS, type Network } from "../mandate/markets";
import type { Pacer } from "./http";

export const MARKET_LOG_ID = "market-data";
export const DAY_MS = 86_400_000;
export const HIGH_WINDOW_DAYS = 20;

// ---------- pure parts ----------
export interface Candle { t: number; T: number; h: number }
/** Parses a candleSnapshot answer; drops any row with a bad time or a high that is not a positive number. */
export function parseCandles(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) return [];
  const out: Candle[] = [];
  for (const r of raw as { t?: unknown; T?: unknown; h?: unknown }[]) {
    const t = Number(r?.t), T = Number(r?.T), h = Number(r?.h);
    if (Number.isFinite(t) && Number.isFinite(T) && T >= t && Number.isFinite(h) && h > 0) out.push({ t, T, h });
  }
  return out;
}

/** The highest daily high over the last HIGH_WINDOW_DAYS days up to `nowMs`. Null when no candle is usable
 *  (=> missing => fail closed). */
export function high20d(candles: Candle[], nowMs: number): number | null {
  const from = nowMs - HIGH_WINDOW_DAYS * DAY_MS;
  let best = 0;
  for (const c of candles) if (c.t <= nowMs && c.T >= from && c.h > best) best = c.h;
  return best > 0 ? best : null;
}

export interface MarketLimits { highsMaxAgeMs: number }
export const DEFAULT_MARKET_LIMITS: MarketLimits = { highsMaxAgeMs: 6 * 3_600_000 };

/** One logged observation. */
export type MarketObs = { k: "candles"; symbol: string; candles: Candle[] };

export interface MarketView { highs20d: Record<string, number>; strict: true }

export class MarketState {
  private candles = new Map<string, { candles: Candle[]; atMs: number }>();
  constructor(readonly limits: MarketLimits = DEFAULT_MARKET_LIMITS) {}

  apply(o: MarketObs, atMs: number): void {
    if (o.k === "candles") this.candles.set(o.symbol, { candles: o.candles, atMs });
  }

  high(symbol: string, nowMs: number): number | null {
    const c = this.candles.get(symbol);
    if (!c || nowMs - c.atMs > this.limits.highsMaxAgeMs || c.atMs > nowMs) return null;
    return high20d(c.candles, nowMs);
  }

  /** The rules' market inputs (the same for every master). */
  view(symbols: string[], nowMs: number): MarketView {
    const v: MarketView = { highs20d: {}, strict: true };
    for (const s of symbols) { const h = this.high(s, nowMs); if (h !== null) v.highs20d[s] = h; }
    return v;
  }
}

/** Rebuilds the market state from logged entries up to `atMs` (inclusive), in log order. No fetch exists here. */
export function marketFromLog(entries: ReplayEntry[], limits?: MarketLimits, atMs = Infinity): MarketState {
  const st = new MarketState(limits);
  for (const e of entries) {
    if (e.masterId !== MARKET_LOG_ID || e.kind !== "event" || e.nowMs > atMs) continue;
    for (const r of e.venueResults as { market?: MarketObs[] }[]) for (const o of r.market ?? []) st.apply(o, e.nowMs);
  }
  return st;
}

// ---------- live reads (paced; only ever started behind PRICES_FEED=live, tested live behind PRICES_LIVE=1) ----------
export interface MarketConfig {
  network: Network; symbols: string[]; hlUrl: string;
  limits?: Partial<MarketLimits>;
  sink?: (obs: MarketObs[], nowMs: number) => Promise<void> | void;
}

export class MarketData {
  readonly state: MarketState;
  constructor(readonly cfg: MarketConfig, private pacer: Pacer) {
    this.state = new MarketState({ ...DEFAULT_MARKET_LIMITS, ...cfg.limits });
  }
  /** Kept for the feed's call shape: market inputs are the same for every master, so nothing is tracked per master. */
  watch(_master: string): void {}

  private async take(obs: MarketObs[], nowMs: number) {
    if (!obs.length) return;
    for (const o of obs) this.state.apply(o, nowMs);
    if (this.cfg.sink) await this.cfg.sink(obs, nowMs);
  }

  async refreshHighs(nowMs: number): Promise<MarketObs[]> {
    const out: MarketObs[] = [];
    const map = VENUE_MARKETS[this.cfg.network]["hl-tradexyz"];
    for (const symbol of this.cfg.symbols) {
      const coin = map[symbol];
      if (!coin) continue;
      try {
        const raw = await this.pacer.call(`${this.cfg.hlUrl}/info`, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "1d", startTime: nowMs - (HIGH_WINDOW_DAYS + 1) * DAY_MS, endTime: nowMs } }) });
        const candles = parseCandles(raw).filter((c) => c.t <= nowMs);
        if (candles.length) out.push({ k: "candles", symbol, candles });
      } catch { /* this market keeps its last candles; they age out of the view */ }
    }
    await this.take(out, nowMs);
    return out;
  }
}

/** Sink that writes each accepted batch as one `event` entry under MARKET_LOG_ID. */
export function marketSink(log: Pick<ReplayLog, "append">): (obs: MarketObs[], nowMs: number) => Promise<void> {
  return async (obs, nowMs) => { await log.append({ nowMs, masterId: MARKET_LOG_ID, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ market: obs }] }); };
}

/** Polls highs every 15 minutes; time from the clock only. */
export function startMarketData(md: MarketData, clock: () => number, every = { highsMs: 15 * 60_000 }): { stop(): void } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = async () => {
    if (stopped) return;
    try { await md.refreshHighs(clock()); } catch { /* the last reads age out */ }
    if (!stopped) timer = setTimeout(() => { timer = null; void tick(); }, every.highsMs);
  };
  void tick();
  return { stop() { stopped = true; if (timer) clearTimeout(timer); } };
}
