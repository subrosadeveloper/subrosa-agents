// R9: USD → size by the market's step and tick from GET /v1/markets; rounds down; size 0 → size_zero.
import { describe, expect, test } from "bun:test";
import { formatUnits, priceToTicks, usdToQuantums } from "../../../src/venues/arcus";
import { MARKETS, adapter, mockFetch, order } from "./helpers";

function rng(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31); }

describe("R9 sizing", () => {
  test("fuzz: q·step·px never exceeds usd, and one more step would", () => {
    const r = rng(42);
    for (let i = 0; i < 5000; i++) {
      const m = MARKETS[Math.floor(r() * MARKETS.length)];
      const usd = Math.round(r() * 2_500 * 100) / 100;
      const px = (Math.floor(r() * 1_000_000) + 1) / 100;
      const q = usdToQuantums(usd, px, m.stepSize);
      const step = Number(m.stepSize);
      expect(q >= 0n).toBe(true);
      expect(Number(q) * step * px).toBeLessThanOrEqual(usd * (1 + 1e-12) + 1e-9);
      expect((Number(q) + 1) * step * px).toBeGreaterThan(usd * (1 - 1e-9));
    }
  });
  test("exact cases and size_zero", async () => {
    expect(usdToQuantums(100, "754.59", "0.0000001")).toBe(1325222n); // floor(100/754.59/1e-7)
    expect(formatUnits(1325222n, "0.0000001")).toBe("0.1325222");
    expect(usdToQuantums(0, "1", "1")).toBe(0n);
    expect(usdToQuantums(5, "100", "1")).toBe(0n);
    const { f, calls } = mockFetch();
    expect(await adapter(f).place(order({ market: "BTC-USD", usd: 0.0000001, limitPx: 70000 }))).toEqual({ ok: false, code: "size_zero", raw: null });
    expect(calls.some((c) => c.url.includes("placeOrder"))).toBe(false);
  });
  test("prices snap to the tier tick (buys down, sells up) and sign against the top-level tickSize", () => {
    const m = { tickSize: "0.01", tickTiers: [{ upToPrice: "5000", tick: "0.01" }, { upToPrice: "10000", tick: "0.02" }, { tick: "0.5" }] };
    expect(priceToTicks(m, 700.123, "buy")).toBe(70012n);
    expect(priceToTicks(m, 700.123, "sell")).toBe(70013n);
    expect(priceToTicks(m, 6000.03, "buy")).toBe(600002n);
    expect(priceToTicks(m, 6000.03, "sell")).toBe(600004n);
    expect(priceToTicks(m, 20000.3, "buy")).toBe(2000000n);
  });
  test("the body's decimal strings agree with the signed integers", async () => {
    const { f, calls } = mockFetch();
    await adapter(f).place(order({ usd: 100, limitPx: 754.59 }));
    const b = JSON.parse(calls.find((c) => c.url.includes("placeOrder"))!.body!);
    expect(b.price).toBe("754.59"); expect(b.quantity).toBe("0.1325222"); expect(b.marketId).toBe(23);
  });
  test("min notional applies to opens only; reduce-only is exempt", async () => {
    const { f } = mockFetch();
    expect((await adapter(f).place(order({ usd: 4 }))).ok).toBe(false);
    expect((await adapter(f).place(order({ usd: 4, reduceOnly: true, side: "sell" }))).ok).toBe(true);
  });
});
