// R5: quiet dip never proposes more than the weekly limit in a week, never two pieces for one stock inside 30 min.
// Fuzz: 5,000 seeded random price paths (seeded rng from the sdk, so a failure replays).
import { describe, expect, test } from "bun:test";
import { nyTime } from "../../../../sdk/src/calendar";
import { rng } from "../../../../sdk/src/rng";
import { parseMandate } from "../parse";
import { PIECE_GAP_MS, PIECE_MAX_FRAC, PIECE_MIN_FRAC, compile, propose, type RuleState } from "../rules";
import { weekOf } from "../time";
import { MIN, et, view } from "./helpers";

const STOCKS = ["AAPL", "MSFT", "NVDA"];

describe("R5 quiet-dip.limit", () => {
  test("fuzz: 5,000 random paths respect the weekly limit and the 30-min gap", () => {
    const t0 = et("2026-11-09", 0);
    let pieces = 0, weeksHittingLimit = 0;
    for (let path = 0; path < 5000; path++) {
      const r = rng(`quiet-dip-${path}`);
      const limit = Math.round(50 + r() * 49_950);
      const m = parseMandate("quiet-dip", { watchlist: STOCKS, dipPct: 2 + Math.floor(r() * 29), weeklyLimitUsd: limit, venue: r() < 0.5 ? "hl-tradexyz" : "hl-tradexyz" }, t0);
      const rules = compile(m);
      let s: Record<string, RuleState> = {};
      const price: Record<string, number> = { AAPL: 100, MSFT: 100, NVDA: 100 };
      const spent: Record<string, number> = {};
      const last: Record<string, number> = {};
      let reported = 0; // what the executor reports filled: lags and under-fills, as a real venue might
      let t = t0;
      const ticks = 40 + Math.floor(r() * 80);
      for (let k = 0; k < ticks; k++) {
        t += Math.floor(1 + r() * 240) * MIN; // 1 min to 4 h, so paths cross week boundaries
        for (const s0 of STOCKS) price[s0] = Math.max(1, price[s0] * (1 + (r() - 0.55) * 0.08));
        const highs = Object.fromEntries(STOCKS.map((x) => [x, 100]));
        const wk = weekOf(nyTime(t).date);
        const out = propose(rules, view(t, { prices: { ...price }, highs20d: highs, weekSpentUsd: reported }), s);
        s = out.state;
        for (const i of out.intents) {
          expect(i.side).toBe("long");
          expect(i.reduceOnly).toBe(false);
          expect(i.notionalUsd).toBeLessThanOrEqual(limit * PIECE_MAX_FRAC + 1e-9);
          if (last[i.market] !== undefined) expect(t - last[i.market]).toBeGreaterThanOrEqual(PIECE_GAP_MS);
          last[i.market] = t;
          pieces++;
          spent[wk] = (spent[wk] ?? 0) + i.notionalUsd;
          expect(spent[wk]).toBeLessThanOrEqual(limit + 1e-6);
          if (r() < 0.7) reported = Math.min(spent[wk], reported + i.notionalUsd * r());
        }
        if (Object.keys(spent).length && !(wk in spent)) reported = 0;
      }
      weeksHittingLimit += Object.values(spent).filter((x) => x >= limit * (1 - PIECE_MIN_FRAC)).length;
    }
    expect(pieces).toBeGreaterThan(50_000);
    expect(weeksHittingLimit).toBeGreaterThan(100); // the cap is actually reached, not just never approached
  }, 60_000); // 5,000 paths: the 5 s default flakes on a loaded machine

  test("pieces stop once the week is spent and restart on Monday 00:00 ET", () => {
    const m = parseMandate("quiet-dip", { watchlist: ["AAPL"], dipPct: 5, weeklyLimitUsd: 1000, venue: "hl-tradexyz" }, 0);
    const rules = compile(m);
    let s: Record<string, RuleState> = {};
    let t = et("2026-11-09", 9, 30);
    let total = 0;
    while (t < et("2026-11-15", 23, 59)) {
      const r = propose(rules, view(t, { prices: { AAPL: 90 }, highs20d: { AAPL: 100 } }), s);
      s = r.state;
      total += r.intents.reduce((a, i) => a + i.notionalUsd, 0);
      t += 30 * MIN;
    }
    expect(total).toBeCloseTo(1000, 6);
    const mon = propose(rules, view(et("2026-11-16", 0), { prices: { AAPL: 90 }, highs20d: { AAPL: 100 } }), s);
    expect(mon.intents).toMatchObject([{ market: "AAPL", notionalUsd: 50 }]);
  });

  test("reported spend above what the rule proposed still caps it; a tail below 1% is not bought", () => {
    const m = parseMandate("quiet-dip", { watchlist: ["AAPL"], dipPct: 5, weeklyLimitUsd: 1000, venue: "hl-tradexyz" }, 0);
    const [rule] = compile(m);
    const at = et("2026-11-10", 10);
    expect(propose([rule], view(at, { prices: { AAPL: 90 }, highs20d: { AAPL: 100 }, weekSpentUsd: 980 }), {}).intents).toMatchObject([{ notionalUsd: 20 }]);
    expect(propose([rule], view(at, { prices: { AAPL: 90 }, highs20d: { AAPL: 100 }, weekSpentUsd: 1000 - 1000 * PIECE_MIN_FRAC + 0.01 }), {}).intents).toEqual([]);
  });

  test("triggers at exactly the dip threshold, not above it", () => {
    const [rule] = compile(parseMandate("quiet-dip", { watchlist: ["AAPL"], dipPct: 10, weeklyLimitUsd: 1000, venue: "hl-tradexyz" }, 0));
    const at = et("2026-11-10", 10);
    expect(propose([rule], view(at, { prices: { AAPL: 90.01 }, highs20d: { AAPL: 100 } }), {}).intents).toEqual([]);
    expect(propose([rule], view(at, { prices: { AAPL: 90 }, highs20d: { AAPL: 100 } }), {}).intents.length).toBe(1);
  });
});
