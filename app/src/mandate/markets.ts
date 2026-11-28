// Which venue lists which canonical market. trade.xyz verified live 2026-11-11 and again 2026-11-27 (meta dex xyz:
// SP500, XYZ100, NVDA, TSLA, AAPL, MSFT, AMZN, META, GOOGL, GOLD, SILVER, CL all listed). Markets by Kinetiq (dex
// mkts) lists only BVIV on 2026-11-27 and dex km has every market delisted, so neither maps a policy symbol yet; core
// perps are crypto and map none either. Those venues are in the union but no rule can open on them.
// Intents carry the canonical symbol (the policy allow-list speaks "SPX", "NVDA"); the venue adapter resolves the id.
import { brand } from "../../../sdk/src/brands/active";
import type { VenueId } from "../../../sdk/src/policy";

export type Network = "mainnet" | "testnet";
export type PerpVenue = "hl-core" | "hl-tradexyz" | "hl-kinetiq";
export type MarketKind = "index" | "stock" | "commodity";

export const KIND: Record<string, MarketKind> = {
  SPX: "index", NDX: "index",
  NVDA: "stock", TSLA: "stock", AAPL: "stock", MSFT: "stock", AMZN: "stock", META: "stock", GOOGL: "stock",
  XAU: "commodity", XAG: "commodity", CL: "commodity",
};

const HL_STOCKS = { NVDA: "xyz:NVDA", TSLA: "xyz:TSLA", AAPL: "xyz:AAPL", MSFT: "xyz:MSFT", AMZN: "xyz:AMZN", META: "xyz:META", GOOGL: "xyz:GOOGL" };
export const VENUE_MARKETS: Record<Network, Record<PerpVenue, Record<string, string>>> = {
  // trade.xyz dex "xyz", deployer 0x88806a71d74ad0a510b350545c9ae490912f0888: xyz:SP500 (S&P 500), xyz:XYZ100 (Nasdaq 100)
  mainnet: { "hl-tradexyz": { SPX: "xyz:SP500", NDX: "xyz:XYZ100", ...HL_STOCKS }, "hl-kinetiq": {}, "hl-core": {} },
  // testnet dex "xyz" (deployer 0x7770132f86dd4002d018edd7d348f4a0e4340777) lists XYZ100 but no SP500
  testnet: { "hl-tradexyz": { NDX: "xyz:XYZ100", ...HL_STOCKS }, "hl-kinetiq": {}, "hl-core": {} },
};

/** Venues tried in this order when a template does not name one (Protect). */
export const PERP_PREFERENCE: PerpVenue[] = ["hl-tradexyz", "hl-kinetiq", "hl-core"];

export const isAllowedMarket = (sym: string): boolean => brand.policy.markets.includes(sym);
export const isAllowedVenue = (v: VenueId): boolean => brand.policy.venues.includes(v);

export function venueMarketId(network: Network, venue: PerpVenue, sym: string): string | undefined {
  return VENUE_MARKETS[network][venue][sym];
}

export function firstVenueListing(network: Network, sym: string): PerpVenue | undefined {
  return PERP_PREFERENCE.find((v) => isAllowedVenue(v) && venueMarketId(network, v, sym) !== undefined);
}

/** Maintenance margin fraction used on template intents. Conservative: above every venue's real 1/(2 x maxLeverage). */
export const TEMPLATE_MMF = 0.05;

/** The master's own HIP-3 stock-perp exposure, per canonical stock: the long notional it holds across the HL venues,
 *  from the runner's position reads (posKey `${venue}|${symbol}`). Shorts (including a hedge's own) count as none.
 *  W1 holdings come only from here; the user's HyperCore spot is W2. */
/** P-H-01 (port review r1): with `read` (the network and the venues this tick read), every stock a read venue lists
 *  gets an explicit 0 when nothing is held there, so a rule can tell "read and none held" from "not read". A venue in
 *  `unread` gets no entry (unknown, never zero). */
export function heldStockExposure(positions: Record<string, number>, unread: readonly string[] = [], read?: { network: Network; venues: readonly string[] }): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of read?.venues ?? []) {
    if (unread.includes(v)) continue;
    for (const sym of Object.keys(VENUE_MARKETS[read!.network][v as PerpVenue] ?? {})) if (KIND[sym] === "stock") out[sym] ??= 0;
  }
  for (const [k, usd] of Object.entries(positions)) {
    // a venue not read this tick: its holdings are unknown, so its stale book counts for nothing here (never as zero:
    // the rules see the venue in MarketView.stale)
    if (k.includes("|") && unread.includes(k.slice(0, k.indexOf("|")))) continue;
    const sym = k.includes("|") ? k.slice(k.indexOf("|") + 1) : k;
    if (KIND[sym] !== "stock" || !(usd > 0) || !Number.isFinite(usd)) continue;
    out[sym] = Math.round(((out[sym] ?? 0) + usd) * 100) / 100;
  }
  return out;
}
