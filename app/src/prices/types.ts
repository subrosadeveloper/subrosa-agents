// Price feed types (todo 19). Every quote carries the instrument it was read from (xyz:SP500 is the S&P 500 index,
// xyz:NVDA the NVDA perp). Only quotes of the same instrument are ever compared. W1 has one keyless source, the
// Hyperliquid info API; Elysium has no on-chain price today (D45), so no chain source exists here.
import type { Network } from "../mandate/markets";
import type { HlBudget } from "../venues/hyperliquid/budget";

export type PriceSource = "hl" | "hl-core";
/** Order venues the feed prices: the trade.xyz dex and the HyperCore core perps (row 67, Overview O:131 "HyperCore
 *  perps"). Kinetiq has no feed yet, so its new risk is refused. */
export type OrderVenue = "hl-tradexyz" | "hl-core";

export interface Quote {
  symbol: string; px: number; tsMs: number; source: PriceSource;
  /** The underlying actually priced (NVDA, SP500, SPY, XYZ100, QQQ). Defaults to the symbol. */
  instrument?: string;
  /** False when the source says its market is closed or delisted: reduce only. */
  open?: boolean;
  /** P-H-03: the HIP-3 market is listed but has no book (deployer-halted): never open or fresh, closes wait on it. */
  halted?: boolean;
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
  /** R1: the newest quote a new position may use. */
  maxAgeMs: number;
  /** R2 */
  maxSpreadBps: number;
  /** R5 */
  maxJumpPct: number;
  /** R5 recovery (RC14): this many consecutive agreeing quotes from one source let a jump stand when no fresh
   *  other source disagrees (an instrument only one source prices, a split while another source is closed). */
  jumpConfirmQuotes: number;
  maxSkewMs: number;
}

export const DEFAULT_LIMITS: Limits = { maxAgeMs: 60_000, maxSpreadBps: 150, maxJumpPct: 20, jumpConfirmQuotes: 3, maxSkewMs: 5_000 };

export interface PriceConfig {
  network: Network;
  /** Canonical symbols to track (policy names: SPX, NDX, NVDA, ...). */
  symbols: string[];
  limits?: Partial<Limits>;
  /** Poll spacing for Hyperliquid (one call per round). */
  pollMs?: number;
  /** Minimum gap between any two calls to one host (hyperliquid skill: about 250 ms). */
  paceMs?: number;
  /** RC15: per-attempt fetch timeout (default 5 s) and per-call retry budget (default 20 s, below maxAgeMs). */
  timeoutMs?: number; budgetMs?: number;
  hl?: { url: string; dex: string } | false;
  /** Row 67: the core-perp source (metaAndAssetCtxs with no dex). Unset or false: no core reader (tools and tests). */
  hlCore?: { url: string; symbols: string[] } | false;
  /** P-H-04: the process-wide Hyperliquid budget the venue adapters draw from; info reads take their weight from it at
   *  read priority, so closes keep priority and the IP stays under its limit. Unset: paced only (tests, tools). */
  hlBudget?: HlBudget;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** R6: receives every batch of accepted quotes (the enclave points this at the replay log). */
  sink?: (quotes: Quote[], nowMs: number) => Promise<void> | void;
}
