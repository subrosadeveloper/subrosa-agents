// Market data for the mandate rules (board line 79): 20-day highs, Stock Token holdings and uiMultipliers.
// Free, keyless sources only:
// - Highs: Hyperliquid info `candleSnapshot` (1d candles of the trade.xyz perp, e.g. xyz:NVDA), share basis.
// - Holdings: `balanceOf` of the master and its AgentVault(s) on 4663 at "latest" (the public RPC keeps ~10 min of state,
//   so nothing here reads a historical block), with `decimals()` read, never assumed.
// - Multipliers: `uiMultiplier()`, `newUIMultiplier()`, `effectiveAt()` on each Stock Token.
// Every accepted read is appended to the replay log (`MARKET_LOG_ID`), and `marketFromLog` rebuilds the same state
// with no fetch, so a replay needs no live call. No wall clock: every time is the injected `nowMs`.
// Fail closed: a high, holding or multiplier that is missing or too old is left out of the view; the view is marked
// `strict`, and the rules then propose nothing new for that stock (closes are never held back).
import { decodeFunctionResult, encodeFunctionData } from "viem";
import { keccakUtf8 } from "../../../sdk/src/hash";
import type { ReplayEntry, ReplayLog } from "../enclave/replay";
import { VENUE_MARKETS, type Network } from "../mandate/markets";
import type { Pacer } from "./http";

export const MARKET_LOG_ID = "market-data";
export const DAY_MS = 86_400_000;
export const HIGH_WINDOW_DAYS = 20;
export const MULT_SCALE = 10n ** 18n; // uiMultiplier is an 18-decimal fixed point (1e18 = 1.0), chain-facts 2026-11-11

/** Stock Tokens on 4663 (contracts/script/listings/4663.json, verified on chain 2026-11-11). None on testnet. */
export const STOCK_TOKENS_MAINNET: Record<string, `0x${string}`> = {
  TSLA: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", AAPL: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9",
  NVDA: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", AMZN: "0x12f190a9F9d7D37a250758b26824B97CE941bF54",
  MSFT: "0xe93237C50D904957Cf27E7B1133b510C669c2e74", GOOGL: "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3",
  META: "0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35", MSTR: "0xec262a75e413fAfD0dF80480274532C79D42da09",
};

/** Multicall3 (code present on 4663, `cast codesize` 3808 on 2026-11-12; same address on every chain). */
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;
export const MC_ABI = [{ type: "function", name: "aggregate3", stateMutability: "payable",
  inputs: [{ name: "calls", type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "allowFailure", type: "bool" }, { name: "callData", type: "bytes" }] }],
  outputs: [{ name: "returnData", type: "tuple[]", components: [{ name: "success", type: "bool" }, { name: "returnData", type: "bytes" }] }] }] as const;

const sel = (sig: string) => keccakUtf8(sig).slice(0, 10);
export const SEL = {
  balanceOf: sel("balanceOf(address)"), decimals: sel("decimals()"),
  uiMultiplier: sel("uiMultiplier()"), newUIMultiplier: sel("newUIMultiplier()"), effectiveAt: sel("effectiveAt()"),
};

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

/** A multiplier change that the window may straddle: candles that closed before it are scaled by `ratio`
 *  (old / new) into the next share basis; `ratio` null = the old multiplier is unknown, so those candles are dropped
 *  (a lower high only ever proposes less). The candle that contains the change is always dropped (mixed basis). */
export interface Rebase { effectiveAtMs: number; ratio: number | null }

/** The highest daily high over the last HIGH_WINDOW_DAYS days up to `nowMs`, in the share basis of `nowMs`.
 *  Every change that has taken effect after a candle's close scales it (the product of their ratios), so a split
 *  followed by a dividend keeps the split adjustment. Null when no candle is usable (=> missing => fail closed). */
