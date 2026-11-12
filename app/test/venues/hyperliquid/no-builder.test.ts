// R4: no posted action ever contains a builder key; approveBuilderFee cannot be built or signed.
import { describe, expect, test } from "bun:test";
import * as hl from "../../../src/venues/hyperliquid";
import { HyperliquidAdapter, containsBuilder, signL1Action, buildApproval } from "../../../src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER } from "./helpers";

describe("R4 no builder code", () => {
  test("deep scan over every action the adapter emits (orders, leverage, cancels) across many shapes", async () => {
    const v = await mockVenue({ info: (b) => (b.type === "openOrders" ? [{ coin: "xyz:TSLA", oid: 1 }, { coin: "xyz:NVDA", oid: 2 }] : undefined) });
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    let i = 0;
    for (const market of ["TSLA", "NVDA", "xyz:GOLD"]) for (const side of ["buy", "sell"] as const) for (const reduceOnly of [true, false]) for (const tif of ["Ioc", "Gtc", "Alo"] as const) {
      const clientId = `0x${(++i).toString(16).padStart(32, "0")}` as `0x${string}`;
      await ad.place({ market, side, usd: 25 + i, leverage: 1 + (i % 5), reduceOnly, tif, clientId, limitPx: i % 2 ? undefined : 100 + i });
      await ad.cancel(market, clientId);
    }
    await ad.cancelAll();
    expect(ad.posted.length).toBeGreaterThan(70);
    for (const a of ad.posted) expect(containsBuilder(a)).toBe(false);
    for (const c of v.calls) expect(JSON.stringify(c.body).toLowerCase()).not.toContain("builder");
  });
  test("approval payload has no builder field", () => {
    const a = buildApproval(MASTER, freshSigner().address, Date.now(), 30, { used: new Set() });
    expect(containsBuilder(a.action)).toBe(false);
    expect(containsBuilder((a.typedData as any).message)).toBe(false);
  });
  test("approveBuilderFee cannot be built (no export) and cannot be signed", async () => {
    expect(Object.keys(hl).filter((k) => /builder/i.test(k) && k !== "containsBuilder")).toEqual([]);
    const s = freshSigner();
    await expect(signL1Action(s, { type: "approveBuilderFee", maxFeeRate: "0.1%", builder: MASTER }, 1, "testnet")).rejects.toThrow();
    await expect(signL1Action(s, { type: "order", orders: [], grouping: "na", builder: { b: MASTER, f: 10 } }, 1, "testnet")).rejects.toThrow(/builder/);
    await expect(signL1Action(s, { type: "order", orders: [{ a: 1, nested: { Builder: 1 } }], grouping: "na" }, 1, "testnet")).rejects.toThrow(/builder/);
    expect(s.signed).toHaveLength(0);
  });
});
