// Price feed types (todo 19). Every quote carries the instrument it was read from: a stock is the same instrument on
// every source (NVDA), but an index is not (Hyperliquid xyz:SP500 is the S&P 500 index, Arcus SPY-USD and Chainlink
// RHSPY are the SPY ETF at about a tenth of the price). Only quotes of the same instrument are ever compared.
import type { Network } from "../mandate/markets";

export type PriceSource = "hl" | "arcus" | "chainlink";
export type OrderVenue = "hl-tradexyz" | "arcus";

export interface Quote {
  symbol: string; px: number; tsMs: number; source: PriceSource;
  /** The underlying actually priced (NVDA, SP500, SPY, XYZ100, QQQ). Defaults to the symbol. */
  instrument?: string;
  /** False when the source says its market is closed (Arcus outside RTH, Chainlink 24/5 on a weekend): reduce only. */
  open?: boolean;
}

export interface PriceBook {
  /** Best usable price for new risk, or null (=> new risk refused for that symbol). With `venue`, the quote of
   *  the venue the order goes to (R3). */
  forNewRisk(symbol: string, nowMs: number, venue?: OrderVenue): Quote | null;
  /** Price for closing / reduce-only sizing: may be older, never null while any source has ever answered. */
  forReduce(symbol: string, nowMs: number, venue?: OrderVenue): Quote | null;
  health(nowMs: number): Record<string, { fresh: boolean; sources: PriceSource[]; spreadBps: number | null }>;
}

export interface Limits {
  /** R1: perps (Hyperliquid, Arcus) during their session. */
  maxAgeMs: number;
  /** R1: Chainlink inside its session (measured in-hours max gap 5.9 h, docs/research/venues.md section 1). */
  chainlinkMaxAgeMs: number;
  /** R2 */
  maxSpreadBps: number;
  /** R5 */
  maxJumpPct: number;
  /** R5 recovery (RC14): this many consecutive agreeing quotes from one source let a jump stand when no fresh
   *  other source disagrees (an instrument only one source prices, a split while another source is closed). */
  jumpConfirmQuotes: number;
  maxSkewMs: number;
}

export const DEFAULT_LIMITS: Limits = { maxAgeMs: 60_000, chainlinkMaxAgeMs: 6 * 3_600_000, maxSpreadBps: 150, maxJumpPct: 20, jumpConfirmQuotes: 3, maxSkewMs: 5_000 };

export interface ChainlinkFeed { proxy: `0x${string}`; instrument: string; session: "24/5" | "24/7" }

export interface PriceConfig {
  network: Network;
  /** Canonical symbols to track (policy names: SPX, NDX, NVDA, ...). */
  symbols: string[];
  limits?: Partial<Limits>;
  /** Poll spacing for Hyperliquid and Arcus (one call each) and for Chainlink (one call per feed). */
  pollMs?: number; chainlinkPollMs?: number;
  /** Minimum gap between any two calls to one host (hyperliquid skill: about 250 ms). */
  paceMs?: number;
  /** RC15: per-attempt fetch timeout (default 5 s) and per-call retry budget (default 20 s, below maxAgeMs). */
  timeoutMs?: number; budgetMs?: number;
  hl?: { url: string; dex: string } | false;
  arcus?: { url: string } | false;
  chainlink?: { rpc: string; feeds: Record<string, ChainlinkFeed[]> } | false;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** R6: receives every batch of accepted quotes (the enclave points this at the replay log). */
  sink?: (quotes: Quote[], nowMs: number) => Promise<void> | void;
}
