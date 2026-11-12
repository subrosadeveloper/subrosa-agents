// R12: base URLs only from hlConfig; testnet xyz market ids never used on mainnet (ids resolved per network).
import { describe, expect, test } from "bun:test";
import { hlConfig, hlAssetId, HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER, CLOID } from "./helpers";

describe("R12 config", () => {
  test("urls and source per network", () => {
    expect(hlConfig("mainnet", "xyz")).toEqual({ api: "https://api.hyperliquid.xyz", dex: "xyz", source: "a" });
    expect(hlConfig("testnet", "xyz")).toEqual({ api: "https://api.hyperliquid-testnet.xyz", dex: "xyz", source: "b" });
    expect(() => hlConfig("devnet" as any, "xyz")).toThrow();
    expect(() => hlConfig("testnet", "XYZ:bad")).toThrow();
  });
  test("asset id formula: 100000 + dexIndex*10000 + index; main dex is the plain index", () => {
    expect(hlAssetId(0, 3)).toBe(3);
    expect(hlAssetId(1, 0)).toBe(110000);
    expect(hlAssetId(65, 1)).toBe(750001);
    expect(() => hlAssetId(1, 10000)).toThrow();
  });
  test("each adapter only calls its own network and resolves ids from that network's perpDexs", async () => {
    // mainnet mock: xyz at index 1 (as on mainnet), testnet mock: xyz at 65 (recorded)
    const main = await mockVenue({ info: (b) => (b.type === "perpDexs" ? [null, { name: "xyz" }] : undefined) });
    const test_ = await mockVenue();
    const am = new HyperliquidAdapter({ net: "mainnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: main.fetch });
    const at = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: test_.fetch });
    const o = { market: "TSLA", side: "buy" as const, usd: 50, leverage: 1, reduceOnly: false, tif: "Gtc" as const, limitPx: 380, clientId: CLOID };
    const bm = await am.buildOrder(o), bt = await at.buildOrder(o);
    expect((bm as any).action.orders[0].a).toBe(110001);
    expect((bt as any).action.orders[0].a).toBe(750001);
    for (const c of main.calls) expect(c.url.startsWith("https://api.hyperliquid.xyz/")).toBe(true);
    for (const c of test_.calls) expect(c.url.startsWith("https://api.hyperliquid-testnet.xyz/")).toBe(true);
  });
  test("markets from another dex are refused", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    expect(await ad.place({ market: "flx:TSLA", side: "buy", usd: 50, leverage: 1, reduceOnly: false, tif: "Ioc", clientId: CLOID })).toMatchObject({ ok: false, code: "build_failed" });
  });
});
