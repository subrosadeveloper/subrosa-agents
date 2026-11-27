// RC13 (r1-policy-04): positions are tracked per venue and market, never netted by symbol across venues.
import { describe, expect, it } from "bun:test";
import { brand } from "../src/brands/active";
import { dispose, type BookState, type Intent } from "../src/policy";
const posKey = (v: string, m: string) => `${v}|${m}`; // the documented BookState key

const RTH = Date.parse("2026-11-09T15:00:00Z");
const cfg = { ...brand.policy, venues: ["hl-tradexyz", "hl-kinetiq"] as Intent["venue"][], markets: ["NVDA", "SPX"], maxMarketUsd: 1_000, maxGrossUsd: 100_000, dayCapUsd: 100_000, maxOrderUsd: 100_000 };
const book = (positions: Record<string, number>): BookState => ({ equityUsd: 50_000, peakEquityUsd: 50_000, dayUsedUsd: 0, positions });
const intent = (o: Partial<Intent>): Intent => ({ venue: "hl-tradexyz", market: "NVDA", side: "long", notionalUsd: 400, leverage: 1, reduceOnly: false, maintMarginFrac: 0.02, ...o });
const split = { [posKey("hl-kinetiq", "NVDA")]: 500, [posKey("hl-tradexyz", "NVDA")]: -400 };

describe("RC13 positions per venue", () => {
  it("rc13: a reduce-only close of an HL short is allowed while Kinetiq's dex holds a larger long on the same symbol", () => {
    const d = dispose(intent({ reduceOnly: true, side: "long", notionalUsd: 400 }), book(split), cfg, RTH);
    expect(d.action).toBe("allow");
    expect(d.notionalUsd).toBe(400);
  });
  it("rc13: reduce-only is capped at the size held on the intent's own venue", () => {
    const d = dispose(intent({ venue: "hl-kinetiq", reduceOnly: true, side: "short", notionalUsd: 900 }), book(split), cfg, RTH);
    expect(d.notionalUsd).toBe(500);
  });
  it("rc13: the per-market cap counts |exposure| on every venue (900 held, cap 1000 leaves 100)", () => {
    const d = dispose(intent({ venue: "hl-kinetiq", side: "long", notionalUsd: 400 }), book(split), cfg, RTH);
    expect(d.notionalUsd).toBe(100);
  });
  it("rc13: a legacy bare-market book keeps its old meaning", () => {
    expect(dispose(intent({ reduceOnly: true, side: "short", notionalUsd: 50 }), book({ NVDA: 500 }), cfg, RTH).action).toBe("allow");
  });
});
