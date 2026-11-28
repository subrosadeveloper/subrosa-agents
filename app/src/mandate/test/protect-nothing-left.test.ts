// P-H-01 (port review r1, from poc/P-H/ph-01-protect-nothing-left.test.ts): in the production (strict) view a protect
// hedge is taken off as "nothing left" once the holding is gone and every venue was read. The runner now writes an
// explicit 0 for each stock a read venue lists, so `known` means "read", not "held"; an unread venue still blocks it.
import { describe, expect, test } from "bun:test";
import { heldStockExposure } from "../markets";
import { parseMandate } from "../parse";
import { compile } from "../rules";
import { et, view } from "./helpers";

describe("P-H-01 protect hedge after the holding is sold", () => {
  const t0 = et("2026-11-17", 10);
  const [r] = compile(parseMandate("protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] }, t0 - 1000));
  const s0 = r!.evaluate(view(t0, { strict: true, highs20d: { NVDA: 100 }, prices: { NVDA: 100 }, stockExposureUsd: { NVDA: 500 } }), r!.initial()).next;
  const open = r!.evaluate(view(t0 + 60_000, { strict: true, highs20d: { NVDA: 100 }, prices: { NVDA: 89 }, stockExposureUsd: { NVDA: 500 } }), s0);
  const positions = { "hl-tradexyz|NVDA": -500 };
  const own = { [r!.id]: { opened: 500, closed: 0, inFlight: false } };
  const read = { network: "mainnet" as const, venues: ["hl-tradexyz", "hl-kinetiq", "hl-core"] };

  test("every venue read and none held: an explicit 0 for each listed stock", () => {
    expect(heldStockExposure(positions, [], read)).toMatchObject({ NVDA: 0, TSLA: 0 });
    expect(heldStockExposure({ "hl-tradexyz|NVDA": 300 }, [], read).NVDA).toBe(300);
    // a venue not read gets no entry: unknown, never zero
    expect(heldStockExposure(positions, ["hl-tradexyz"], read)).toEqual({});
  });
  test("strict (production): holding gone, all venues read -> one reduce-only close", () => {
    expect(open.next.hedged).toBe(true);
    const out = r!.evaluate(view(t0 + 120_000, { strict: true, highs20d: { NVDA: 100 }, prices: { NVDA: 89 }, stockExposureUsd: heldStockExposure(positions, [], read), positions, own }), open.next);
    expect(out.intents.filter((i) => i.reduceOnly).length).toBe(1);
  });
  test("strict, the venue was not read: no decision (holdings unknown)", () => {
    const out = r!.evaluate(view(t0 + 120_000, { strict: true, highs20d: { NVDA: 100 }, prices: { NVDA: 89 }, stockExposureUsd: heldStockExposure(positions, ["hl-tradexyz"], read), positions, own, stale: ["hl-tradexyz"] }), open.next);
    expect(out.intents.length).toBe(0);
  });
});
