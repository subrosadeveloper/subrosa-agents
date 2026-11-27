import { describe, it, expect } from "bun:test";
import { brand } from "../src/brands/active";
import { dispose } from "../src/policy";
import { plan } from "../src/exec";

describe(`brand config: ${brand.name}`, () => {
  it("keeps the house rules", () => {
    expect(brand.fees.builderCode).toBe(false); // a shared builder code would publish the user list
    expect(brand.accounts.subAccountsForSeparation).toBe(false);
    expect(brand.agentKeyDays.hyperliquid).toBeLessThanOrEqual(180);
    expect(Object.keys(brand.agentKeyDays)).toEqual(["hyperliquid"]); // W1 has one key kind: Hyperliquid agents
    expect(brand.fees.settle).toBe("USDC on Elysium");
    expect(brand.policy.regimes.holiday.allowNewRisk).toBe(false);
    expect(brand.policy.minLiqBufferPct).toBeGreaterThan(0);
  });
  it("serves the W1 venue set only; Elysium spot is named but not enabled (D46)", () => {
    expect([...brand.policy.venues].sort()).toEqual(["hl-core", "hl-kinetiq", "hl-tradexyz"]);
    expect(brand.venues.find((v) => v.id === "elysium-spot")?.phase).toBe(2);
    expect(brand.exec.venues.every((v) => brand.policy.venues.includes(v.id))).toBe(true);
    const text = JSON.stringify(brand).toLowerCase();
    for (const w of ["arcus", "lighter", "robinhood", "usdg", "stock token", "chainlink"]) expect(text.includes(w)).toBe(false);
  });
  it("copy uses none of the banned words", () => {
    const text = JSON.stringify(brand).toLowerCase();
    for (const w of ["apy", " apr", "yield", "earn", "passive income", "guarantee", "partner", "unlock"]) expect(text.includes(w)).toBe(false);
  });
  it("contains none of the banned claim words", () => {
    const text = JSON.stringify(brand).toLowerCase();
    for (const w of ["anonymous", "invisible", "unhackable"]) expect(text.includes(w)).toBe(false);
  });
  it("its limits produce sane decisions and plans", () => {
    const d = dispose({ venue: brand.venues[0].id, market: brand.policy.markets[0], side: "long", notionalUsd: brand.policy.maxOrderUsd, leverage: 2, reduceOnly: false, maintMarginFrac: 0.02 },
      { equityUsd: brand.policy.maxGrossUsd, peakEquityUsd: brand.policy.maxGrossUsd, dayUsedUsd: 0, positions: {} }, brand.policy, Date.parse("2026-11-09T15:00:00Z"));
    expect(d.action).toBe("allow");
    const accts = Array.from({ length: brand.accounts.mastersPerUser[1] }, (_, i) => `m${i}`);
    const p = plan(brand.policy.maxOrderUsd, { ...brand.exec, seed: "s", accounts: accts }, 0);
    expect(Math.round(p.reduce((a, c) => a + c.usd, 0) * 100)).toBe(Math.round(brand.policy.maxOrderUsd * 100));
  });
});
