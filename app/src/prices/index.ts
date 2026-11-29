// Price feed (todo 19). The switch is PRICES_FEED, not an ENCLAVE_* key, so the enclave config schema is unchanged.
// `enclaveFeeds` is what the enclave entry point attaches to the runner.
import { brand } from "../../../sdk/src/brands/active";
import { HL_VENUE_DEX } from "../../../sdk/src/policy";
import type { Feeds } from "../enclave/runner";
import type { ReplayLog } from "../enclave/replay";
import { isAllowedMarket, VENUE_MARKETS, type Network } from "../mandate/markets";
import { priceFeeds, replaySink, startPriceFeed } from "./feed";
import { HL_URL } from "./sources";
import { makePacer } from "./http";
import { sharedHlBudget, type HlBudget } from "../venues/hyperliquid/budget";
import { hlConfig } from "../venues/hyperliquid/config";
import { MarketData, marketSink, startMarketData } from "./market";

export * from "./types";
export { QuoteBook, VENUE_SOURCE, ORDER_VENUES } from "./book";
export { MarketData, MarketState, marketFromLog, marketSink, startMarketData, MARKET_LOG_ID } from "./market";
export { createPriceFeed, startPriceFeed, priceFeeds, replaySink, bookFromLog, FEED_LOG_ID } from "./feed";

/** P-H-04: the price feed and the market data draw from the same per-IP Hyperliquid budget as the venue adapters (the
 *  adapters' API host), at read priority: the worst minute stays under the 1200 weight limit and closes go first. */
export function feedBudget(network: Network): HlBudget {
  return sharedHlBudget(hlConfig(network, HL_VENUE_DEX["hl-tradexyz"]).api);
}

/** Row 67: every core perp the policy allow-list admits on this network (canonical "core:<coin>", plus XAU on PAXG). */
export function enclaveCoreSymbols(network: Network): string[] {
  return Object.keys(VENUE_MARKETS[network]["hl-core"]).filter(isAllowedMarket).sort();
}

/** PRICES_FEED=live starts the keyless feed (reads only). Anything else keeps the fail-closed default: no prices,
 *  so no new positions; closes still run. */
export function enclaveFeeds(env: Record<string, string | undefined>, network: Network, log: Pick<ReplayLog, "append">, clock: () => number): { feeds?: Feeds; stop(): void } {
  if (env.PRICES_FEED !== "live") return { stop() {} };
  const symbols = [...brand.policy.markets];
  const coreSymbols = enclaveCoreSymbols(network);
  const budget = feedBudget(network);
  const f = startPriceFeed({ network, symbols, sink: replaySink(log), hl: { url: HL_URL[network], dex: HL_VENUE_DEX["hl-tradexyz"] },
    hlCore: { url: HL_URL[network], symbols: coreSymbols }, pollMs: Number(env.PRICES_POLL_MS ?? 15_000), hlBudget: budget }, clock);
  // board line 79: 20-day highs of the HIP-3 perps; holdings are the master's own Hyperliquid positions (runner)
  const md = new MarketData({ network, symbols, hlUrl: HL_URL[network], sink: marketSink(log) }, makePacer({ hl: { budget, key: "market" } }));
  const m = startMarketData(md, clock);
  return { feeds: priceFeeds(f.book, network, [...new Set([...symbols, ...coreSymbols])], undefined, md), stop() { f.stop(); m.stop(); } };
}
