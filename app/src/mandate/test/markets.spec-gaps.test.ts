// Overview §6 phase 1 + Backend §5.2: HyperCore core perps and trade.xyz commodities are mapped from the live listings
// (sdk/src/brands/hl-listings.ts, fetched 2026-11-29: mainnet core 235 entries / 179 live, testnet 213 / 159, xyz
// mainnet 125 live, testnet 37 live), and the policy allow-list speaks asset ids (core) and deployer ids (HIP-3).
import { describe, expect, test } from "bun:test";
import { brand } from "../../../../sdk/src/brands/active";
import { CORE_ASSETS, CORE_COUNTS, FETCHED_AT, HIP3_DEXES } from "../../../../sdk/src/brands/hl-listings";
import { dispose, type Intent } from "../../../../sdk/src/policy";
import { KIND, VENUE_MARKETS, isAllowedMarket, routeOf } from "../markets";

const TUE_RTH = Date.parse("2026-11-24T16:00:00Z");
const book = { equityUsd: 5_000, peakEquityUsd: 5_000, dayUsedUsd: 0, positions: {} };
const intent = (o: Partial<Intent>): Intent => ({ venue: "hl-core", market: "core:BTC", side: "long", notionalUsd: 500, leverage: 1, reduceOnly: false, maintMarginFrac: 0.02, ...o });

describe("spec gaps: markets", () => {
  test("listings fixture records the fetch date and counts", () => {
    expect(FETCHED_AT).toBe("2026-11-29T21:08:52Z");
    expect(CORE_COUNTS.mainnet).toEqual({ total: 235, live: 179 });
    expect(CORE_COUNTS.testnet).toEqual({ total: 213, live: 159 });
    expect(Object.keys(CORE_ASSETS.mainnet).length).toBe(179);
    expect(Object.keys(HIP3_DEXES.mainnet.xyz.coins).length).toBe(125);
    expect(Object.keys(HIP3_DEXES.testnet.xyz.coins).length).toBe(37);
  });

  test("XAU, XAG, CL map to xyz:GOLD, xyz:SILVER, xyz:CL on mainnet and testnet", () => {
    for (const net of ["mainnet", "testnet"] as const) {
      expect(VENUE_MARKETS[net]["hl-tradexyz"]).toMatchObject({ XAU: "xyz:GOLD", XAG: "xyz:SILVER", CL: "xyz:CL" });
      for (const s of ["XAU", "XAG", "CL"]) expect(routeOf(net, "hl-tradexyz", s)?.deployer).toBe(HIP3_DEXES[net].xyz.deployer);
    }
    // mainnet xyz is dex 1, GOLD index 3 -> asset 110003
    expect(routeOf("mainnet", "hl-tradexyz", "XAU")).toEqual({ network: "mainnet", assetId: 110_003, deployer: "0x88806a71d74ad0a510b350545c9ae490912f0888" });
  });

  test("every live core perp is mapped as core:<coin> by asset id, never colliding with a canonical symbol", () => {
    for (const net of ["mainnet", "testnet"] as const) {
      const core = VENUE_MARKETS[net]["hl-core"];
      expect(Object.keys(core).length).toBe(Object.keys(CORE_ASSETS[net]).length);
      expect(core["core:BTC"]).toBe("BTC");
      expect(core.SPX).toBeUndefined(); // core "SPX" is SPX6900, not the S&P 500
      expect(core["core:SPX"]).toBe("SPX");
      expect(core.XAU).toBe("PAXG");
      expect(routeOf(net, "hl-core", "core:BTC")).toEqual({ network: net, assetId: CORE_ASSETS[net].BTC });
    }
    expect(routeOf("mainnet", "hl-core", "core:BTC")!.assetId).toBe(0);
    expect(KIND["core:ETH"]).toBe("crypto");
    expect(isAllowedMarket("core:ETH")).toBe(true);
    expect(isAllowedMarket("core:NOPE")).toBe(false);
  });

  test("policy allow-list: core by asset id, HIP-3 by deployer id", () => {
    const P = brand.policy;
    expect(P.allow.mainnet.coreAssetIds.length).toBe(179);
    expect(P.allow.mainnet.hip3Deployers).toContain("0x88806a71d74ad0a510b350545c9ae490912f0888");
    expect(P.allow.testnet.hip3Deployers).toContain("0x7770132f86dd4002d018edd7d348f4a0e4340777");
    const btc = routeOf("mainnet", "hl-core", "core:BTC")!;
    expect(dispose(intent({ route: btc }), book, P, TUE_RTH).action).toBe("allow");
    // hl-core without a route, with an unlisted id, or with a HIP-3 id: refused
    expect(dispose(intent({}), book, P, TUE_RTH).reasons).toEqual(["market_not_allowed"]);
    expect(dispose(intent({ route: { network: "mainnet", assetId: 9_999 } }), book, P, TUE_RTH).reasons).toEqual(["market_not_allowed"]);
    expect(dispose(intent({ route: { network: "mainnet", assetId: 110_003 } }), book, P, TUE_RTH).action).toBe("reject");
    const gold = routeOf("mainnet", "hl-tradexyz", "XAU")!;
    expect(dispose(intent({ venue: "hl-tradexyz", market: "XAU", route: gold }), book, P, TUE_RTH).action).toBe("allow");
    expect(dispose(intent({ venue: "hl-tradexyz", market: "XAU", route: { ...gold, deployer: "0x000000000000000000000000000000000000dead" } }), book, P, TUE_RTH).reasons).toEqual(["deployer_not_allowed"]);
  });
});
