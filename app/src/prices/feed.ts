// startPriceFeed: polls the free sources, feeds the book, and hands every accepted batch to the sink (R6).
// Time comes only from the injected clock (R7); timers only space the polls.
import type { AgentVenue } from "../enclave/vault";
import type { FeedSnapshot, Feeds } from "../enclave/runner";
import type { ReplayEntry, ReplayLog } from "../enclave/replay";
import { firstVenueListing } from "../mandate/markets";
import { QuoteBook } from "./book";
import { makePacer } from "./http";
import { ARCUS_URL, CHAINLINK_MAINNET, HL_URL, RHC_RPC, readArcus, readChainlink, readHl } from "./sources";
import type { OrderVenue, PriceBook, PriceConfig, Quote } from "./types";
import type { MarketState } from "./market";

const ORDER_VENUES: readonly OrderVenue[] = ["hl-tradexyz", "arcus"];

export const FEED_LOG_ID = "price-feed";

export interface PriceFeed {
  book: QuoteBook & PriceBook;
  /** One round over every source that is due; returns the accepted quotes. Used by the timer and by tests. */
  pollOnce(): Promise<Quote[]>;
  stop(): void;
}

/** Defaults: Hyperliquid xyz dex and Arcus on the configured network; Chainlink only on mainnet (none on 46630). */
export function resolveConfig(cfg: PriceConfig): Required<Pick<PriceConfig, "hl" | "arcus" | "chainlink">> {
  return {
    hl: cfg.hl === undefined ? { url: HL_URL[cfg.network], dex: "xyz" } : cfg.hl,
    arcus: cfg.arcus === undefined ? { url: ARCUS_URL[cfg.network] } : cfg.arcus,
    chainlink: cfg.chainlink === undefined ? (cfg.network === "mainnet" ? { rpc: RHC_RPC.mainnet, feeds: CHAINLINK_MAINNET } : false) : cfg.chainlink,
  };
}

export function createPriceFeed(cfg: PriceConfig, clock: () => number): PriceFeed {
  const book = new QuoteBook(cfg.limits);
  const pacer = makePacer({ fetch: cfg.fetch, sleep: cfg.sleep, paceMs: cfg.paceMs, timeoutMs: cfg.timeoutMs, budgetMs: cfg.budgetMs });
  const src = resolveConfig(cfg);
  const chainlinkEvery = cfg.chainlinkPollMs ?? 60_000;
  let lastChainlink = -Infinity;
  let chainlinkBusy = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let stopped = false;

  /** RC15: each source is ingested the moment it answers, at that moment's clock, so a slow source never ages
   *  the others' quotes. A jump dropped before its confirming source answered is retried once the round is in. */
  /** Each source's latest raw read. With one loop per source (r2-r2_prices-01) a move on every source is confirmed
   *  by the other loop's latest raw read (the book still requires it fresh), as the shared round used to do. */
  const lastRaw = new Map<string, Quote>();
  const peers = (seen: Quote[]) => [...seen, ...lastRaw.values()];
  async function round(readers: (() => Promise<Quote[]>)[]): Promise<Quote[]> {
    const seen: Quote[] = [], accepted: Quote[] = [], jumps: Quote[] = [];
    const take = async (got: Quote[]) => {
      seen.push(...got);
      for (const q of got) lastRaw.set(`${q.source}|${q.symbol}|${q.instrument ?? ""}`, q);
      const now = clock(), batch: Quote[] = [];
      for (const q of got) { const r = book.ingest(q, now, { peers: peers(seen) }); if (r.accepted) batch.push(q); else if (r.reason === "jump") jumps.push(q); }
      if (batch.length) { accepted.push(...batch); if (cfg.sink) await cfg.sink(batch, now); }
    };
    await Promise.allSettled(readers.map((read) => read().then(take)));
    if (jumps.length) {
      const now = clock(), batch: Quote[] = [];
      for (const q of jumps) if (book.ingest(q, now, { peers: peers(seen) }).accepted) batch.push(q);
      if (batch.length) { accepted.push(...batch); if (cfg.sink) await cfg.sink(batch, now); }
    }
    return accepted;
  }

  const hlReaders = (): (() => Promise<Quote[]>)[] => {
    if (!src.hl) return [];
    const hl = src.hl;
    return [() => readHl(pacer, hl.url, hl.dex, cfg.network, cfg.symbols, clock)];
  };
  const arcusReaders = (): (() => Promise<Quote[]>)[] => {
    if (!src.arcus) return [];
    const ar = src.arcus;
    return [() => readArcus(pacer, ar.url, cfg.network, cfg.symbols, clock)];
  };
  const fast = (): (() => Promise<Quote[]>)[] => [...hlReaders(), ...arcusReaders()];
  /** Chainlink when due and not already in flight (one read at a time, however slow the RPC is). */
  const chainlink = (): (() => Promise<Quote[]>)[] => {
    if (!src.chainlink || chainlinkBusy || clock() - lastChainlink < chainlinkEvery) return [];
    const cl = src.chainlink;
    lastChainlink = clock();
    return [async () => {
      chainlinkBusy = true;
      try { return await readChainlink(pacer, cl.rpc, cl.feeds, cfg.symbols, clock); } finally { chainlinkBusy = false; }
    }];
  };

  async function pollOnce(): Promise<Quote[]> { return round([...fast(), ...chainlink()]); }

  // RC15 + r2-r2_prices-01: Hyperliquid, Arcus and Chainlink each poll on their own loop; none waits for another.
  const every = (ms: number, readers: () => (() => Promise<Quote[]>)[]) => {
    const tick = async () => {
      if (stopped) return;
      try { await round(readers()); } catch { /* a failed round leaves the last quotes; they age out of new risk */ }
      if (!stopped) { const t = setTimeout(() => { timers.delete(t); void tick(); }, ms); timers.add(t); }
    };
    return tick;
  };
  const loop = async () => {
    const runs: Promise<void>[] = [];
    if (src.hl) runs.push(every(cfg.pollMs ?? 15_000, hlReaders)());
    if (src.arcus) runs.push(every(cfg.pollMs ?? 15_000, arcusReaders)());
    if (src.chainlink) runs.push(every(chainlinkEvery, chainlink)());
    await Promise.all(runs);
  };
  return { book, pollOnce, stop() { stopped = true; for (const t of timers) clearTimeout(t); timers.clear(); }, _loop: loop } as PriceFeed & { _loop: () => Promise<void> };
}