export function high20d(candles: Candle[], nowMs: number, rebase?: Rebase | Rebase[] | null): number | null {
  const from = nowMs - HIGH_WINDOW_DAYS * DAY_MS;
  const list = (rebase ? (Array.isArray(rebase) ? rebase : [rebase]) : []).filter((r) => r.effectiveAtMs > 0 && r.effectiveAtMs <= nowMs);
  let best = 0;
  next: for (const c of candles) {
    if (c.t > nowMs || c.T < from) continue;
    let h = c.h;
    for (const r of list) {
      if (c.t < r.effectiveAtMs && c.T >= r.effectiveAtMs) continue next;
      if (c.T < r.effectiveAtMs) { if (r.ratio === null) continue next; h = h * r.ratio; }
    }
    if (h > best) best = h;
  }
  return best > 0 ? best : null;
}

export interface MultRead { ui: string; next: string; effectiveAtMs: number }
/** The multiplier in force at `nowMs` (raw 1e18 units): the token switches to `next` once effectiveAt has passed. */
export const multAt = (m: MultRead, nowMs: number): bigint =>
  m.effectiveAtMs > 0 && nowMs >= m.effectiveAtMs ? BigInt(m.next) : BigInt(m.ui);
export const multNumber = (raw: bigint): number => Number(raw) / 1e18;

/** Shares held: raw token units / 10^decimals x uiMultiplier, the multiplier applied exactly once. */
export function sharesOf(raw: bigint, decimals: number, mult: bigint): number {
  const scaled = raw * mult; // raw x mult / (10^dec x 1e18), kept in bigint until the last step
  const den = 10n ** BigInt(decimals) * MULT_SCALE;
  const whole = scaled / den, rem = scaled % den;
  return Number(whole) + Number(rem) / Number(den);
}

const word = (hex: string | undefined, i = 0): bigint | null => {
  if (typeof hex !== "string" || !/^0x[0-9a-fA-F]*$/.test(hex) || hex.length < 2 + 64 * (i + 1)) return null;
  return BigInt("0x" + hex.slice(2 + 64 * i, 66 + 64 * i));
};
export const parseUint = (hex: string | undefined): bigint | null => word(hex, 0);

// ---------- state ----------
export interface MarketLimits { highsMaxAgeMs: number; holdingsMaxAgeMs: number; multMaxAgeMs: number }
export const DEFAULT_MARKET_LIMITS: MarketLimits = { highsMaxAgeMs: 6 * 3_600_000, holdingsMaxAgeMs: 10 * 60_000, multMaxAgeMs: 3_600_000 };

/** One logged observation. Numbers that can pass 2^53 are decimal strings. */
export type MarketObs =
  | { k: "candles"; symbol: string; candles: Candle[] }
  | { k: "mult"; symbol: string; ui: string; next: string; effectiveAtMs: number }
  | { k: "holding"; master: string; symbol: string; raw: string; decimals: number };

export interface MarketView { highs20d: Record<string, number>; stockExposureUsd: Record<string, number>; multipliers: Record<string, number>;
  multiplierEffectiveAt: Record<string, number>; strict: true }

export class MarketState {
  private candles = new Map<string, { candles: Candle[]; atMs: number }>();
  private mults = new Map<string, { m: MultRead; atMs: number }>();
  /** Every multiplier in force that was ever observed, per symbol, oldest first: how a rebase learns old / new. */
  private seen = new Map<string, { mult: string; atMs: number }[]>();
  /** Every multiplier change observed per symbol, by effectiveAt: old (null = never read before it) and new. A token
   *  reports only its latest change, so an earlier one is kept here once seen, and a newly scheduled change never
   *  removes it (r3-r3_prices_feeds-01). */
  private changes = new Map<string, Map<number, { old: string | null; next: string }>>();
  private holdings = new Map<string, { raw: string; decimals: number; atMs: number }>(); // master|symbol
  constructor(readonly limits: MarketLimits = DEFAULT_MARKET_LIMITS) {}

