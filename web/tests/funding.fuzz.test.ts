import { describe, it, expect } from "vitest";
import { suggestAmounts } from "../src/funding";

function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }

describe("R6 suggestAmounts fuzz", () => {
  it("5,000 targets from 50 to 25,000", () => {
    const rand = lcg(42);
    for (let i = 0; i < 5000; i++) {
      const target = Math.round((50 + rand() * 24_950) * 100) / 100;
      const { amounts, delaysHours } = suggestAmounts(target, rand);
      expect(amounts.length).toBeGreaterThanOrEqual(2);
      expect(amounts.length).toBeLessThanOrEqual(5);
      expect(delaysHours).toHaveLength(amounts.length);
      const cents = amounts.map((a) => Math.round(a * 100));
      expect(cents.reduce((a, b) => a + b, 0)).toBe(Math.round(target * 100));
      for (const c of cents) { expect(c).toBeGreaterThan(0); expect((c / 100) % 10).not.toBe(0); expect((c / 100) % 25).not.toBe(0); }
      const s = [...cents].sort((a, b) => a - b);
      for (let k = 1; k < s.length; k++) expect(s[k]).toBeGreaterThan(s[k - 1] * 1.03);
      for (const d of delaysHours) { expect(d).toBeGreaterThanOrEqual(3); expect(d).toBeLessThanOrEqual(40); }
    }
  });
});
