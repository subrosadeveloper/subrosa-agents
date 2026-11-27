// A venue read that fails leaves that venue's holdings UNKNOWN, never empty or zero: the weekend hedge and protect
// hedge what was read and report the unread venues, and "nothing left to protect" needs every venue read.
import { describe, expect, test } from "bun:test";
import { heldStockExposure } from "../markets";
import { parseMandate } from "../parse";
import { compile } from "../rules";
import { et, view } from "./helpers";

const FRI_CLOSE = et("2026-11-13", 16);

describe("holdings on an unread venue are unknown", () => {
  test("heldStockExposure counts only the venues that were read", () => {
    const pos = { "hl-tradexyz|NVDA": 3_000, "hl-kinetiq|NVDA": 2_000, "hl-kinetiq|TSLA": 1_000 };
    expect(heldStockExposure(pos)).toEqual({ NVDA: 5_000, TSLA: 1_000 });
    expect(heldStockExposure(pos, ["hl-kinetiq"])).toEqual({ NVDA: 3_000 });
  });

  test("weekend hedge: one venue unread -> hedges the known part and reports the unread venue", () => {
    const [r] = compile(parseMandate("weekend-hedge", { hedgeRatio: 0.5, index: "SPX", venue: "hl-tradexyz" }, FRI_CLOSE - 1000));
    const out = r!.evaluate(view(FRI_CLOSE, { stockExposureUsd: { NVDA: 3_000 }, stale: ["hl-kinetiq"] }), r!.initial());
    expect(out.intents).toHaveLength(1);
    expect(out.intents[0]).toMatchObject({ market: "SPX", side: "short", notionalUsd: 1_500, reduceOnly: false });
    expect(out.unknown).toEqual(["hl-kinetiq"]);
    expect(out.next.unknown).toEqual(["hl-kinetiq"]);
  });

  test("weekend hedge: nothing known yet -> no order, reported once a day, and it still hedges once the read returns", () => {
    const [r] = compile(parseMandate("weekend-hedge", { hedgeRatio: 0.5, index: "SPX", venue: "hl-tradexyz" }, FRI_CLOSE - 1000));
    const a = r!.evaluate(view(FRI_CLOSE, { stockExposureUsd: {}, stale: ["hl-kinetiq"] }), r!.initial());
    expect(a.intents).toEqual([]);
    expect(a.unknown).toEqual(["hl-kinetiq"]);
    expect(a.next.doneDate ?? null).toBeNull(); // not marked done: an unread venue is not "nothing to hedge"
    const b = r!.evaluate(view(FRI_CLOSE + 60_000, { stockExposureUsd: {}, stale: ["hl-kinetiq"] }), a.next);
    expect(b.unknown).toBeUndefined();
    const c = r!.evaluate(view(FRI_CLOSE + 120_000, { stockExposureUsd: { NVDA: 4_000 } }), b.next);
    expect(c.intents[0]).toMatchObject({ side: "short", notionalUsd: 2_000 });
    expect(c.unknown).toBeUndefined();
  });

  test("protect: hedges the read part; a hedge is not taken off as 'nothing left' while a venue is unread", () => {
    const t0 = et("2026-11-17", 10);
    const [r] = compile(parseMandate("protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] }, t0 - 1000), "hl-tradexyz");
    const s0 = r!.evaluate(view(t0, { prices: { NVDA: 100 }, stockExposureUsd: { NVDA: 500 } }), r!.initial()).next;
    const open = r!.evaluate(view(t0 + 60_000, { prices: { NVDA: 89 }, stockExposureUsd: { NVDA: 500 }, stale: ["hl-kinetiq"] }), s0);
    expect(open.intents[0]).toMatchObject({ market: "NVDA", side: "short", notionalUsd: 500 });
    expect(open.unknown).toEqual(["hl-kinetiq"]);
    // the read venue now shows no NVDA, the other is unread: the hedge holds (no close)
    const hold = r!.evaluate(view(t0 + 120_000, { prices: { NVDA: 89 }, stockExposureUsd: {}, stale: ["hl-kinetiq"], positions: { "hl-tradexyz|NVDA": -500 }, own: { [r!.id]: { opened: 500, closed: 0, inFlight: false } } }), open.next);
    expect(hold.intents.filter((i) => i.reduceOnly)).toEqual([]);
    expect(hold.next.hedged).toBe(true);
  });
});