  apply(o: MarketObs, atMs: number): void {
    if (o.k === "candles") this.candles.set(o.symbol, { candles: o.candles, atMs });
    else if (o.k === "mult") {
      const m = { ui: o.ui, next: o.next, effectiveAtMs: o.effectiveAtMs };
      this.mults.set(o.symbol, { m, atMs });
      const list = this.seen.get(o.symbol) ?? [];
      this.noteChange(o.symbol, m, atMs, list);
      const cur = multAt(m, atMs).toString();
      if (list.at(-1)?.mult !== cur) list.push({ mult: cur, atMs });
      this.seen.set(o.symbol, list);
    } else this.holdings.set(`${o.master.toLowerCase()}|${o.symbol}`, { raw: o.raw, decimals: o.decimals, atMs });
  }

  /** The multiplier in force at nowMs and its effectiveAt, or null when never read or too old. */
  multiplier(symbol: string, nowMs: number): { raw: bigint; effectiveAtMs: number; read: MultRead } | null {
    const x = this.mults.get(symbol);
    if (!x || nowMs - x.atMs > this.limits.multMaxAgeMs || x.atMs > nowMs) return null;
    const raw = multAt(x.m, nowMs);
    return raw > 0n ? { raw, effectiveAtMs: x.m.effectiveAtMs, read: x.m } : null;
  }

  private noteChange(symbol: string, m: MultRead, atMs: number, seen: { mult: string; atMs: number }[]): void {
    const ch = this.changes.get(symbol) ?? new Map<number, { old: string | null; next: string }>();
    this.changes.set(symbol, ch);
    for (const k of [...ch.keys()]) {
      if (k > atMs && k !== m.effectiveAtMs) ch.delete(k); // a scheduled change that was replaced never happened
      else if (k < atMs - (HIGH_WINDOW_DAYS + 2) * DAY_MS) ch.delete(k); // older than any candle in the window
    }
    const eff = m.effectiveAtMs;
    if (eff <= 0) return;
    if (atMs < eff) { ch.set(eff, { old: m.ui, next: m.next }); return; } // before the change, ui is the old value
    const known = ch.get(eff);
    if (known && known.old !== null) return;
    // read after the change (the token then reports the new value from both getters): old = the last value seen before it
    const before = seen.filter((s) => s.atMs < eff).at(-1);
    ch.set(eff, { old: before ? before.mult : null, next: m.next });
  }

  /** Every multiplier change in force at nowMs that candles in the window may predate, oldest first. Empty without a
   *  fresh multiplier (then high() fails closed anyway). */
  rebase(symbol: string, nowMs: number): Rebase[] {
    if (!this.multiplier(symbol, nowMs)) return [];
    const out: Rebase[] = [];
    for (const [eff, c] of this.changes.get(symbol) ?? []) {
      if (eff <= 0 || eff > nowMs || eff < nowMs - (HIGH_WINDOW_DAYS + 1) * DAY_MS) continue;
      const next = BigInt(c.next);
      out.push({ effectiveAtMs: eff, ratio: c.old === null || next <= 0n ? null : Number(BigInt(c.old) * 10n ** 12n / next) / 1e12 });
    }
    return out.sort((a, b) => a.effectiveAtMs - b.effectiveAtMs);
  }

  /** A quote taken before a multiplier change is in the old share basis: scale it through every later change into
   *  today's, so a quote that is still pre-split when the multiplier flips never reads as a new high. Unknown ratio:
   *  left as it is. */
  rebasePx(symbol: string, px: number, tsMs: number, nowMs: number): number {
    let f = 1;
    for (const r of this.rebase(symbol, nowMs)) {
      if (tsMs >= r.effectiveAtMs) continue;
      if (r.ratio === null) return px;
      f *= r.ratio;
    }
    return px * f;
  }

