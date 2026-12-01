// Which venue lists which canonical market. trade.xyz verified live 2026-11-11 and again 2026-11-27 (meta dex xyz:
// SP500, XYZ100, NVDA, TSLA, AAPL, MSFT, AMZN, META, GOOGL, GOLD, SILVER, CL all listed; 2026-11-29 GOLD, SILVER and CL
// mapped for XAU, XAG and CL on mainnet and testnet). Markets by Kinetiq (dex mkts) lists only BVIV on 2026-11-27 and
// dex km has every market delisted, so neither maps a policy symbol yet. Core perps (hl-core) map every live core perp
// in sdk/src/brands/hl-listings.ts as "core:<coin>" (a core coin can share a canonical name: core "SPX" is SPX6900, not
// the S&P 500), plus XAU on PAXG (one PAXG is one troy ounce of gold), so gold has a core and a HIP-3 leg.
// Intents carry the canonical symbol (the policy allow-list speaks "SPX", "NVDA"); the venue adapter resolves the id.
import { brand } from "../../../sdk/src/brands/active";
import type { Route, VenueId } from "../../../sdk/src/policy";
import { CORE_ASSETS, HIP3_DEXES } from "../../../sdk/src/brands/hl-listings";

export type Network = "mainnet" | "testnet";
export type PerpVenue = "hl-core" | "hl-tradexyz" | "hl-kinetiq";
export type MarketKind = "index" | "stock" | "commodity" | "crypto";

export const KIND: Record<string, MarketKind> = {
  SPX: "index", NDX: "index",
  NVDA: "stock", TSLA: "stock", AAPL: "stock", MSFT: "stock", AMZN: "stock", META: "stock", GOOGL: "stock",
  XAU: "commodity", XAG: "commodity", CL: "commodity",
  ...Object.fromEntries(Object.keys({ ...CORE_ASSETS.mainnet, ...CORE_ASSETS.testnet }).map((c) => [`core:${c}`, "crypto" as const])),
};

export const CORE_PREFIX = "core:";
/** Core coins that are not offered as their own core symbol (PAXG is the core leg of XAU). */
const CORE_AS_CANONICAL: Record<string, string> = { PAXG: "XAU" };
const coreMap = (net: Network): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const coin of Object.keys(CORE_ASSETS[net])) out[CORE_AS_CANONICAL[coin] ?? `${CORE_PREFIX}${coin}`] = coin;
  return out;
};

const HL_COMMODITIES = { XAU: "xyz:GOLD", XAG: "xyz:SILVER", CL: "xyz:CL" };
const HL_STOCKS = { NVDA: "xyz:NVDA", TSLA: "xyz:TSLA", AAPL: "xyz:AAPL", MSFT: "xyz:MSFT", AMZN: "xyz:AMZN", META: "xyz:META", GOOGL: "xyz:GOOGL" };
export const VENUE_MARKETS: Record<Network, Record<PerpVenue, Record<string, string>>> = {
  // trade.xyz dex "xyz", deployer 0x88806a71d74ad0a510b350545c9ae490912f0888: xyz:SP500 (S&P 500), xyz:XYZ100 (Nasdaq 100)
  mainnet: { "hl-tradexyz": { SPX: "xyz:SP500", NDX: "xyz:XYZ100", ...HL_STOCKS, ...HL_COMMODITIES }, "hl-kinetiq": {}, "hl-core": coreMap("mainnet") },
  // testnet dex "xyz" (deployer 0x7770132f86dd4002d018edd7d348f4a0e4340777) lists XYZ100 but no SP500
  testnet: { "hl-tradexyz": { NDX: "xyz:XYZ100", ...HL_STOCKS, ...HL_COMMODITIES }, "hl-kinetiq": {}, "hl-core": coreMap("testnet") },
};

/** Venues tried in this order when a template does not name one (Protect). */
export const PERP_PREFERENCE: PerpVenue[] = ["hl-tradexyz", "hl-kinetiq", "hl-core"];

/** The HIP-3 dex each HIP-3 venue trades (hl-core trades the core dex). */
const VENUE_DEX: Record<Exclude<PerpVenue, "hl-core">, string> = { "hl-tradexyz": "xyz", "hl-kinetiq": "mkts" };

/** The ids the policy allow-list checks: the Hyperliquid asset id the order signs, and the HIP-3 deployer. */
export function routeOf(network: Network, venue: PerpVenue, sym: string): Route | undefined {
  const coin = venueMarketId(network, venue, sym);
  if (coin === undefined) return undefined;
  if (venue === "hl-core") {
    const id = CORE_ASSETS[network][coin];
    return id === undefined ? undefined : { network, assetId: id };
  }
  const d = HIP3_DEXES[network][VENUE_DEX[venue]];
  const i = d?.coins[coin];
  return d && i !== undefined ? { network, assetId: 100_000 + d.dexIndex * 10_000 + i, deployer: d.deployer } : undefined;
}

/** A canonical symbol a mandate may name: a HIP-3 policy symbol, or a core perp listed on some network. */
export const isAllowedMarket = (sym: string): boolean =>
  brand.policy.markets.includes(sym) || (sym.startsWith(CORE_PREFIX) && (["mainnet", "testnet"] as const).some((n) => {
    const r = routeOf(n, "hl-core", sym);
    return r !== undefined && brand.policy.allow[n].coreAssetIds.includes(r.assetId);
  }));
export const isAllowedVenue = (v: VenueId): boolean => brand.policy.venues.includes(v);

export function venueMarketId(network: Network, venue: PerpVenue, sym: string): string | undefined {
  return VENUE_MARKETS[network][venue]?.[sym]; // elysium-spot has no perp listing: undefined, never a throw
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
