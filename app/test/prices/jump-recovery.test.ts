// RC14 (r1-prices-01): the jump filter must recover from a real move over maxJumpPct. A jump stands when another
// source confirms it in the same round, after N consecutive agreeing quotes with no fresh source disagreeing, or
// once the source's own anchor is older than its max age. One bad tick is still dropped.
import { describe, expect, test } from "bun:test";
import { QuoteBook } from "../../src/prices/book";
import { createPriceFeed, bookFromLog, replaySink } from "../../src/prices/feed";
import type { ReplayEntry } from "../../src/enclave/replay";
import type { Quote } from "../../src/prices/types";
import { REC_MS } from "./fixtures";

const T = REC_MS;
const q = (o: Partial<Quote> & { px: number; tsMs: number; source: Quote["source"] }): Quote => ({ symbol: "NVDA", ...o });

/** HL and Arcus both answering NVDA at `px()`; the clock advances 15 s per round. */
function twoSourceFeed(px: () => number, now: () => number, sink?: (qs: Quote[], n: number) => void) {
  return createPriceFeed({ network: "mainnet", symbols: ["NVDA"], chainlink: false, paceMs: 0, sleep: async () => {}, sink,
    fetch: (async (url: string) => {
      if (String(url).includes("hyperliquid")) return Response.json([{ universe: [{ name: "xyz:NVDA" }] }, [{ markPx: String(px()) }]]);
      return Response.json({ markets: [{ marketDisplayName: "NVDA-USD", status: "ONLINE", oraclePrice: String(px() * 1.001), isOutsideRth: false }] });
    }) as typeof fetch }, now);
}

describe("RC14 jump filter recovery (r1-prices-01)", () => {
  test("RC14 a 10:1 split on every source is accepted in the first round after it (same-round confirmation)", async () => {
    let px = 1000, now = T;
    const f = twoSourceFeed(() => px, () => now);
    expect((await f.pollOnce()).length).toBe(2);
    px = 100; now += 15_000;
    const got = await f.pollOnce();
    expect(got.map((x) => x.source).sort()).toEqual(["arcus", "hl"]);
    expect(f.book.forReduce("NVDA", now, "hl-tradexyz")!.px).toBe(100);
    expect(f.book.check("NVDA", now, "hl-tradexyz").ok).toBe(true);
  });

  test("RC14 an HL-only instrument that gaps recovers after 3 consecutive agreeing quotes, never deadlocks", () => {
    const b = new QuoteBook();
    const sp = (px: number, ts: number): Quote => ({ symbol: "SPX", instrument: "SP500", px, tsMs: ts, source: "hl" });
    expect(b.ingest(sp(6000, T), T).accepted).toBe(true);
    expect(b.ingest(sp(4500, T + 15_000), T + 15_000).reason).toBe("jump");
    expect(b.ingest(sp(4510, T + 30_000), T + 30_000).reason).toBe("jump");
    expect(b.ingest(sp(4505, T + 45_000), T + 45_000).accepted).toBe(true);
    expect(b.forReduce("SPX", T + 45_000, "hl-tradexyz")!.px).toBe(4505);
    expect(b.check("SPX", T + 45_000, "hl-tradexyz").ok).toBe(true);
  });

  test("RC14 a source resuming after an outage with a gap over 20% is not blocked by its stale anchor", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    const later = T + 61_000; // the 100 anchor is past maxAgeMs (60 s)
    expect(b.ingest(q({ px: 130, tsMs: later, source: "hl" }), later).accepted).toBe(true);
  });

  test("RC14 one bad tick is still dropped, and N quotes against a fresh disagreeing source never stand", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    for (let i = 1; i <= 5; i++) {
      const t = T + i * 10_000;
      b.ingest(q({ px: 100.1, tsMs: t, source: "arcus", open: true }), t); // arcus stays fresh at the old level
      expect(b.ingest(q({ px: 75, tsMs: t, source: "hl" }), t).reason).toBe("jump");
    }
    expect(b.forReduce("NVDA", T + 50_000, "hl-tradexyz")!.px).toBe(100);
  });

  test("RC14 a retried quote is not counted twice toward the N-quote rule", () => {
    const b = new QuoteBook();
    b.ingest(q({ px: 100, tsMs: T, source: "hl" }), T);
    const j = q({ px: 50, tsMs: T + 1, source: "hl" });
    for (let i = 0; i < 4; i++) expect(b.ingest(j, T + 1).reason).toBe("jump");
  });

  test("RC14 replay rebuilds a book with a jump that stood live", async () => {
    let px = 1000, now = T;
    const entries: ReplayEntry[] = [];
    const sink = replaySink({ append: async (e: ReplayEntry) => { entries.push(e); } } as never);
    const f = twoSourceFeed(() => px, () => now, sink);
    await f.pollOnce();
    px = 100; now += 15_000;
    await f.pollOnce();
    const r = bookFromLog(entries);
    expect(JSON.stringify(r.snapshot())).toBe(JSON.stringify(f.book.snapshot()));
  });
});
