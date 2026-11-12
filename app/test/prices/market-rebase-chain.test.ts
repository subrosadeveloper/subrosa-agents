// r3-r3_prices_feeds-01: the 20-day high is rebased through every multiplier change in the window, not only the
// latest one the token reports. A split followed within 20 days by a dividend change must keep the split adjustment.
import { describe, expect, test } from "bun:test";
import { DAY_MS, MarketState, type Candle } from "../../src/prices/market";

const E18 = 10n ** 18n;
const D0 = Date.UTC(2026, 0, 1);
const day = (n: number) => D0 + n * DAY_MS;
// days 80..99 at 200 (pre-split basis), days 100.. at 100 (post-split basis)
const candlesUpTo = (n: number): Candle[] => {
  const out: Candle[] = [];
  for (let d = 80; d <= n; d++) out.push({ t: day(d), T: day(d) + DAY_MS - 1, h: d < 100 ? 200 : 100 });
  return out;
};
const SPLIT = day(100) + 3_600_000; // inside day 100's candle (that candle is dropped)
const DIV = day(106) + 3_600_000;
const NEW = 2n * E18 + 2n * 10n ** 15n; // 2.002

function at(st: MarketState, n: number, ui: bigint, next: bigint, eff: number) {
  const now = day(n) + 12 * 3_600_000;
  st.apply({ k: "mult", symbol: "NVDA", ui: ui.toString(), next: next.toString(), effectiveAtMs: eff }, now);
  st.apply({ k: "candles", symbol: "NVDA", candles: candlesUpTo(n) }, now);
  return now;
}

describe("r3-r3_prices_feeds-01: high rebased through every multiplier change", () => {
  test("split, then a dividend scheduled and then effective within 20 days: the high stays post-split", () => {
    const st = new MarketState();
    at(st, 99, E18, 2n * E18, SPLIT); // read before the split: old = 1
    const t101 = at(st, 101, 2n * E18, 2n * E18, SPLIT);
    expect(st.high("NVDA", t101)).toBe(100);
    const t103 = at(st, 103, 2n * E18, NEW, DIV); // the dividend is scheduled: the split must not be forgotten
    expect(st.high("NVDA", t103)).toBe(100);
    const t107 = at(st, 107, NEW, NEW, DIV); // the dividend took effect
    const h = st.high("NVDA", t107)!;
    expect(h).toBeLessThan(100.01);
    expect(h).toBeGreaterThan(99.8);
    expect(st.rebasePx("NVDA", 200, day(99), t107)).toBeCloseTo(200 * 0.5 * (2 / 2.002), 9);
  });
  test("a scheduled change that is replaced before it takes effect is forgotten", () => {
    const st = new MarketState();
    at(st, 99, E18, 2n * E18, SPLIT);
    at(st, 101, 2n * E18, 3n * E18, day(110)); // a 3/2 change scheduled ...
    at(st, 102, 2n * E18, NEW, DIV); // ... then replaced by a dividend
    const t = at(st, 111, NEW, NEW, DIV);
    expect(st.rebase("NVDA", t).map((r) => r.effectiveAtMs)).toEqual([SPLIT, DIV]);
    expect(st.high("NVDA", t)).toBeLessThan(100.01);
  });
  test("a change first seen after it took effect, with no earlier read, still drops the candles before it", () => {
    const st = new MarketState();
    const t = at(st, 101, 2n * E18, 2n * E18, SPLIT);
    expect(st.high("NVDA", t)).toBe(100);
    const t2 = at(st, 103, 2n * E18, NEW, DIV);
    expect(st.high("NVDA", t2)).toBe(100); // the earlier change (old unknown) still drops pre-split candles
  });
});
