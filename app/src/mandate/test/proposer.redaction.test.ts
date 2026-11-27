// R8 (privacy): a proposer never receives master addresses, account labels or balances finer than the rounded view.
import { describe, expect, test } from "bun:test";
import type { Intent } from "../../../../sdk/src/policy";
import { brand } from "../../../../sdk/src/brands/active";
import { parseMandate } from "../parse";
import { ROUND_USD, proposeWithModel, redact, type Proposer } from "../proposer";
import type { MarketView } from "../rules";
import { et } from "./helpers";

const MASTER = "0x1111222233334444555566667777888899990000";
const VAULT = "0xaaaabbbbccccddddeeeeffff0000111122223333";
const now = et("2026-11-10", 11, 7) + 12_345;

const leaky = {
  nowMs: now,
  prices: { NVDA: 181.23, [MASTER]: 1 },
  highs20d: { NVDA: 190.5 },
  stockExposureUsd: { NVDA: 12_345.67, TSLA: 49.99, [VAULT]: 777, "main account": 5 },
  positions: { SPX: -5_049.99 },
  weekSpentUsd: 151.2,
  // fields a caller might carelessly attach
  masters: [MASTER],
  vaults: { [VAULT]: 999 },
  accountLabel: "main account",
  balancesUsd: { [MASTER]: 123_456.78 },
} as unknown as MarketView;

describe("R8 proposer.redaction", () => {
  test("the proposer sees only allow-listed fields, symbol keys and rounded balances", async () => {
    let seen: unknown;
    const spy: Proposer = { name: "spy", propose: async (ctx) => { seen = ctx; return [] as Intent[]; } };
    const m = parseMandate("protect", { dropPct: 10, stocks: ["NVDA", "TSLA"] }, now);
    await proposeWithModel(spy, m, leaky, { equityUsd: 1, peakEquityUsd: 1, dayUsedUsd: 0, positions: {} }, brand.policy);
    const text = JSON.stringify(seen);
    expect(text.toLowerCase()).not.toContain(MASTER.slice(2, 12));
    expect(text.toLowerCase()).not.toContain(VAULT.slice(2, 12));
    expect(text).not.toMatch(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/);
    expect(text).not.toContain("main account");
    expect(text).not.toContain("123456");
    const ctx = seen as { view: MarketView };
    expect(Object.keys(ctx.view).sort()).toEqual(["highs20d", "nowMs", "positions", "prices", "stockExposureUsd", "weekSpentUsd"]);
    expect(ctx.view.stockExposureUsd).toEqual({ NVDA: 12_300, TSLA: 0 });
    expect(ctx.view.positions).toEqual({ SPX: -5_000 });
    expect(ctx.view.weekSpentUsd).toBe(200);
    expect(ctx.view.nowMs % 60_000).toBe(0);
    for (const x of [...Object.values(ctx.view.stockExposureUsd), ...Object.values(ctx.view.positions), ctx.view.weekSpentUsd]) expect(Math.abs(x) % ROUND_USD).toBe(0);
  });

  test("the redacted mandate carries only template, params, time, hash and network", () => {
    const m = parseMandate("quiet-dip", { watchlist: ["AAPL"], dipPct: 5, weeklyLimitUsd: 1000, venue: "hl-tradexyz" }, now);
    const r = redact({ ...m, owner: MASTER } as typeof m, leaky);
    expect(Object.keys(r.mandate).sort()).toEqual(["createdMs", "hash", "network", "params", "template"]);
    expect(JSON.stringify(r.mandate)).not.toContain(MASTER.slice(2));
  });
});
