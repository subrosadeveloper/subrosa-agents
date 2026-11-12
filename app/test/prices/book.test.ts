// R1-R5 and R7 on the price book and the feed, offline (recorded fixtures from the R9 smoke).
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { QuoteBook } from "../../src/prices/book";
import { createPriceFeed } from "../../src/prices/feed";
import { CHAINLINK_MAINNET, chainlinkPick, parseArcus, parseHl, parseRoundData } from "../../src/prices/sources";
import type { Quote } from "../../src/prices/types";
import { encodeWords, fixtureFetch, FIX, REC_MS, SYMBOLS } from "./fixtures";

const q = (o: Partial<Quote> & { px: number; tsMs: number; source: Quote["source"] }): Quote => ({ symbol: "NVDA", ...o });
const T = REC_MS;

afterEach(() => setSystemTime());

describe("fixtures parse (R9 recordings)", () => {
  test("Hyperliquid xyz: every template symbol on mainnet, SPX as xyz:SP500 and NDX as xyz:XYZ100", () => {
    const got = parseHl(FIX.hl, "mainnet", SYMBOLS, T);
    expect(got.map((x) => x.symbol).sort()).toEqual([...SYMBOLS].sort());
    expect(got.find((x) => x.symbol === "SPX")!.instrument).toBe("SP500");
    expect(got.find((x) => x.symbol === "NDX")!.instrument).toBe("XYZ100");
    for (const x of got) expect(x.px).toBeGreaterThan(0);
  });
  test("Arcus: every template symbol, SPX as SPY and NDX as QQQ; outside RTH is marked closed", () => {
    const got = parseArcus(FIX.arcus, "mainnet", SYMBOLS, T);
    expect(got.map((x) => x.symbol).sort()).toEqual([...SYMBOLS].sort());
    expect(got.find((x) => x.symbol === "SPX")!.instrument).toBe("SPY");
    expect(got.find((x) => x.symbol === "NDX")!.instrument).toBe("QQQ");
    expect(got.every((x) => x.open === false)).toBe(true); // recorded 21:25 ET
  });
  test("Chainlink: 8-decimal answer and updatedAt decode; no feed for NDX", () => {
    for (const [sym, rows] of Object.entries(FIX.chainlink)) for (const r of rows) {
      const d = parseRoundData(encodeWords(r.words))!;
      expect(d.px).toBeGreaterThan(sym === "SPX" ? 500 : 50);
      expect(d.updatedAtMs).toBeLessThanOrEqual(T + 5_000);
    }
    expect(CHAINLINK_MAINNET.NDX).toBeUndefined();
  });
});

describe("R1 new risk needs a fresh quote", () => {
  test("R1 a perp quote older than maxAgeMs is refused; at the limit it passes", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    expect(b.forNewRisk("NVDA", T + 60_000, "hl-tradexyz")).not.toBeNull();
    expect(b.forNewRisk("NVDA", T + 60_001, "hl-tradexyz")).toBeNull();
    expect(b.check("NVDA", T + 60_001, "hl-tradexyz")).toEqual({ ok: false, reason: "stale NVDA" });
  });
  test("R1 Chainlink is never fresh for new risk while its market is closed, even when just updated", () => {
    const sat = Date.UTC(2026, 10, 14, 16, 0);
    const pick = chainlinkPick(CHAINLINK_MAINNET.NVDA, sat)!;
    expect(pick.feed.session).toBe("24/7");
    expect(pick.open).toBe(false);
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: sat, source: "chainlink", open: pick.open }), sat);
    expect(b.fresh(b.forReduce("NVDA", sat)!, sat)).toBe(false);
    expect(chainlinkPick(CHAINLINK_MAINNET.NVDA, Date.UTC(2026, 10, 16, 15, 0))).toEqual({ feed: CHAINLINK_MAINNET.NVDA[0], open: true });
  });
  test("R1 Chainlink inside its session uses the measured in-hours heartbeat (6 h), not 60 s", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "chainlink", open: true }), T);
    expect(b.fresh(b.forReduce("NVDA", T)!, T + 5 * 3_600_000)).toBe(true);
    expect(b.fresh(b.forReduce("NVDA", T)!, T + 6 * 3_600_000 + 1)).toBe(false);
  });
});

