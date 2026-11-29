// The W1 price feed: one keyless source (Hyperliquid trade.xyz), no chain oracle (Elysium has none, D45).
// New risk needs a fresh quote of the order venue's own source; closes never wait; venues without a feed open nothing.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { QuoteBook } from "../../src/prices/book";
import { createPriceFeed, priceFeeds } from "../../src/prices/feed";
import { MarketState, high20d, marketFromLog, MARKET_LOG_ID, DAY_MS } from "../../src/prices/market";
import { parseHl } from "../../src/prices/sources";
import type { Quote } from "../../src/prices/types";
import { FIX, REC_MS, SYMBOLS, fixtureFetch } from "./fixtures";

const T = REC_MS;
const q = (o: Partial<Quote>): Quote => ({ symbol: "NVDA", px: 100, tsMs: T, source: "hl", instrument: "NVDA", open: true, ...o });

describe("Hyperliquid source", () => {
  test("R9 the xyz fixture prices every template symbol, SPX as xyz:SP500 and NDX as xyz:XYZ100", () => {
    const got = parseHl(FIX.hl, "mainnet", SYMBOLS, T);
    expect(got.map((x) => x.symbol).sort()).toEqual([...SYMBOLS].sort());
    expect(got.find((x) => x.symbol === "SPX")!.instrument).toBe("SP500");
    expect(got.find((x) => x.symbol === "NDX")!.instrument).toBe("XYZ100");
    expect(got.every((x) => x.source === "hl" && x.px > 0)).toBe(true);
  });
  test("a delisted market gives no quote", () => {
    expect(parseHl([{ universe: [{ name: "xyz:NVDA", isDelisted: true }] }, [{ markPx: "100" }]], "mainnet", ["NVDA"], T)).toEqual([]);
  });
});

describe("book on one source", () => {
  test("R1 a quote older than maxAgeMs is refused for new risk; R4 it still sizes a close", () => {
    const b = new QuoteBook();
    expect(b.ingest(q({}), T).accepted).toBe(true);
    expect(b.check("NVDA", T + 60_000, "hl-tradexyz").ok).toBe(true);
    expect(b.check("NVDA", T + 60_001, "hl-tradexyz")).toEqual({ ok: false, reason: "stale NVDA" });
    expect(b.forReduce("NVDA", T + 86_400_000, "hl-tradexyz")!.px).toBe(100);
  });
  test("R5 bad values are dropped; a lone jump stands only after jumpConfirmQuotes agreeing quotes", () => {
    const b = new QuoteBook();
    for (const px of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(b.ingest(q({ px }), T).accepted).toBe(false);
    expect(b.ingest(q({ tsMs: T + 10_000 }), T).accepted).toBe(false);
    b.ingest(q({}), T);
    const jump = (i: number) => b.ingest(q({ px: 150, tsMs: T + i * 1_000 }), T + i * 1_000);
    expect(jump(1).reason).toBe("jump");
    expect(jump(2).reason).toBe("jump");
    expect(jump(3).accepted).toBe(true);
  });
  test("R3 no venue named: one source alone never prices an order", () => {
    const b = new QuoteBook();
    b.ingest(q({}), T);
    expect(b.check("NVDA", T)).toEqual({ ok: false, reason: "single_source NVDA" });
  });
});

describe("runner feed", () => {
  test("R8 a fixture round prices trade.xyz orders; Kinetiq has no feed and core has no core quote, so their new risk is refused", async () => {
    const fx = fixtureFetch();
    const f = createPriceFeed({ network: "mainnet", symbols: SYMBOLS, fetch: fx.fetch, paceMs: 0, sleep: async () => {} }, () => T);
    await f.pollOnce();
    expect(fx.calls()).toBe(1); // one source, one call per round
    const snap = await priceFeeds(f.book, "mainnet", SYMBOLS).snapshot("0xabc", T);
    expect(snap.prices.SPX).toBeGreaterThan(5000);
    for (const s of SYMBOLS) {
      expect(snap.refuseNewRisk!("hl-tradexyz", s)).toBeNull();
      expect(snap.refuseNewRisk!("hl-kinetiq", s)).toBe(`no_price_source ${s} hl-kinetiq`);
      // row 67: core has a feed now; with no core reader configured a core order still has no core quote (R3)
      expect(snap.refuseNewRisk!("hl-core", s)).toBe(`no_venue_quote ${s} hl-core`);
    }
    expect(snap.refuseNewRisk!("hl-tradexyz", "NVDA", snap.prices.NVDA! + 1)).toBe("price_not_venue_quote NVDA hl-tradexyz");
    expect(snap.stockExposureUsd ?? {}).toEqual({}); // holdings come from the runner's own position reads
  });
});

describe("market data: 20-day highs only", () => {
  const c = (dayAgo: number, h: number) => ({ t: T - dayAgo * DAY_MS, T: T - dayAgo * DAY_MS + DAY_MS - 1, h });
  test("the high is the best daily high inside 20 days; none usable is null", () => {
    expect(high20d([c(1, 110), c(5, 130), c(25, 999)], T)).toBe(130);
    expect(high20d([c(25, 999)], T)).toBeNull();
  });
  test("strict view: a missing or stale high is left out (fail closed), and the log rebuilds the same state", () => {
    const st = new MarketState();
    st.apply({ k: "candles", symbol: "NVDA", candles: [c(2, 120)] }, T);
    expect(st.view(["NVDA", "TSLA"], T)).toEqual({ highs20d: { NVDA: 120 }, strict: true });
    expect(st.view(["NVDA"], T + 6 * 3_600_000 + 1).highs20d).toEqual({});
    const log = [{ nowMs: T, masterId: MARKET_LOG_ID, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ market: [{ k: "candles", symbol: "NVDA", candles: [c(2, 120)] }] }] }];
    expect(marketFromLog(log as never).view(["NVDA"], T)).toEqual(st.view(["NVDA"], T));
  });
});

describe("R7 no wall clock", () => {
  test("R7 no file under src/prices reads the wall clock", () => {
    const dir = join(import.meta.dir, "../../src/prices");
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), "utf8")).not.toMatch(/Date\.now\(|new Date\(|performance\.now/);
  });
});