  high(symbol: string, nowMs: number): number | null {
    const c = this.candles.get(symbol);
    if (!c || nowMs - c.atMs > this.limits.highsMaxAgeMs || c.atMs > nowMs) return null;
    if (!this.multiplier(symbol, nowMs)) return null; // without the multiplier the basis is unknown: fail closed
    return high20d(c.candles, nowMs, this.rebase(symbol, nowMs));
  }

  /** Shares held by the master (master + vaults summed at read time), or null when unknown or too old. */
  shares(master: string, symbol: string, nowMs: number): number | null {
    const h = this.holdings.get(`${master.toLowerCase()}|${symbol}`);
    const m = this.multiplier(symbol, nowMs);
    if (!h || !m || nowMs - h.atMs > this.limits.holdingsMaxAgeMs || h.atMs > nowMs) return null;
    return sharesOf(BigInt(h.raw), h.decimals, m.raw);
  }

  /** The rules' inputs for one master. `prices` are share prices (the reduce prices of the book). */
  view(master: string, symbols: string[], nowMs: number, prices: Record<string, number>): MarketView {
    const v: MarketView = { highs20d: {}, stockExposureUsd: {}, multipliers: {}, multiplierEffectiveAt: {}, strict: true };
    for (const s of symbols) {
      const m = this.multiplier(s, nowMs);
      if (m) { v.multipliers[s] = multNumber(m.raw); v.multiplierEffectiveAt[s] = m.effectiveAtMs; }
      const h = this.high(s, nowMs);
      if (h !== null) v.highs20d[s] = h;
      const sh = this.shares(master, s, nowMs), px = prices[s];
      if (sh !== null && typeof px === "number" && Number.isFinite(px) && px > 0) v.stockExposureUsd[s] = Math.round(sh * px * 100) / 100;
    }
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
  network: Network; symbols: string[]; hlUrl: string; rpc: string;
  tokens?: Record<string, `0x${string}`>;
  /** The AgentVault address(es) of a master; their balances count as the master's holdings. */
  vaultsOf?: (master: string) => string[];
  limits?: Partial<MarketLimits>;
  sink?: (obs: MarketObs[], nowMs: number) => Promise<void> | void;
  /** Whether a master's mandate uses holdings (protect, weekend hedge). Masters for which it is false are not read
   *  and are dropped from the watch set. Unset: every watched master is read. */
  needsHoldings?: (master: string) => boolean;
  /** A master not watched (no snapshot) for this long is dropped from the watch set. Default holdingsMaxAgeMs. */
  watchTtlMs?: number;
  /** balanceOf calls per Multicall3 eth_call (one master's calls are never split across two). Default 300. */
  callsPerBatch?: number;
  multicall?: string;
  /** Called when one holdings round takes longer than half of holdingsMaxAgeMs. */
  onSlowRound?: (ms: number, masters: number) => void;
}

const ethCall = async (p: Pacer, rpc: string, to: string, data: string): Promise<string | undefined> => {
  const r = (await p.call(rpc, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }) })) as { result?: string };
  return r?.result;
};
const addrArg = (a: string) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");

export class MarketData {
  readonly state: MarketState;
  /** master -> when it was last watched (0 = before the first round). */
  private masters = new Map<string, number>();
  private decimals = new Map<string, number>();
  private clock: (() => number) | null = null;
  private lastMs = 0;
  constructor(readonly cfg: MarketConfig, private pacer: Pacer) {
    this.state = new MarketState({ ...DEFAULT_MARKET_LIMITS, ...cfg.limits });
  }
  private get tokens(): Record<string, `0x${string}`> { return this.cfg.tokens ?? (this.cfg.network === "mainnet" ? STOCK_TOKENS_MAINNET : {}); }
  /** The time source startMarketData runs on: each holdings batch is stamped with the time of its own read. */
  useClock(clock: () => number): void { this.clock = clock; }
  /** Masters to read holdings for (the snapshot registers each master it serves, every tick). */
  watch(master: string, nowMs?: number): void { this.masters.set(master.toLowerCase(), nowMs ?? this.clock?.() ?? this.lastMs); }
  unwatch(master: string): void { this.masters.delete(master.toLowerCase()); }
  watched(): string[] { return [...this.masters.keys()]; }

