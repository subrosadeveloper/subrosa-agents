// RC4 (r1-policy-01): unknown equity refuses new risk; reduce-only always passes.
import { describe, expect, it } from "bun:test";
import { brand } from "../src/brands/active";
import { dispose, type BookState, type Intent } from "../src/policy";

const RTH = Date.parse("2026-11-09T15:00:00Z");
const intent = (o: Partial<Intent>): Intent => ({ venue: brand.policy.venues[0], market: brand.policy.markets[0], side: "long", notionalUsd: 500, leverage: 1, reduceOnly: false, maintMarginFrac: 0.02, ...o });
const book = (o: Partial<BookState>): BookState => ({ equityUsd: 5_000, peakEquityUsd: 5_000, dayUsedUsd: 0, positions: {}, ...o });

describe("RC4 equity unknown", () => {
  it("rc4: new risk is rejected with equity_unknown", () => {
    const d = dispose(intent({}), book({ equityKnown: false }), brand.policy, RTH);
    expect(d.action).toBe("reject");
    expect(d.reasons).toContain("equity_unknown");
  });
  it("rc4: reduce-only passes with equity unknown", () => {
    const m = brand.policy.markets[0];
    const d = dispose(intent({ reduceOnly: true, side: "short" }), book({ equityKnown: false, positions: { [m]: 300 } }), brand.policy, RTH);
    expect(d.action).toBe("clip");
    expect(d.notionalUsd).toBe(300);
  });
});
