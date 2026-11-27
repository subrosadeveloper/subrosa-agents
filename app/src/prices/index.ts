// Price feed (todo 19). The switch is PRICES_FEED, not an ENCLAVE_* key, so the enclave config schema is unchanged.
// `enclaveFeeds` is what the enclave entry point attaches to the runner.
import { brand } from "../../../sdk/src/brands/active";
import { HL_VENUE_DEX } from "../../../sdk/src/policy";
import type { Feeds } from "../enclave/runner";
import type { ReplayLog } from "../enclave/replay";
import type { Network } from "../mandate/markets";
import { priceFeeds, replaySink, startPriceFeed } from "./feed";
import { HL_URL } from "./sources";
import { makePacer } from "./http";
import { MarketData, marketSink, startMarketData } from "./market";

export * from "./types";
export { QuoteBook, VENUE_SOURCE, ORDER_VENUES } from "./book";
export { MarketData, MarketState, marketFromLog, marketSink, startMarketData, MARKET_LOG_ID } from "./market";
export { createPriceFeed, startPriceFeed, priceFeeds, replaySink, bookFromLog, FEED_LOG_ID } from "./feed";

/** PRICES_FEED=live starts the keyless feed (reads only). Anything else keeps the fail-closed default: no prices,
 *  so no new positions; closes still run. */
export function enclaveFeeds(env: Record<string, string | undefined>, network: Network, log: Pick<ReplayLog, "append">, clock: () => number): { feeds?: Feeds; stop(): void } {
  if (env.PRICES_FEED !== "live") return { stop() {} };
  const symbols = [...brand.policy.markets];
  const f = startPriceFeed({ network, symbols, sink: replaySink(log), hl: { url: HL_URL[network], dex: HL_VENUE_DEX["hl-tradexyz"] }, pollMs: Number(env.PRICES_POLL_MS ?? 15_000) }, clock);
  // board line 79: 20-day highs of the HIP-3 perps; holdings are the master's own Hyperliquid positions (runner)
  const md = new MarketData({ network, symbols, hlUrl: HL_URL[network], sink: marketSink(log) }, makePacer({}));
  const m = startMarketData(md, clock);
  return { feeds: priceFeeds(f.book, network, symbols, undefined, md), stop() { f.stop(); m.stop(); } };
}
