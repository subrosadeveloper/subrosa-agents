import { describe, it, expect } from "bun:test";
import { dispose, type BookState, type Intent, type VenueId } from "../src/policy";
import { brand } from "../src/brands/active";
import { rng } from "../src/rng";

const venues: VenueId[] = ["hl-core", "hl-tradexyz", "hl-kinetiq", "elysium-spot"];
export function randomCase(r: () => number) {
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const markets = [...brand.policy.markets, "DOGE"];
  const positions: Record<string, number> = {};
  for (const m of markets) if (r() < 0.4) positions[m] = (r() - 0.5) * 20_000;
  const equity = r() * 60_000;
  const intent: Intent = { venue: pick(venues), market: pick(markets), side: r() < 0.5 ? "long" : "short", notionalUsd: r() * 6_000 - 100, leverage: r() * 8, reduceOnly: r() < 0.3, maintMarginFrac: r() * 0.1 };
  const book: BookState = { equityUsd: equity, peakEquityUsd: equity * (1 + r() * 0.5), dayUsedUsd: r() * 12_000, positions };
  const nowMs = Date.parse("2026-01-01T00:00:00Z") + Math.floor(r() * 365 * 86_400_000);
  return { intent, book, nowMs };
}

describe("policy gate replay", () => {
  it("the same (intent, book, config, nowMs) gives a byte-identical decision 1,000 times", () => {
    const r = rng("policy-replay");
    for (let i = 0; i < 1000; i++) {
      const { intent, book, nowMs } = randomCase(r);
      const before = JSON.stringify({ intent, book });
      const first = JSON.stringify(dispose(intent, book, brand.policy, nowMs));
      for (let k = 0; k < 3; k++) expect(JSON.stringify(dispose(structuredClone(intent), structuredClone(book), brand.policy, nowMs))).toBe(first);
      expect(JSON.stringify({ intent, book })).toBe(before); // inputs are never mutated
    }
  });
});
