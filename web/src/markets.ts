// Which perp venue lists which canonical market (D28). The market list comes from the brand config; the mapping mirrors
// the app's mandate/markets.ts, verified live 2026-11-11 (docs/research/chain-facts.md, "Mandate markets").
import { brand } from "./sdk";

export type Network = "mainnet" | "testnet";
export type PerpVenue = "hl-tradexyz" | "arcus";
export const PERP_VENUES: readonly PerpVenue[] = ["hl-tradexyz", "arcus"];
export const VENUE_LABEL: Record<PerpVenue, string> = { "hl-tradexyz": "Hyperliquid (trade.xyz)", arcus: "Arcus" };

const INDEXES = ["SPX", "NDX"];
const STOCKS = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];

const ARCUS = new Set([...INDEXES, ...STOCKS]); // Arcus: SPX = SPY-USD, NDX = QQQ-USD (ETF perps), stocks as NAME-USD
const HL_MAINNET = new Set([...INDEXES, ...STOCKS]);
const HL_TESTNET = new Set(["NDX", ...STOCKS]); // the testnet dex lists no S&P 500 perp

/** Markets of a kind, in the brand config's order. */
const fromBrand = (names: string[]): string[] => (brand.policy.markets as readonly string[]).filter((m) => names.includes(m));
export const indexMarkets = (): string[] => fromBrand(INDEXES);
export const stockMarkets = (): string[] => fromBrand(STOCKS);

export function lists(network: Network, venue: PerpVenue, market: string): boolean {
  if (!(brand.policy.markets as readonly string[]).includes(market)) return false;
  if (venue === "arcus") return ARCUS.has(market);
  return (network === "mainnet" ? HL_MAINNET : HL_TESTNET).has(market);
}

export function venuesFor(network: Network, market: string): PerpVenue[] {
  return PERP_VENUES.filter((v) => lists(network, v, market));
}

/** null when the market can be traded on the venue, otherwise a plain sentence for the user. */
export function refusal(network: Network, venue: PerpVenue, market: string): string | null {
  if (lists(network, venue, market)) return null;
  if (network === "testnet" && venue === "hl-tradexyz" && market === "SPX") {
    return "Hyperliquid testnet has no S&P 500 hedge. Pick Nasdaq 100, or choose Arcus.";
  }
  return `${market} is not listed on ${VENUE_LABEL[venue]}. Pick another market or venue.`;
}

export const MARKET_LABEL: Record<string, string> = { SPX: "S&P 500 (SPX)", NDX: "Nasdaq 100 (NDX)" };
export const marketLabel = (m: string): string => MARKET_LABEL[m] ?? m;
