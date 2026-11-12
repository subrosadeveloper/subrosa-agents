// Which venue lists which canonical market. Verified live on 2026-11-11 (docs: chain-facts, "Mandate markets").
// Intents carry the canonical symbol (the policy allow-list speaks "SPX", "NVDA"); the venue adapter resolves the id.
import { brand } from "../../../sdk/src/brands/active";
import type { VenueId } from "../../../sdk/src/policy";

export type Network = "mainnet" | "testnet";
export type PerpVenue = "hl-tradexyz" | "arcus";
export type MarketKind = "index" | "stock" | "commodity";

export const KIND: Record<string, MarketKind> = {
  SPX: "index", NDX: "index",
  NVDA: "stock", TSLA: "stock", AAPL: "stock", MSFT: "stock", AMZN: "stock", META: "stock", GOOGL: "stock",
  XAU: "commodity", XAG: "commodity", CL: "commodity",
};

const HL_STOCKS = { NVDA: "xyz:NVDA", TSLA: "xyz:TSLA", AAPL: "xyz:AAPL", MSFT: "xyz:MSFT", AMZN: "xyz:AMZN", META: "xyz:META", GOOGL: "xyz:GOOGL" };
// Arcus lists no index perp; SPY-USD (23) and QQQ-USD (24) are ETF perps that track the S&P 500 and Nasdaq 100.
// The hedge is sized in USD notional, so the ETF's price scale does not matter.
const ARCUS = { SPX: "SPY-USD", NDX: "QQQ-USD", NVDA: "NVDA-USD", TSLA: "TSLA-USD", AAPL: "AAPL-USD", MSFT: "MSFT-USD", AMZN: "AMZN-USD", META: "META-USD", GOOGL: "GOOGL-USD" };

export const VENUE_MARKETS: Record<Network, Record<PerpVenue, Record<string, string>>> = {
  // trade.xyz dex "xyz", deployer 0x88806a71d74ad0a510b350545c9ae490912f0888: xyz:SP500 (S&P 500), xyz:XYZ100 (Nasdaq 100)
  mainnet: { "hl-tradexyz": { SPX: "xyz:SP500", NDX: "xyz:XYZ100", ...HL_STOCKS }, arcus: ARCUS },
  // testnet dex "xyz" (deployer 0x7770132f86dd4002d018edd7d348f4a0e4340777) lists XYZ100 but no SP500
  testnet: { "hl-tradexyz": { NDX: "xyz:XYZ100", ...HL_STOCKS }, arcus: ARCUS },
};

/** Venues tried in this order when a template does not name one (Protect). */
export const PERP_PREFERENCE: PerpVenue[] = ["hl-tradexyz", "arcus"];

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
