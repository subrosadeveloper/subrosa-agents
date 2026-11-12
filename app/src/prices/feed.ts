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
  const pacer = makePacer({ fetch: cfg.fetch, sleep: cfg.sleep, paceMs: cfg.paceMs });
  const src = resolveConfig(cfg);
  const chainlinkEvery = cfg.chainlinkPollMs ?? 60_000;
  let lastChainlink = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  async function pollOnce(): Promise<Quote[]> {
    const reads: Promise<Quote[]>[] = [];
    if (src.hl) reads.push(readHl(pacer, src.hl.url, src.hl.dex, cfg.network, cfg.symbols, clock));
    if (src.arcus) reads.push(readArcus(pacer, src.arcus.url, cfg.network, cfg.symbols, clock));
    if (src.chainlink && clock() - lastChainlink >= chainlinkEvery) {
      lastChainlink = clock();
      reads.push(readChainlink(pacer, src.chainlink.rpc, src.chainlink.feeds, cfg.symbols, clock));
    }
    const got = (await Promise.allSettled(reads)).flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    const now = clock();
    // a jump confirmed by another source's raw read in this round stands (peers); a dropped jump gets one retry
    // after the whole round is in
    const accepted: Quote[] = [], jumps: Quote[] = [];
    for (const q of got) { const r = book.ingest(q, now, { peers: got }); if (r.accepted) accepted.push(q); else if (r.reason === "jump") jumps.push(q); }
    for (const q of jumps) if (book.ingest(q, now, { peers: got }).accepted) accepted.push(q);
    if (accepted.length && cfg.sink) await cfg.sink(accepted, now);
    return accepted;
  }

  const loop = async () => {
    if (stopped) return;
    try { await pollOnce(); } catch { /* a failed round leaves the last quotes; they age out of new risk */ }
    if (!stopped) timer = setTimeout(loop, cfg.pollMs ?? 15_000);
  };
  return { book, pollOnce, stop() { stopped = true; if (timer) clearTimeout(timer); }, _loop: loop } as PriceFeed & { _loop: () => Promise<void> };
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
 *  `base` supplies what this feed does not (20-day highs, held Stock Token exposure). */
export function priceFeeds(book: PriceBook & { check?: QuoteBook["check"] }, network: PriceConfig["network"], symbols: string[], base?: Feeds): Feeds {
  return {
    async snapshot(masterId, nowMs): Promise<FeedSnapshot> {
      const b = base ? await base.snapshot(masterId, nowMs) : { prices: {}, highs20d: {}, stockExposureUsd: {} };
      const prices: Record<string, number> = {};
      for (const s of symbols) {
        const q = book.forReduce(s, nowMs, firstVenueListing(network, s) as OrderVenue | undefined);
        if (q) prices[s] = q.px;
      }
      return {
        ...b, prices,
        refuseNewRisk: (venue: AgentVenue, symbol: string) => {
          if (venue !== "hl-tradexyz" && venue !== "arcus") return `no_price_source ${symbol} ${venue}`;
          if (book.check) { const v = book.check(symbol, nowMs, venue); return v.ok ? null : v.reason; }
          return book.forNewRisk(symbol, nowMs, venue) ? null : `no_fresh_quote ${symbol}`;
        },
      };
    },
  };
}
