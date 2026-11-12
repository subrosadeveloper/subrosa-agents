// R7: reduce-only orders set r:true and are never blocked by the adapter (gate/kill switch, read errors, tiny size).
import { describe, expect, test } from "bun:test";
import { HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER } from "./helpers";

let n = 0; // a fresh cloid per child: a reused cloid is the same child and is never re-sent (RC9)
const ro = (o: object = {}) => ({ market: "TSLA", side: "sell" as const, usd: 50, leverage: 3, reduceOnly: true, tif: "Ioc" as const, clientId: `0x${(++n).toString(16).padStart(32, "0")}` as `0x${string}`, ...o });

describe("R7 reduce-only", () => {
  test("sets r:true and skips updateLeverage", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    expect(await ad.place(ro())).toEqual({ ok: true, orderId: "42" });
    expect(ad.posted).toHaveLength(1);
    expect((ad.posted[0] as any).orders[0].r).toBe(true);
  });
  test("a closed gate (calendar / kill switch) blocks opening orders but not reduce-only", async () => {
    const v = await mockVenue();
    for (const gate of [() => false, () => { throw new Error("calendar down"); }, async () => false]) {
      const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch, gate });
      expect(await ad.place(ro({ reduceOnly: false, side: "buy" }))).toMatchObject({ ok: false, code: "gated" });
      expect(await ad.place(ro())).toEqual({ ok: true, orderId: "42" });
    }
  });
  test("mids read failing after a first read still sends the reduce-only order (cached mid)", async () => {
    let fail = false;
    const v = await mockVenue({ info: (b) => (fail && b.type === "allMids" ? new Response("boom", { status: 500 }) : undefined) });
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    await ad.place(ro());
    fail = true;
    expect(await ad.place(ro())).toEqual({ ok: true, orderId: "42" });
  });
  test("a size that rounds to 0 or under $10 still goes out as one lot / as is", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    expect(await ad.place(ro({ usd: 0.01 }))).toEqual({ ok: true, orderId: "42" });
    expect((ad.posted[0] as any).orders[0].s).toBe("0.001");
    expect(await ad.place(ro({ usd: 5 }))).toEqual({ ok: true, orderId: "42" });
  });
  test("an opening order under $10 is refused locally", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    expect(await ad.place(ro({ reduceOnly: false, usd: 5 }))).toMatchObject({ ok: false, code: "below_min_notional" });
  });
});
