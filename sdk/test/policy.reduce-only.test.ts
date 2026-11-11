import { describe, it, expect } from "bun:test";
import { dispose, type Intent } from "../src/policy";
import { brand } from "../src/brands/active";
import { rng } from "../src/rng";

const T = {
  rth: "2026-11-09T15:00:00Z", pre: "2026-11-09T14:00:00Z", post: "2026-11-09T21:30:00Z", overnight: "2026-11-10T02:00:00Z",
  weekend: "2026-11-14T15:00:00Z", holiday: "2026-11-26T15:00:00Z",
} as const;

describe("reduce-only always passes, clipped to the held size", () => {
  for (const [name, t] of Object.entries(T)) {
    it(`regime ${name}, including after the drawdown stop trips`, () => {
      const r = rng(`ro-${name}`);
      for (let i = 0; i < 300; i++) {
        const held = (r() < 0.5 ? -1 : 1) * (1 + r() * 20_000);
        const market = brand.policy.markets[Math.floor(r() * brand.policy.markets.length)];
        const tripped = r() < 0.5;
        const equity = tripped ? 100 : 10_000;
        const ask = 1 + r() * 40_000;
        const intent: Intent = { venue: brand.policy.venues[0], market, side: held > 0 ? "short" : "long", notionalUsd: ask, leverage: 1, reduceOnly: true, maintMarginFrac: 0.02 };
        const d = dispose(intent, { equityUsd: equity, peakEquityUsd: tripped ? 10_000 : equity, dayUsedUsd: brand.policy.dayCapUsd * 2, positions: { [market]: held } }, brand.policy, Date.parse(t));
        expect(d.regime).toBe(name as any);
        expect(d.action).not.toBe("reject");
        expect(d.notionalUsd).toBeCloseTo(Math.min(ask, Math.abs(held)), 9);
        expect(d.notionalUsd).toBeLessThanOrEqual(Math.abs(held));
      }
    });
  }
});
