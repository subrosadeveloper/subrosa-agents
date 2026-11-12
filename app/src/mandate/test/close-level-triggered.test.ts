// RC5 (r1-policy-02), simplification 2: a hedge close is re-sent every tick until the hedge's own close fills cover
// what it filled, or a fresh read shows no short left. Its size is what the hedge itself filled, never the net.
import { describe, expect, test } from "bun:test";
import { compile, propose } from "../rules";
import { parseMandate } from "../parse";
import { view } from "./helpers";

const T0 = Date.UTC(2026, 10, 16, 15, 0);

describe("RC5 closes retry until done", () => {
  test("rc5: protect re-emits the reduce-only close at 99, 105 and 120 while its close has not filled, then stops once flat", () => {
    const rules = compile(parseMandate("protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] }, T0, "testnet"));
    const id = rules[0]!.id;
    const exp = { NVDA: 500 };
    const own = (closed: number) => ({ [id]: { opened: 500, closed, inFlight: false } });
    let s = propose(rules, view(T0, { prices: { NVDA: 100 }, stockExposureUsd: exp }), {}).state;
    s = propose(rules, view(T0 + 1, { prices: { NVDA: 89 }, stockExposureUsd: exp }), s).state;
    let out = propose(rules, view(T0 + 2, { prices: { NVDA: 99 }, stockExposureUsd: exp, positions: { NVDA: -500 }, own: own(0) }), s);
    expect(out.intents).toHaveLength(1);
    for (const [i, px] of [105, 120].entries()) {
      out = propose(rules, view(T0 + 3 + i, { prices: { NVDA: px }, stockExposureUsd: exp, positions: { NVDA: -500 }, own: own(0) }), out.state);
      expect(out.intents).toHaveLength(1);
      expect(out.intents[0]).toMatchObject({ reduceOnly: true, side: "long", notionalUsd: 500 });
    }
    out = propose(rules, view(T0 + 9, { prices: { NVDA: 120 }, stockExposureUsd: exp, positions: {}, own: own(500) }), out.state);
    expect(out.intents).toHaveLength(0);
    out = propose(rules, view(T0 + 10, { prices: { NVDA: 120 }, stockExposureUsd: exp, positions: {}, own: own(500) }), out.state);
    expect(out.intents).toHaveLength(0);
  });

  test("a user's own short on the same market is never closed: the close is the hedge's own fill", () => {
    const rules = compile(parseMandate("protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] }, T0, "testnet"));
    const id = rules[0]!.id;
    const exp = { NVDA: 500 };
    let s = propose(rules, view(T0, { prices: { NVDA: 100 }, stockExposureUsd: exp }), {}).state;
    s = propose(rules, view(T0 + 1, { prices: { NVDA: 89 }, stockExposureUsd: exp }), s).state;
    const out = propose(rules, view(T0 + 2, { prices: { NVDA: 99 }, stockExposureUsd: exp, positions: { NVDA: -3_500 }, own: { [id]: { opened: 500, closed: 0, inFlight: false } } }), s);
    expect(out.intents).toMatchObject([{ reduceOnly: true, side: "long", notionalUsd: 500 }]);
  });
});
