// D32 follow-up: protect's high-water mark re-bases after a split or reverse split (uiMultiplier change), so a split
// never looks like a crash.
import { describe, expect, test } from "bun:test";
import { compile, propose } from "../rules";
import { parseMandate } from "../parse";
import { view } from "./helpers";

const T0 = Date.UTC(2026, 10, 16, 15, 0);
const rules = () => compile(parseMandate("protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] }, T0, "testnet"));
const exp = { NVDA: 5_000 };

describe("D32 protect after a split", () => {
  test("d32: a 2:1 split (price 100 -> 50, multiplier 1 -> 2) opens no hedge", () => {
    const r = rules();
    let s = propose(r, view(T0, { prices: { NVDA: 100 }, stockExposureUsd: exp, multipliers: { NVDA: 1 } }), {}).state;
    const out = propose(r, view(T0 + 1, { prices: { NVDA: 50 }, stockExposureUsd: exp, multipliers: { NVDA: 2 } }), s);
    expect(out.intents).toHaveLength(0);
    s = out.state;
    // a real 10% drop after the split still hedges
    const drop = propose(r, view(T0 + 2, { prices: { NVDA: 44.9 }, stockExposureUsd: exp, multipliers: { NVDA: 2 } }), s);
    expect(drop.intents).toHaveLength(1);
    expect(drop.intents[0]).toMatchObject({ side: "short", reduceOnly: false });
  });

  test("d32: a 1:4 reverse split (price 20 -> 80) re-bases the mark, so a later 10% drop is still caught", () => {
    const r = rules();
    let s = propose(r, view(T0, { prices: { NVDA: 20 }, stockExposureUsd: exp, multipliers: { NVDA: 1 } }), {}).state;
    s = propose(r, view(T0 + 1, { prices: { NVDA: 80 }, stockExposureUsd: exp, multipliers: { NVDA: 0.25 } }), s).state;
    const drop = propose(r, view(T0 + 2, { prices: { NVDA: 71.9 }, stockExposureUsd: exp, multipliers: { NVDA: 0.25 } }), s);
    expect(drop.intents).toHaveLength(1);
  });

  test("d32: no multiplier in the view keeps the old behaviour", () => {
    const r = rules();
    const s = propose(r, view(T0, { prices: { NVDA: 100 }, stockExposureUsd: exp }), {}).state;
    expect(propose(r, view(T0 + 1, { prices: { NVDA: 89 }, stockExposureUsd: exp }), s).intents).toHaveLength(1);
  });
});