  private async take(obs: MarketObs[], nowMs: number) {
    if (!obs.length) return;
    for (const o of obs) this.state.apply(o, nowMs);
    if (this.cfg.sink) await this.cfg.sink(obs, nowMs);
  }

  private async multicall(calls: { target: string; callData: string }[]): Promise<(string | null)[] | null> {
    const data = encodeFunctionData({ abi: MC_ABI, functionName: "aggregate3",
      args: [calls.map((c) => ({ target: c.target as `0x${string}`, allowFailure: true, callData: c.callData as `0x${string}` }))] });
    const hex = await ethCall(this.pacer, this.cfg.rpc, this.cfg.multicall ?? MULTICALL3, data);
    if (typeof hex !== "string" || hex === "0x") return null;
    const res = decodeFunctionResult({ abi: MC_ABI, functionName: "aggregate3", data: hex as `0x${string}` }) as readonly { success: boolean; returnData: string }[];
    if (res.length !== calls.length) return null;
    return res.map((r) => (r.success ? r.returnData : null));
  }

  async refreshHighs(nowMs: number): Promise<MarketObs[]> {
    const out: MarketObs[] = [];
    const map = VENUE_MARKETS[this.cfg.network]["hl-tradexyz"];
    for (const symbol of this.cfg.symbols) {
      const coin = map[symbol];
      if (!coin || !this.tokens[symbol]) continue; // highs only for Stock Tokens with a perp
      try {
        const raw = await this.pacer.call(`${this.cfg.hlUrl}/info`, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "1d", startTime: nowMs - (HIGH_WINDOW_DAYS + 1) * DAY_MS, endTime: nowMs } }) });
        const candles = parseCandles(raw).filter((c) => c.t <= nowMs);
        if (candles.length) out.push({ k: "candles", symbol, candles });
      } catch { /* this stock keeps its last candles; they age out of the view */ }
    }
    await this.take(out, nowMs);
    return out;
  }

  async refreshMultipliers(nowMs: number): Promise<MarketObs[]> {
    const out: MarketObs[] = [];
    for (const symbol of this.cfg.symbols) {
      const t = this.tokens[symbol];
      if (!t) continue;
      try {
        const ui = parseUint(await ethCall(this.pacer, this.cfg.rpc, t, SEL.uiMultiplier));
        const next = parseUint(await ethCall(this.pacer, this.cfg.rpc, t, SEL.newUIMultiplier));
        const eff = parseUint(await ethCall(this.pacer, this.cfg.rpc, t, SEL.effectiveAt));
        if (ui === null || next === null || eff === null || ui <= 0n || next <= 0n) continue;
        out.push({ k: "mult", symbol, ui: ui.toString(), next: next.toString(), effectiveAtMs: Number(eff) * 1000 });
      } catch { /* missing multiplier: this stock gets nothing new */ }
    }
    await this.take(out, nowMs);
    return out;
  }

  /** Holdings of the watched masters that need them (r3-r3_prices_feeds-03): idle or holdings-free masters are pruned,
   *  every balanceOf goes through Multicall3 (a few hundred per eth_call), and each batch is stamped with the time of
   *  its own read, never the round start. A failed batch or holder read leaves those holdings missing (fail closed). */
  async refreshHoldings(nowMs: number): Promise<MarketObs[]> {
    this.lastMs = nowMs;
    const ttl = this.cfg.watchTtlMs ?? this.state.limits.holdingsMaxAgeMs;
    for (const [m, t] of [...this.masters]) {
      if (t === 0) this.masters.set(m, nowMs);
      else if (t < nowMs - ttl) { this.masters.delete(m); continue; }
      if (this.cfg.needsHoldings && !this.cfg.needsHoldings(m)) this.masters.delete(m);
    }
    const toks = Object.entries(this.tokens).filter(([s]) => this.cfg.symbols.includes(s));
    const all: MarketObs[] = [];
    if (!this.masters.size || !toks.length) return all;
    const missing = toks.filter(([s]) => !this.decimals.has(s));
    if (missing.length) {
      try {
        const r = await this.multicall(missing.map(([, t]) => ({ target: t, callData: SEL.decimals })));
        missing.forEach(([s], i) => { const d = parseUint(r?.[i] ?? undefined); if (d !== null && d <= 36n) this.decimals.set(s, Number(d)); });
      } catch { /* decimals unknown: no holding for that stock this round */ }
    }
    const withDec = toks.filter(([s]) => this.decimals.has(s));
    if (!withDec.length) return all;
    type Job = { master: string; holders: string[] };
    const per = Math.max(1, this.cfg.callsPerBatch ?? 300);
    const batches: Job[][] = [];
    let cur: Job[] = [], n = 0;
    for (const master of this.masters.keys()) {
      const holders = [master, ...(this.cfg.vaultsOf?.(master) ?? [])];
      const k = holders.length * withDec.length;
      if (cur.length && n + k > per) { batches.push(cur); cur = []; n = 0; }
      cur.push({ master, holders }); n += k;
    }
    if (cur.length) batches.push(cur);
    const t0 = this.clock?.() ?? nowMs;
    for (const b of batches) {
      const readAt = this.clock?.() ?? nowMs; // the time this batch's read starts: never older than its data
      const calls: { target: string; callData: string }[] = [];
      for (const j of b) for (const [, t] of withDec) for (const h of j.holders) calls.push({ target: t, callData: SEL.balanceOf + addrArg(h) });
      let res: (string | null)[] | null = null;
      try { res = await this.multicall(calls); } catch { res = null; }
      if (!res) continue; // this batch's holdings stay missing (fail closed)
      const out: MarketObs[] = [];
      let i = 0;
      for (const j of b) for (const [symbol] of withDec) {
        let raw = 0n, ok = true;
        for (const _h of j.holders) { const v = parseUint(res[i++] ?? undefined); if (v === null) ok = false; else raw += v; }
        if (ok) out.push({ k: "holding", master: j.master, symbol, raw: raw.toString(), decimals: this.decimals.get(symbol)! });
      }
      await this.take(out, readAt);
      all.push(...out);
    }
    const took = (this.clock?.() ?? nowMs) - t0;
    if (took > this.state.limits.holdingsMaxAgeMs / 2) this.cfg.onSlowRound?.(took, this.masters.size);
    return all;
  }
}

