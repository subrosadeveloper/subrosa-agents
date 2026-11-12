// RC16 (r1-prices-04): freshness is judged on the quote that existed at the tick's nowMs, not on whatever the poll
// loop ingested mid-tick. A poll landing mid-tick must not make a late master's quote "from the future".
import { describe, expect, test } from "bun:test";
import { QuoteBook } from "../../src/prices/book";
import { bookFromLog, priceFeeds, replaySink } from "../../src/prices/feed";
import type { ReplayEntry } from "../../src/enclave/replay";
import type { Quote } from "../../src/prices/types";
import { REC_MS } from "./fixtures";

const T = REC_MS;
const hl = (px: number, tsMs: number): Quote => ({ symbol: "NVDA", px, tsMs, source: "hl" });

describe("RC16 tick window (r1-prices-04)", () => {
  test("RC16 a poll lands 9 s into the tick; a late master at the tick's nowMs still sees a fresh quote", async () => {
    const b = new QuoteBook();
    b.ingest(hl(100, T - 1_000), T - 1_000); // the quote in the book when the tick began at T
    const feeds = priceFeeds(b, "mainnet", ["NVDA"]);
    const early = await feeds.snapshot("m1", T);
    expect(early.refuseNewRisk!("hl-tradexyz", "NVDA")).toBeNull();
    b.ingest(hl(101, T + 9_000), T + 9_000); // the poll loop runs while the tick waits on venue reads
    const late = await feeds.snapshot("m40", T);
    expect(late.refuseNewRisk!("hl-tradexyz", "NVDA")).toBeNull();
    expect(late.prices.NVDA).toBe(100); // the price that existed at nowMs, the one a replay at nowMs rebuilds
  });

  test("RC16 the live book at nowMs matches the replayed book at nowMs", async () => {
    const entries: ReplayEntry[] = [];
    const sink = replaySink({ append: async (e: ReplayEntry) => { entries.push(e); } } as never);
    const b = new QuoteBook();
    for (const [px, t] of [[100, T - 1_000], [101, T + 9_000]] as const) { b.ingest(hl(px, t), t); await sink([hl(px, t)], t); }
    const r = bookFromLog(entries, undefined, T);
    expect(b.check("NVDA", T, "hl-tradexyz")).toEqual(r.check("NVDA", T, "hl-tradexyz"));
    expect(b.forReduce("NVDA", T, "hl-tradexyz")).toEqual(r.forReduce("NVDA", T, "hl-tradexyz"));
  });

  test("RC16 at a later nowMs the newest quote is used, and an old one ages out as before", () => {
    const b = new QuoteBook();
    b.ingest(hl(100, T - 1_000), T - 1_000);
    b.ingest(hl(101, T + 9_000), T + 9_000);
    expect(b.forNewRisk("NVDA", T + 9_000, "hl-tradexyz")!.px).toBe(101);
    expect(b.check("NVDA", T + 70_000, "hl-tradexyz").ok).toBe(false);
    expect(b.forReduce("NVDA", T + 70_000, "hl-tradexyz")!.px).toBe(101);
  });
});
