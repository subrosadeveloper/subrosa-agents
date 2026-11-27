// Which perp venue lists which canonical market. W1 trades Hyperliquid perps and HIP-3 markets (trade.xyz) through the
// Hyperliquid API from the enclave (D46). The market list comes from the brand config; the mapping mirrors the app's
// mandate/markets.ts. trade.xyz lists the indexes and the stocks below on mainnet (docs/research/elysium-facts.md 9.3).
import { brand } from "./sdk";

export type Network = "mainnet" | "testnet";
// The sdk's Hyperliquid venue ids (sdk/src/policy.ts HL_VENUES): core perps, trade.xyz (dex "xyz") and Markets by
// Kinetiq (dex "mkts"). One agent key covers all three, so the Agents page shows one Hyperliquid card for any of them.
export type PerpVenue = "hl-core" | "hl-tradexyz" | "hl-kinetiq";
export const PERP_VENUES: readonly PerpVenue[] = ["hl-tradexyz", "hl-core", "hl-kinetiq"];
export const VENUE_LABEL: Record<PerpVenue, string> = {
  "hl-tradexyz": "Hyperliquid (trade.xyz)", "hl-core": "Hyperliquid", "hl-kinetiq": "Hyperliquid (Markets by Kinetiq)",
};

const INDEXES = ["SPX", "NDX"];
const STOCKS = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];

// The index and stock perps are trade.xyz markets; core and Kinetiq lists are not checked for them, so they list none.
const HL_MAINNET: Record<PerpVenue, Set<string>> = { "hl-tradexyz": new Set([...INDEXES, ...STOCKS]), "hl-core": new Set(), "hl-kinetiq": new Set() };
const HL_TESTNET: Record<PerpVenue, Set<string>> = { "hl-tradexyz": new Set(["NDX", ...STOCKS]), "hl-core": new Set(), "hl-kinetiq": new Set() }; // the testnet dex lists no S&P 500 perp

/** Markets of a kind, in the brand config's order. */
const fromBrand = (names: string[]): string[] => (brand.policy.markets as readonly string[]).filter((m) => names.includes(m));
export const indexMarkets = (): string[] => fromBrand(INDEXES);
export const stockMarkets = (): string[] => fromBrand(STOCKS);

export function lists(network: Network, venue: PerpVenue, market: string): boolean {
  if (!(brand.policy.markets as readonly string[]).includes(market)) return false;
  if (!PERP_VENUES.includes(venue)) return false;
  return (network === "mainnet" ? HL_MAINNET : HL_TESTNET)[venue].has(market);
}

export function venuesFor(network: Network, market: string): PerpVenue[] {
  return PERP_VENUES.filter((v) => lists(network, v, market));
}

/** null when the market can be traded on the venue, otherwise a plain sentence for the user. */
export function refusal(network: Network, venue: PerpVenue, market: string): string | null {
  if (lists(network, venue, market)) return null;
  if (network === "testnet" && venue === "hl-tradexyz" && market === "SPX") {
    return "Hyperliquid testnet has no S&P 500 hedge. Pick Nasdaq 100.";
  }
  return `${market} is not listed on ${VENUE_LABEL[venue] ?? "this venue"}. Pick another market.`;
}

export const MARKET_LABEL: Record<string, string> = { SPX: "S&P 500 (SPX)", NDX: "Nasdaq 100 (NDX)" };
export const marketLabel = (m: string): string => MARKET_LABEL[m] ?? m;
