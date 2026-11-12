// R9: reads use the master address with dex set; positions and fills map to the shared types (recorded testnet JSON).
import { describe, expect, test } from "bun:test";
import { HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER } from "./helpers";

describe("R9 reads", () => {
  test("every info read is for the master (never the agent) and carries dex", async () => {
    const v = await mockVenue();
    const agent = freshSigner();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent, fetch: v.fetch });
    await ad.positions(); await ad.equityUsd(); await ad.fills(0); await ad.cancelAll();
    const userReads = v.calls.filter((c) => c.body.user !== undefined);
    expect(userReads.length).toBe(3); // positions() and equityUsd() share one clearinghouseState read (RC10)
    for (const c of userReads) expect(c.body.user).toBe(MASTER);
    for (const c of v.calls.filter((c) => ["clearinghouseState", "openOrders", "meta", "allMids"].includes(c.body.type))) expect(c.body.dex).toBe("xyz");
    expect(JSON.stringify(v.calls).toLowerCase()).not.toContain(agent.address.toLowerCase());
  });
  test("positions map from recorded clearinghouseState", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    expect(await ad.positions()).toEqual([{ market: "xyz:TSLA", sizeUsd: -540.35878, entryPx: 383.118, liqPx: 452.2221158047, marginUsd: 132.479895 }]);
    expect(await ad.equityUsd()).toBe(183.653986);
  });
  test("fills keep only this dex and map side, usd, px, time, fee", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    const f = await ad.fills(1);
    const raw = v.fx.fills.filter((x: any) => x.coin.startsWith("xyz:"));
    expect(f.length).toBe(raw.length);
    expect(f.length).toBeLessThan(v.fx.fills.length);
    f.forEach((x, i) => {
      expect(x.market).toBe(raw[i].coin);
      expect(x.side).toBe(raw[i].side === "B" ? "buy" : "sell");
      expect(x.px).toBe(Number(raw[i].px));
      expect(x.usd).toBeCloseTo(Number(raw[i].px) * Number(raw[i].sz), 9);
      expect(x.atMs).toBe(raw[i].time);
      expect(x.fee).toBe(Number(raw[i].fee));
    });
  });
  test("null liquidation price maps to null; zero-size rows are dropped", async () => {
    const { mapPositions } = await import("../../../src/venues/hyperliquid");
    const st = { assetPositions: [{ position: { coin: "xyz:NVDA", szi: "0.5", positionValue: "100", entryPx: "200", liquidationPx: null, marginUsed: "20" } }, { position: { coin: "xyz:AAPL", szi: "0", positionValue: "0", entryPx: "1", liquidationPx: null, marginUsed: "0" } }, { position: { coin: "ETH", szi: "1", positionValue: "1", entryPx: "1", liquidationPx: "1", marginUsed: "1" } }] };
    expect(mapPositions(st, "xyz")).toEqual([{ market: "xyz:NVDA", sizeUsd: 100, entryPx: 200, liqPx: null, marginUsd: 20 }]);
  });
});