/** The interface in the todo: starts polling at once. */
export function startPriceFeed(cfg: PriceConfig, clock: () => number): { book: PriceBook; stop(): void } {
  const f = createPriceFeed(cfg, clock) as PriceFeed & { _loop: () => Promise<void> };
  void f._loop();
  return { book: f.book, stop: f.stop };
}

// ---------- R6: the replay log ----------
/** Sink that writes each accepted batch as one `event` entry; replay reads these, never the network. */
export function replaySink(log: Pick<ReplayLog, "append">): (q: Quote[], nowMs: number) => Promise<void> {
  return async (quotes, nowMs) => { await log.append({ nowMs, masterId: FEED_LOG_ID, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ quotes }] }); };
}

/** Rebuilds the book from logged entries up to `atMs` (inclusive), in log order. No fetch exists here by design. */
export function bookFromLog(entries: ReplayEntry[], limits?: PriceConfig["limits"], atMs = Infinity): QuoteBook {
  const book = new QuoteBook(limits);
  for (const e of entries) {
    if (e.masterId !== FEED_LOG_ID || e.kind !== "event" || e.nowMs > atMs) continue;
    for (const r of e.venueResults as { quotes?: Quote[] }[]) for (const q of r.quotes ?? []) book.ingest(q, e.nowMs, { replay: true });
  }
  return book;
}

// ---------- the runner's one reading point ----------
/** Feeds for the runner. Prices for the rules are reduce prices (R4: a close is never held back for age);
 *  `refuseNewRisk` is what holds back opening orders without a fresh, venue-matched quote (R1-R3, R8).
 *  `base` supplies what this feed does not (20-day highs, held Stock Token exposure). With `market` (board line 79)
 *  highs, holdings (x the reduce price) and multipliers come from the market state instead, and the view is strict:
 *  a stock missing any of them gets no new position from protect or quiet dip. */
export function priceFeeds(book: PriceBook & { check?: QuoteBook["check"] }, network: PriceConfig["network"], symbols: string[], base?: Feeds,
  market?: { state: MarketState; watch?(master: string): void }): Feeds {
  return {
    async snapshot(masterId, nowMs): Promise<FeedSnapshot> {
      const b = base ? await base.snapshot(masterId, nowMs) : { prices: {}, highs20d: {}, stockExposureUsd: {} };
      const px = (s: string, q: { px: number; tsMs: number }) => market ? market.state.rebasePx(s, q.px, q.tsMs, nowMs) : q.px;
      const prices: Record<string, number> = {};
      // FS-1: each order venue also gets its own reduce prices, so a rule bound to a venue decides on that venue's quote
      const pricesByVenue: Record<OrderVenue, Record<string, number>> = { "hl-tradexyz": {}, arcus: {} };
      for (const s of symbols) {
        const q = book.forReduce(s, nowMs, firstVenueListing(network, s) as OrderVenue | undefined);
        if (q) prices[s] = px(s, q);
        for (const v of ORDER_VENUES) { const qv = book.forReduce(s, nowMs, v); if (qv) pricesByVenue[v][s] = px(s, qv); }
      }
      market?.watch?.(masterId);
      const md = market ? market.state.view(masterId, symbols, nowMs, prices) : {};
      return {
        ...b, ...md, prices, pricesByVenue,
        refuseNewRisk: (venue: AgentVenue, symbol: string, usedPx?: number) => {
          if (venue !== "hl-tradexyz" && venue !== "arcus") return `no_price_source ${symbol} ${venue}`;
          let q: Quote | null;
          if (book.check) { const v = book.check(symbol, nowMs, venue); if (!v.ok) return v.reason; q = v.quote; }
          else { q = book.forNewRisk(symbol, nowMs, venue); if (!q) return `no_fresh_quote ${symbol}`; }
          // FS-1: the price the rule decided on must be this gate's fresh quote for this venue, never another venue's
          // or an older one (R1). A rule that priced nothing for this market is judged on the gate alone.
          if (usedPx !== undefined && px(symbol, q) !== usedPx) return `price_not_venue_quote ${symbol} ${venue}`;
          return null;
        },
      };
    },
  };
}
