// Price feed (todo 19). The switch is PRICES_FEED, not an ENCLAVE_* key, so the enclave config schema is unchanged.
// `enclaveFeeds` is what the enclave entry point attaches to the runner.
import { brand } from "../../../sdk/src/brands/active";
import type { Feeds } from "../enclave/runner";
import type { ReplayLog } from "../enclave/replay";
import type { Network } from "../mandate/markets";
import { priceFeeds, replaySink, startPriceFeed } from "./feed";
import { HL_URL } from "./sources";

export * from "./types";
export { QuoteBook, VENUE_SOURCE } from "./book";
export { createPriceFeed, startPriceFeed, priceFeeds, replaySink, bookFromLog, FEED_LOG_ID } from "./feed";

/** PRICES_FEED=live starts the keyless feed (reads only). Anything else keeps the fail-closed default: no prices,
 *  so no new positions; closes still run. */
export function enclaveFeeds(env: Record<string, string | undefined>, network: Network, log: Pick<ReplayLog, "append">, clock: () => number): { feeds?: Feeds; stop(): void } {
  if (env.PRICES_FEED !== "live") return { stop() {} };
  const symbols = [...brand.policy.markets];
  const f = startPriceFeed({ network, symbols, sink: replaySink(log), hl: { url: HL_URL[network], dex: env.ENCLAVE_HL_DEX ?? "xyz" }, pollMs: Number(env.PRICES_POLL_MS ?? 15_000) }, clock);
  return { feeds: priceFeeds(f.book, network, symbols), stop: f.stop };
}
