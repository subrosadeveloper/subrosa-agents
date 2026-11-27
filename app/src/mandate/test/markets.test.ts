// R9: markets outside the brand allow-list or the venue mapping are refused at parse time. Also checks the
// mapping itself against the brand and the keccak used for the mandate hash.
import { describe, expect, test } from "bun:test";
import { brand } from "../../../../sdk/src/brands/active";
import { accountTag } from "../../../../sdk/src/receipts";
import { rng } from "../../../../sdk/src/rng";
import { keccak256, keccakUtf8 } from "../keccak";
import { KIND, VENUE_MARKETS, firstVenueListing } from "../markets";
import { parseMandate } from "../parse";

describe("R9 markets", () => {
  test("every mapped market is on the brand allow-list", () => {
    for (const net of Object.values(VENUE_MARKETS)) for (const venue of Object.values(net)) for (const sym of Object.keys(venue)) {
      expect(brand.policy.markets).toContain(sym);
      expect(KIND[sym]).toBeDefined();
    }
  });

  test("non-allow-listed symbols are refused for every template", () => {
    expect(() => parseMandate("protect", { dropPct: 10, stocks: ["HOOD"] }, 0)).toThrow("stocks[0]: market_not_allowed");
    expect(() => parseMandate("quiet-dip", { watchlist: ["COIN"], dipPct: 5, weeklyLimitUsd: 100, venue: "hl-tradexyz" }, 0)).toThrow("watchlist[0]: market_not_allowed");
    expect(() => parseMandate("weekend-hedge", { hedgeRatio: 1, index: "RUT", venue: "hl-tradexyz" }, 0)).toThrow("index:");
  });

  test("allow-listed but not a stock, or not on the chosen venue, is refused", () => {
    expect(() => parseMandate("quiet-dip", { watchlist: ["XAU"], dipPct: 5, weeklyLimitUsd: 100, venue: "hl-tradexyz" }, 0)).toThrow("watchlist[0]: not_a_stock");
    expect(() => parseMandate("protect", { dropPct: 10, stocks: ["NDX"] }, 0)).toThrow("stocks[0]: not_a_stock");
    expect(() => parseMandate("quiet-dip", { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 100, venue: "lighter-rh" }, 0)).toThrow("venue:");
  });

  test("index mapping: SPX/NDX on trade.xyz on mainnet; testnet hl-tradexyz has NDX only", () => {
    expect(VENUE_MARKETS.mainnet["hl-tradexyz"].SPX).toBe("xyz:SP500");
    expect(VENUE_MARKETS.mainnet["hl-tradexyz"].NDX).toBe("xyz:XYZ100");
    // Kinetiq (dex mkts: BVIV only, 2026-11-27) and core perps (crypto) list no policy market yet
    expect(Object.keys(VENUE_MARKETS.mainnet["hl-kinetiq"])).toEqual([]);
    expect(Object.keys(VENUE_MARKETS.mainnet["hl-core"])).toEqual([]);
    expect(VENUE_MARKETS.testnet["hl-tradexyz"].SPX).toBeUndefined();
    expect(firstVenueListing("mainnet", "NVDA")).toBe("hl-tradexyz");
  });

  test("keccak256 matches viem on fixed vectors and 500 random inputs", () => {
    expect(keccakUtf8("")).toBe("0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"); // not-a-key: keccak256("")
    const r = rng("keccak");
    for (let i = 0; i < 500; i++) {
      const bytes = new Uint8Array(Math.floor(r() * 400));
      for (let j = 0; j < bytes.length; j++) bytes[j] = Math.floor(r() * 256);
      const hex = `0x${Buffer.from(bytes).toString("hex")}` as `0x${string}`;
      expect(keccak256(bytes)).toBe(accountTag(hex));
    }
  });
});