describe("R2 two-source check", () => {
  test("R2 two fresh sources more than maxSpreadBps apart refuse new risk; the reason names symbol and spread", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    b.ingest(q({ px: 101.6, tsMs: T, source: "arcus" }), T);
    expect(b.forNewRisk("NVDA", T, "hl-tradexyz")).toBeNull();
    expect(b.check("NVDA", T, "arcus")).toEqual({ ok: false, reason: "spread NVDA 160.0bps" });
    expect(b.health(T).NVDA).toEqual({ fresh: false, sources: ["arcus", "hl"], spreadBps: 160 });
    b.ingest(q({ px: 101.4, tsMs: T + 1, source: "arcus" }), T + 1);
    expect(b.forNewRisk("NVDA", T + 1, "arcus")!.px).toBe(101.4);
  });
  test("R2 an index is compared only with the same instrument (xyz:SP500 never against SPY)", () => {
    const b = new QuoteBook();
    b.ingest({ symbol: "SPX", px: 7600, tsMs: T, source: "hl", instrument: "SP500" }, T);
    b.ingest({ symbol: "SPX", px: 757, tsMs: T, source: "arcus", instrument: "SPY" }, T);
    b.ingest({ symbol: "SPX", px: 790, tsMs: T, source: "chainlink", instrument: "SPY", open: true }, T);
    expect(b.forNewRisk("SPX", T, "hl-tradexyz")).toBeNull(); // SPY pair is 435 bps apart
    b.ingest({ symbol: "SPX", px: 757.5, tsMs: T + 1, source: "chainlink", instrument: "SPY", open: true }, T + 1);
    expect(b.forNewRisk("SPX", T + 1, "hl-tradexyz")!.px).toBe(7600);
    expect(b.forNewRisk("SPX", T + 1, "arcus")!.px).toBe(757);
  });
});

describe("R3 one source only", () => {
  test("R3 a lone Hyperliquid quote prices an HL order but never an Arcus order", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    expect(b.forNewRisk("NVDA", T, "hl-tradexyz")!.source).toBe("hl");
    expect(b.check("NVDA", T, "arcus")).toEqual({ ok: false, reason: "no_venue_quote NVDA arcus" });
    expect(b.forNewRisk("NVDA", T)).toBeNull(); // no venue named: a single source never passes
  });
  test("R3 a lone Arcus quote prices an Arcus order; Chainlink alone prices nothing", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "arcus", open: true }), T);
    expect(b.forNewRisk("NVDA", T, "arcus")!.source).toBe("arcus");
    const c = new QuoteBook();
    c.ingest(q({ px: 100, tsMs: T, source: "chainlink", open: true }), T);
    expect(c.forNewRisk("NVDA", T, "arcus")).toBeNull();
    expect(c.forNewRisk("NVDA", T, "hl-tradexyz")).toBeNull();
  });
});

describe("R4 reduce never waits", () => {
  test("R4 forReduce returns the last known quote however old or closed; null only before any answer", () => {
    const b = new QuoteBook();
    expect(b.forReduce("NVDA", T)).toBeNull();
    b.ingest(q({ px: 100, tsMs: T, source: "arcus", open: false }), T);
    expect(b.forNewRisk("NVDA", T, "arcus")).toBeNull();
    expect(b.forReduce("NVDA", T + 30 * 86_400_000)!.px).toBe(100);
    b.ingest(q({ px: 99, tsMs: T + 1, source: "hl" }), T + 1);
    expect(b.forReduce("NVDA", T + 9e9, "arcus")!.source).toBe("arcus");
    expect(b.forReduce("NVDA", T + 9e9)!.source).toBe("hl");
  });
});