/** Sink that writes each accepted batch as one `event` entry under MARKET_LOG_ID. */
export function marketSink(log: Pick<ReplayLog, "append">): (obs: MarketObs[], nowMs: number) => Promise<void> {
  return async (obs, nowMs) => { await log.append({ nowMs, masterId: MARKET_LOG_ID, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ market: obs }] }); };
}

/** Polls highs (15 min), multipliers (10 min) and holdings (1 min) on their own timers; time from the clock only. */
export function startMarketData(md: MarketData, clock: () => number, every = { highsMs: 15 * 60_000, multMs: 10 * 60_000, holdingsMs: 60_000 }): { stop(): void } {
  let stopped = false;
  md.useClock(clock);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const loop = (ms: number, f: (now: number) => Promise<unknown>) => {
    const tick = async () => {
      if (stopped) return;
      try { await f(clock()); } catch { /* the last reads age out */ }
      if (!stopped) { const t = setTimeout(() => { timers.delete(t); void tick(); }, ms); timers.add(t); }
    };
    void tick();
  };
  loop(every.multMs, (n) => md.refreshMultipliers(n));
  loop(every.highsMs, (n) => md.refreshHighs(n));
  loop(every.holdingsMs, (n) => md.refreshHoldings(n));
  return { stop() { stopped = true; for (const t of timers) clearTimeout(t); timers.clear(); } };
}
