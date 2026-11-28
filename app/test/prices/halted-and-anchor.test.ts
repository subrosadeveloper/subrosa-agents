// P-H-02 / P-H-03 (port review r1): a single-source jump stands once its anchor is older than maxAgeMs (and the
// pending run is cleared); a deployer-halted HIP-3 market (listed, no book) is never open or fresh for new risk, and
// the feed names it as halted.
import { describe, expect, test } from "bun:test";
import { QuoteBook } from "../../src/prices/book";
import { priceFeeds } from "../../src/prices/feed";
import { parseHl } from "../../src/prices/sources";
import type { Quote } from "../../src/prices/types";
import { REC_MS } from "./fixtures";

const T = REC_MS;
const q = (o: Partial<Quote>): Quote => ({ symbol: "NVDA", px: 100, tsMs: T, source: "hl", instrument: "NVDA", open: true, ...o });

describe("single-source jump with a stale anchor", () => {
  test("a jump is held while the anchor is live, stands once the anchor is older than maxAgeMs, and clears the run", () => {
    const b = new QuoteBook();
    b.ingest(q({}), T);
    expect(b.ingest(q({ px: 150, tsMs: T + 1_000 }), T + 1_000).reason).toBe("jump");
    expect(b.ingest(q({ px: 150, tsMs: T + 2_000 }), T + 2_000).reason).toBe("jump");
    expect((b as unknown as { pending: Map<string, unknown> }).pending.size).toBe(1);
    // the anchor (T) is now older than 60 s: the next quote is taken as is
    expect(b.ingest(q({ px: 160, tsMs: T + 60_001 }), T + 60_001).accepted).toBe(true);
    expect((b as unknown as { pending: Map<string, unknown> }).pending.size).toBe(0);
    expect(b.check("NVDA", T + 60_001, "hl-tradexyz")).toMatchObject({ ok: true });
    // a new jump from the new anchor needs its own run again
    expect(b.ingest(q({ px: 250, tsMs: T + 61_000 }), T + 61_000).reason).toBe("jump");
  });
});

describe("P-H-03 a deployer-halted market", () => {
  const live = (o: Record<string, unknown>) => [{ universe: [{ name: "xyz:NVDA" }] }, [{ markPx: "100", oraclePx: "100", ...o }]];
  test("listed with no book (midPx and impactPxs null): a halted, closed quote", () => {
    expect(parseHl(live({ midPx: null, impactPxs: null }), "mainnet", ["NVDA"], T)).toEqual([{ symbol: "NVDA", px: 100, tsMs: T, source: "hl", instrument: "NVDA", open: false, halted: true }]);
    expect(parseHl(live({ midPx: "100.1", impactPxs: ["100", "100.2"] }), "mainnet", ["NVDA"], T)[0]).toMatchObject({ open: true });
    expect(parseHl(live({ midPx: "100.1", impactPxs: ["100", "100.2"] }), "mainnet", ["NVDA"], T)[0]!.halted).toBeUndefined();
  });
  test("re-read every round with a fresh time, it is still never fresh: new risk refused, reduce price kept, feed says halted", async () => {
    const b = new QuoteBook();
    for (const t of [T, T + 15_000, T + 30_000]) for (const x of parseHl(live({ midPx: null, impactPxs: null }), "mainnet", ["NVDA"], t)) b.ingest(x, t);
    expect(b.forNewRisk("NVDA", T + 30_000, "hl-tradexyz")).toBeNull();
    expect(b.forReduce("NVDA", T + 30_000, "hl-tradexyz")!.px).toBe(100);
    const snap = await priceFeeds(b, "mainnet", ["NVDA"]).snapshot("0xabc", T + 30_000);
    expect(snap.halted).toEqual(["NVDA"]);
    expect(snap.prices.NVDA).toBe(100);
    expect(snap.refuseNewRisk!("hl-tradexyz", "NVDA")).not.toBeNull();
  });
});