describe("R5 bad values are dropped", () => {
  test("R5 px <= 0, NaN, Infinity and a future timestamp beyond 5 s are dropped", () => {
    const b = new QuoteBook();
    for (const px of [0, -1, NaN, Infinity]) expect(b.ingest(q({ px, tsMs: T, source: "hl" }), T).accepted).toBe(false);
    expect(b.ingest(q({ px: 1, tsMs: T + 5_001, source: "hl" }), T)).toEqual({ accepted: false, reason: "future_ts" });
    expect(b.ingest(q({ px: 1, tsMs: T + 5_000, source: "hl" }), T).accepted).toBe(true);
  });
  test("R5 a jump over maxJumpPct is dropped unless a second fresh source confirms it", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    expect(b.ingest(q({ px: 121, tsMs: T + 1, source: "hl" }), T + 1)).toEqual({ accepted: false, reason: "jump" });
    expect(b.ingest(q({ px: 119, tsMs: T + 2, source: "hl" }), T + 2).accepted).toBe(true);
    b.ingest(q({ px: 150, tsMs: T + 3, source: "arcus", open: true }), T + 3); // first arcus quote: no history
    expect(b.ingest(q({ px: 150.5, tsMs: T + 4, source: "hl" }), T + 4).accepted).toBe(true);
  });
  test("R5 the feed retries a jump once after the whole round, so a later confirming source counts", async () => {
    let round = 0;
    const f = createPriceFeed({ network: "mainnet", symbols: ["NVDA"], chainlink: false, paceMs: 0, sleep: async () => {},
      fetch: (async (url: string) => {
        const nv = round === 0 ? "100" : "130";
        if (String(url).includes("hyperliquid")) return Response.json([{ universe: [{ name: "xyz:NVDA" }] }, [{ markPx: nv }]]);
        // Arcus answers from round 1 on only: its first quote has no history, so it stands, and confirms the HL jump
        return Response.json({ markets: round === 0 ? [] : [{ marketDisplayName: "NVDA-USD", status: "ONLINE", oraclePrice: "130.5", isOutsideRth: false }] });
      }) as typeof fetch }, () => T + round);
    expect((await f.pollOnce()).length).toBe(1);
    round = 1;
    const got = await f.pollOnce();
    expect(got.map((x) => `${x.source}=${x.px}`).sort()).toEqual(["arcus=130.5", "hl=130"]); // RC14: same-round peer
    expect(f.book.forReduce("NVDA", T + 1, "hl-tradexyz")!.px).toBe(130);
  });
  test("R5 a jump on one source alone, with the other source still at the old level, is dropped", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    b.ingest(q({ px: 100.2, tsMs: T, source: "arcus", open: true }), T);
    expect(b.ingest(q({ px: 75, tsMs: T + 1, source: "hl" }), T + 1).reason).toBe("jump");
    expect(b.forReduce("NVDA", T + 1, "hl-tradexyz")!.px).toBe(100);
  });
});

describe("R7 no wall clock", () => {
  test("R7 the same fixture round gives the same book at three wall times; quote times come from the clock", async () => {
    const run = async () => {
      const f = createPriceFeed({ network: "mainnet", symbols: SYMBOLS, fetch: fixtureFetch().fetch, paceMs: 0, sleep: async () => {} }, () => T);
      await f.pollOnce();
      return JSON.stringify({ s: f.book.snapshot(), h: f.book.health(T) });
    };
    const out: string[] = [];
    for (const wall of [Date.UTC(2020, 0, 1), Date.UTC(2031, 5, 6, 12), T + 86_400_000]) { setSystemTime(new Date(wall)); out.push(await run()); }
    expect(new Set(out).size).toBe(1);
    const snap = JSON.parse(out[0]).s as Quote[];
    for (const x of snap.filter((x) => x.source !== "chainlink")) expect(x.tsMs).toBe(T);
  });
  test("R7 no file under src/prices reads the wall clock", () => {
    const dir = join(import.meta.dir, "../../src/prices");
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), "utf8")).not.toMatch(/Date\.now\(|new Date\(|performance\.now/);
  });
});
