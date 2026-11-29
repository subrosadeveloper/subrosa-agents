// Row 67 (Overview O:131 "HyperCore perps (native Hyperliquid orderbooks) ~200+ perp markets"): a core-perp price feed,
// so core markets can open new risk. Before this, every core order was refused with `no_price_source <sym> hl-core`.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPriceFeed, priceFeeds } from "../../src/prices/feed";
import { enclaveCoreSymbols } from "../../src/prices";
import { parseHlCore } from "../../src/prices/sources";
import { FIX, REC_MS, SYMBOLS } from "./fixtures";

const CORE = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/prices/hl-metaAndAssetCtxs-core-mainnet.json"), "utf8")).data;
const T = REC_MS;

/** Serves the xyz fixture for `dex: "xyz"` and the core fixture for a request with no dex. */
function routedFetch() {
  const bodies: string[] = [];
  const f = (async (_url: string | URL | Request, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body ?? "{}"));
    bodies.push(JSON.stringify(b));
    return Response.json(b.dex === undefined ? CORE : FIX.hl);
  }) as typeof fetch;
  return { fetch: f, bodies };
}

describe("core-perp price feed (row 67)", () => {
  test("parseHlCore prices core:BTC, core:ETH, core:SOL and XAU on PAXG, source hl-core; a delisted coin gives nothing", () => {
    const got = parseHlCore(CORE, "mainnet", ["core:BTC", "core:ETH", "core:SOL", "XAU", "core:MATIC", "NVDA"], T);
    expect(got.map((q) => q.symbol).sort()).toEqual(["XAU", "core:BTC", "core:ETH", "core:SOL"]);
    expect(got.every((q) => q.source === "hl-core" && q.px > 0 && q.open === true)).toBe(true);
    expect(got.find((q) => q.symbol === "XAU")!.instrument).toBe("core:PAXG");
  });
  test("a core market with no book reads as halted", () => {
    const raw = [{ universe: [{ name: "BTC" }] }, [{ markPx: "100", midPx: null, impactPxs: null }]];
    expect(parseHlCore(raw, "mainnet", ["core:BTC"], T)[0]).toMatchObject({ halted: true, open: false });
  });
  test("with the core reader on, a core order passes the new-risk gate on its own quote; a HIP-3 order still needs its own", async () => {
    const fx = routedFetch();
    const core = ["core:BTC", "core:ETH", "XAU"];
    const f = createPriceFeed({ network: "mainnet", symbols: SYMBOLS, hlCore: { url: "https://api.hyperliquid.xyz", symbols: core },
      fetch: fx.fetch, paceMs: 0, sleep: async () => {} }, () => T);
    await f.pollOnce();
    expect(fx.bodies.sort()).toEqual(['{"type":"metaAndAssetCtxs","dex":"xyz"}', '{"type":"metaAndAssetCtxs"}'].sort());
    const snap = await priceFeeds(f.book, "mainnet", [...SYMBOLS, ...core]).snapshot("0xabc", T);
    expect(snap.refuseNewRisk!("hl-core", "core:BTC")).toBeNull();
    expect(snap.refuseNewRisk!("hl-core", "XAU")).toBeNull();
    expect(snap.pricesByVenue!["hl-core"]!["core:BTC"]).toBeGreaterThan(0);
    expect(snap.refuseNewRisk!("hl-tradexyz", "core:BTC")).toBe("no_venue_quote core:BTC hl-tradexyz");
    expect(snap.refuseNewRisk!("hl-core", "NVDA")).toBe("no_venue_quote NVDA hl-core");
    expect(snap.refuseNewRisk!("hl-core", "core:BTC", 1)).toBe("price_not_venue_quote core:BTC hl-core");
    // a stale core quote opens nothing (R1); closes still size on it (R4)
    const later = await priceFeeds(f.book, "mainnet", [...SYMBOLS, ...core]).snapshot("0xabc", T + 3_600_000);
    expect(later.refuseNewRisk!("hl-core", "core:BTC")).toBe("stale core:BTC");
    expect(later.prices["core:BTC"]).toBeGreaterThan(0);
  });
  test("the enclave feed reads every allowed core perp on the network", () => {
    const m = enclaveCoreSymbols("mainnet");
    expect(m).toContain("core:BTC");
    expect(m).toContain("XAU");
    expect(m.length).toBeGreaterThan(100);
    expect(enclaveCoreSymbols("testnet")).toContain("core:BTC");
  });
});
