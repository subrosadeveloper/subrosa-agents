// R6: USD -> size uses szDecimals from meta and rounds down; prices follow 5 significant figures and
// (6 - szDecimals) decimals; a size rounding to 0 returns {ok:false, code:"size_zero"}.
import { describe, expect, test } from "bun:test";
import { usdToSize, roundPx, floatToWire, HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { sigFigs } from "../../../src/venues/hyperliquid/sizing";
import { freshSigner, mockVenue, MASTER, CLOID } from "./helpers";

function rng(seed: number) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

describe("R6 sizing", () => {
  test("10,000 random usd/px pairs: rounds down, lot-aligned, valid ticks", () => {
    const r = rng(7);
    for (let i = 0; i < 10_000; i++) {
      const d = Math.floor(r() * 6); // szDecimals 0..5
      const px = roundPx(10 ** (r() * 8 - 3), d); // 0.001 .. 100000
      const usd = 10 ** (r() * 6 - 1); // 0.1 .. 100000
      const sz = usdToSize(usd, px, d);
      const lot = 10 ** -d;
      expect(sz).toBeGreaterThanOrEqual(0);
      expect(sz * px).toBeLessThanOrEqual(usd * (1 + 1e-9));
      expect((sz + lot) * px).toBeGreaterThan(usd * (1 - 1e-9));
      const s = floatToWire(sz, d);
      expect((s.split(".")[1] ?? "").length).toBeLessThanOrEqual(d);
      const p = floatToWire(px, 6 - d);
      if (!Number.isInteger(px)) {
        expect(sigFigs(p)).toBeLessThanOrEqual(5);
        expect((p.split(".")[1] ?? "").length).toBeLessThanOrEqual(6 - d);
      }
    }
  });
  test("known cases", () => {
    expect(usdToSize(100, 381.34, 3)).toBe(0.262);
    expect(usdToSize(0.3, 0.1, 1)).toBe(3);
    expect(usdToSize(1, 381.34, 3)).toBe(0.002);
    expect(usdToSize(0.1, 381.34, 3)).toBe(0);
    expect(roundPx(381.3456, 3)).toBe(381.35);
    expect(roundPx(123456.7, 0)).toBe(123460);
    expect(roundPx(123456, 0)).toBe(123456);
    expect(roundPx(0.0123456, 2)).toBe(0.0123);
    expect(floatToWire(100)).toBe("100");
    expect(floatToWire(0.0147)).toBe("0.0147");
    expect(floatToWire(1e-7)).toBe("0.0000001");
    expect(floatToWire(72127909.041, 3)).toBe("72127909.041");
  });
  test("size rounding to 0 returns size_zero and posts nothing", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    const r = await ad.place({ market: "TSLA", side: "buy", usd: 0.1, leverage: 1, reduceOnly: false, tif: "Ioc", clientId: CLOID });
    expect(r).toMatchObject({ ok: false, code: "size_zero" });
    expect(ad.posted).toHaveLength(0);
  });
  test("order wire uses szDecimals of the market from meta", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    const b = await ad.buildOrder({ market: "TSLA", side: "buy", usd: 100, leverage: 1, reduceOnly: false, tif: "Gtc", limitPx: 381.34, clientId: CLOID });
    expect(b.ok).toBe(true);
    const w = (b as any).action.orders[0];
    expect(w).toEqual({ a: 750001, b: true, p: "381.34", s: "0.262", r: false, t: { limit: { tif: "Gtc" } }, c: CLOID });
  });
});
