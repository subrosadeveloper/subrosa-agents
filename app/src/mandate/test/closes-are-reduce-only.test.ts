// R6: every close a template emits is reduceOnly: true, and it buys back a short (never opens new risk).
import { describe, expect, test } from "bun:test";
import { rng } from "../../../../sdk/src/rng";
import type { Intent } from "../../../../sdk/src/policy";
import { parseMandate } from "../parse";
import { compile, propose, type RuleState } from "../rules";
import { MIN, et, view } from "./helpers";

describe("R6 closes-are-reduce-only", () => {
  test("over 300 random paths, every close of every template is reduce-only and sized to the open hedge", () => {
    for (let path = 0; path < 300; path++) {
      const r = rng(`closes-${path}`);
      const t0 = et("2026-11-09", 0);
      const mandates = [
        parseMandate("weekend-hedge", { hedgeRatio: 0.25 + r() * 0.75, index: r() < 0.5 ? "SPX" : "NDX", venue: r() < 0.5 ? "arcus" : "hl-tradexyz" }, t0),
        parseMandate("protect", { dropPct: 3 + Math.floor(r() * 20), stocks: ["NVDA", "TSLA"] }, t0),
      ];
      const rules = mandates.flatMap(compile);
      let s: Record<string, RuleState> = {};
      const held: Record<string, number> = {};
      const px: Record<string, number> = { NVDA: 100, TSLA: 100 };
      const closes: Intent[] = [];
      for (let t = t0; t < t0 + 9 * 24 * 60 * MIN; t += 20 * MIN) {
        for (const k of Object.keys(px)) px[k] = Math.max(1, px[k] * (1 + (r() - 0.5) * 0.06));
        const exp = { NVDA: r() < 0.02 ? 0 : 5000, TSLA: 3000 };
        const out = propose(rules, view(t, { prices: { ...px }, stockExposureUsd: exp, positions: { ...held } }), s);
        s = out.state;
        for (const i of out.intents) {
          const before = held[i.market] ?? 0;
          if (i.side === "long") {
            // the only longs these templates emit are closes of a short
            expect(i.reduceOnly).toBe(true);
            expect(before).toBeLessThan(0);
            expect(i.notionalUsd).toBeCloseTo(-before, 6);
            closes.push(i);
          } else expect(i.reduceOnly).toBe(false);
          held[i.market] = before + (i.side === "long" ? 1 : -1) * i.notionalUsd;
        }
      }
      expect(closes.length).toBeGreaterThan(0);
    }
  });
});
