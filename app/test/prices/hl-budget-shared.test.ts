// P-H-04 (port review r1): the price feed and the market data draw from the same per-IP Hyperliquid budget as the
// venue adapters. Each info read takes its weight at read priority (metaAndAssetCtxs and candleSnapshot weigh 20), a
// 429 pauses the shared bucket, and a close waiting on the bucket is served before any feed read, so the worst minute
// stays under the 1200 weight limit and closes keep priority.
import { describe, expect, test } from "bun:test";
import { createPriceFeed, feedBudget } from "../../src/prices";
import { makePacer } from "../../src/prices/http";
import { MarketData } from "../../src/prices/market";
import { HL_BUDGET_BURST, HL_BUDGET_PER_MIN, HL_IP_WEIGHT_PER_MIN, HlBudget, PRIO_CLOSE, sharedHlBudget } from "../../src/venues/hyperliquid/budget";
import { hlConfig } from "../../src/venues/hyperliquid/config";
import { FIX, REC_MS, SYMBOLS, fixtureFetch } from "./fixtures";

/** A budget on a fake clock that records every weight it hands out, with the time. */
function fakeBudget() {
  let t = 0;
  const spent: { at: number; w: number }[] = [];
  const b = new HlBudget({ now: () => t, sleep: async (ms) => { t += ms; } });
  const orig = b.acquire.bind(b);
  b.acquire = (w, prio, key, sig) => orig(w, prio, key, sig).then(() => { spent.push({ at: t, w }); });
  return { b, spent, now: () => t };
}

describe("feed reads share the Hyperliquid IP budget", () => {
  test("the enclave feed uses the adapters' own shared budget for each network", () => {
    for (const net of ["mainnet", "testnet"] as const) expect(feedBudget(net)).toBe(sharedHlBudget(hlConfig(net, "xyz").api));
  });

  test("every metaAndAssetCtxs round takes 20 weight from the budget", async () => {
    const { b, spent } = fakeBudget();
    const fx = fixtureFetch();
    const feed = createPriceFeed({ network: "mainnet", symbols: SYMBOLS, fetch: fx.fetch, sleep: async () => {}, paceMs: 0, hlBudget: b }, () => REC_MS);
    for (let i = 0; i < 3; i++) await feed.pollOnce();
    expect(fx.calls()).toBe(3);
    expect(spent.map((s) => s.w)).toEqual([20, 20, 20]);
  });

  test("a candle round takes 20 weight per symbol from the budget", async () => {
    const { b, spent } = fakeBudget();
    const candles = async () => Response.json([{ t: REC_MS - 86_400_000, h: "101" }]);
    const md = new MarketData({ network: "mainnet", symbols: SYMBOLS, hlUrl: "https://api.hyperliquid.xyz" }, makePacer({ fetch: candles as unknown as typeof fetch, paceMs: 0, sleep: async () => {}, hl: { budget: b, key: "market" } }));
    await md.refreshHighs(REC_MS).catch(() => {});
    expect(spent.length).toBe(SYMBOLS.length);
    expect(spent.every((s) => s.w === 20)).toBe(true);
  });

  test("a close waiting on an empty bucket goes before a feed read; any 60 s window stays under 1200", async () => {
    const { b, spent } = fakeBudget();
    await b.acquire(HL_BUDGET_BURST, PRIO_CLOSE, "drain"); // bucket empty at t=0
    const order: string[] = [];
    const pacer = makePacer({ fetch: (async () => { order.push("feed"); return Response.json(FIX.hl); }) as unknown as typeof fetch, paceMs: 0, sleep: async () => {}, budgetMs: 600_000, hl: { budget: b, key: "prices" } });
    const reads = Array.from({ length: 60 }, () => pacer.call("https://api.hyperliquid.xyz/info", { method: "POST", body: JSON.stringify({ type: "metaAndAssetCtxs", dex: "xyz" }) }));
    const close = b.acquire(1, PRIO_CLOSE, "0xmaster").then(() => order.push("close"));
    await Promise.all([...reads, close]);
    expect(order[0]).toBe("close");
    for (const s of spent) {
      const win = spent.filter((x) => x.at >= s.at && x.at < s.at + 60_000).reduce((a, x) => a + x.w, 0);
      expect(win).toBeLessThanOrEqual(HL_BUDGET_PER_MIN + HL_BUDGET_BURST);
    }
    expect(HL_BUDGET_PER_MIN + HL_BUDGET_BURST).toBeLessThan(HL_IP_WEIGHT_PER_MIN);
  });

  test("a 429 on a feed read pauses the shared bucket", async () => {
    const { b } = fakeBudget();
    let n = 0;
    const pacer = makePacer({ fetch: (async () => (n++ === 0 ? new Response("", { status: 429 }) : Response.json(FIX.hl))) as unknown as typeof fetch, paceMs: 0, sleep: async () => {}, hl: { budget: b, key: "prices" } });
    let paused = 0;
    const orig = b.penalize.bind(b);
    b.penalize = (ms) => { paused = ms; orig(ms); };
    await pacer.call("https://api.hyperliquid.xyz/info", { method: "POST", body: JSON.stringify({ type: "metaAndAssetCtxs", dex: "xyz" }) });
    expect(paused).toBeGreaterThan(0);
  });
});
