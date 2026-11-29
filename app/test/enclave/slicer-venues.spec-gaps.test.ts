// Backend §6: the slicer's venue is a weighted draw across the HyperCore and HIP-3 venues that list the market, with
// per-venue capacity; children sum to the parent to the cent, and the plan is reproducible from the seed.
import { describe, expect, test } from "bun:test";
import { brand } from "../../../sdk/src/brands/active";
import { childrenFor, venueLegs } from "../../src/enclave/engine";
import { engineConfig } from "../../src/enclave/main";
import type { Decision, Intent } from "../../../sdk/src/policy";

const cfg = engineConfig();
const intent = (o: Partial<Intent> = {}): Intent => ({ venue: "hl-tradexyz", market: "XAU", side: "long", notionalUsd: 2_000, leverage: 1, reduceOnly: false, maintMarginFrac: 0.05, ...o });
const allow = (usd: number): Decision => ({ action: "allow", notionalUsd: usd, leverage: 1, regime: "rth", reasons: [] });
const all = () => true;
const cents = (xs: { usd: number }[]) => xs.reduce((a, c) => a + Math.round(c.usd * 100), 0);

describe("spec gaps: weighted venue draw", () => {
  test("exec.venues names hl-core, hl-tradexyz and hl-kinetiq with weights and capacity", () => {
    const ids = brand.exec.venues.map((v) => v.id).sort();
    expect(ids).toEqual(["hl-core", "hl-kinetiq", "hl-tradexyz"]);
    for (const v of brand.exec.venues) { expect(v.weight).toBeGreaterThan(0); expect(v.maxUsd).toBeGreaterThan(0); }
    expect(cfg.venues).toEqual(brand.exec.venues);
  });

  test("a market listed on two venues draws across both; kinetiq (no listing) is left out", () => {
    const legs = venueLegs(allow(2_000), intent(), cfg, "mainnet", all)!;
    expect(legs.map((l) => l.id).sort()).toEqual(["hl-core", "hl-tradexyz"]);
    const seen = new Set<string>();
    for (let k = 0; k < 40; k++) {
      const usd = 1_000 + k * 37.37;
      const kids = childrenFor(allow(usd), intent(), cfg, `seed-${k}`, "0xAbC", 1_764_000_000_000 + k, legs);
      expect(cents(kids)).toBe(Math.round(usd * 100));
      for (const c of kids) seen.add(c.venue);
      // reproducible: same seed and inputs, same children
      expect(childrenFor(allow(usd), intent(), cfg, `seed-${k}`, "0xAbC", 1_764_000_000_000 + k, legs)).toEqual(kids);
    }
    expect([...seen].sort()).toEqual(["hl-core", "hl-tradexyz"]);
  });

  test("per-venue capacity is respected", () => {
    const small = { ...cfg, venues: [{ id: "hl-tradexyz" as const, weight: 1, maxUsd: 600 }, { id: "hl-core" as const, weight: 1, maxUsd: 1_500 }] };
    const legs = venueLegs(allow(2_000), intent(), small, "mainnet", all)!;
    const kids = childrenFor(allow(2_000), intent(), small, "s", "0xabc", 0, legs);
    const by = (v: string) => cents(kids.filter((c) => c.venue === v));
    expect(by("hl-tradexyz")).toBeLessThanOrEqual(60_000);
    expect(by("hl-core")).toBeLessThanOrEqual(150_000);
    expect(cents(kids)).toBe(200_000);
    // not enough capacity: stays on the intent's venue
    expect(venueLegs(allow(5_000), intent(), small, "mainnet", all)).toBeUndefined();
  });

  test("closes, single-venue markets and unusable venues stay on the intent's venue", () => {
    expect(venueLegs(allow(500), intent({ reduceOnly: true }), cfg, "mainnet", all)).toBeUndefined();
    expect(venueLegs(allow(500), intent({ market: "NVDA" }), cfg, "mainnet", all)).toBeUndefined();
    expect(venueLegs(allow(500), intent(), cfg, "mainnet", (v) => v !== "hl-core")).toBeUndefined();
    const kids = childrenFor(allow(500), intent({ reduceOnly: true }), cfg, "s", "0xabc", 0, [{ id: "hl-core", weight: 1, maxUsd: 1e6 }]);
    expect(kids.every((c) => c.venue === "hl-tradexyz")).toBe(true);
  });
});
