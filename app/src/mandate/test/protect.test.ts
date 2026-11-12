// R4: Protect fires exactly at the threshold, never twice for a stock while its hedge is open, and closes on recovery.
import { describe, expect, test } from "bun:test";
import type { Intent } from "../../../../sdk/src/policy";
import { parseMandate } from "../parse";
import { compile, propose, type RuleState } from "../rules";
import { MIN, SimVenue, view } from "./helpers";

const T0 = 1_790_000_000_000;

function walk(prices: number[], opts: { drop?: number; exposure?: (i: number) => number; stock?: string } = {}) {
  const stock = opts.stock ?? "NVDA";
  const m = parseMandate("protect", { dropPct: opts.drop ?? 10, stocks: [stock] }, T0);
  const rules = compile(m);
  let s: Record<string, RuleState> = {};
  const per: Intent[][] = [];
  const venue = new SimVenue(rules);
  prices.forEach((p, i) => {
    const r = propose(rules, view(T0 + i * MIN, { prices: { [stock]: p }, stockExposureUsd: { [stock]: opts.exposure ? opts.exposure(i) : 8000 }, ...venue.view() }), s);
    s = r.state;
    per.push(r.intents);
    venue.fill(r.intents);
  });
  return per;
}

describe("R4 protect", () => {
  test("does not trigger one cent above the threshold, triggers exactly at it", () => {
    expect(walk([100, 90.01]).flat()).toEqual([]);
    const at = walk([100, 90]);
    expect(at[1]).toEqual([{ venue: "hl-tradexyz", market: "NVDA", side: "short", notionalUsd: 4000, leverage: 1, reduceOnly: false, maintMarginFrac: 0.05 }]);
  });

  test("threshold follows the high since start", () => {
    const got = walk([100, 120, 109, 108]);
    expect(got[2]).toEqual([]);
    expect(got[3].length).toBe(1); // 120 x 0.9 = 108
  });

  test("never twice while the hedge is open, however far it keeps falling", () => {
    const got = walk([100, 90, 85, 70, 60, 50, 89, 94]);
    const opens = got.flat().filter((i) => !i.reduceOnly);
    expect(opens.length).toBe(1);
    expect(got.slice(2, 7).flat()).toEqual([]);
  });

  test("closes reduce-only once price recovers above high x (1 - drop/2)", () => {
    const got = walk([100, 90, 95, 95.01]);
    expect(got[2]).toEqual([]); // exactly 95 is not above
    expect(got[3]).toMatchObject([{ market: "NVDA", side: "long", reduceOnly: true, notionalUsd: 4000 }]);
  });

  test("closes when exposure goes to zero", () => {
    const got = walk([100, 90, 89, 88], { exposure: (i) => (i >= 3 ? 0 : 8000) });
    expect(got[3]).toMatchObject([{ reduceOnly: true, side: "long" }]);
  });

  test("simplification 2: an open that never fills is tried 3 times (backoff 1, 2 min), then given up; never taken off", () => {
    const m = parseMandate("protect", { dropPct: 10, stocks: ["NVDA"] }, T0);
    const rules = compile(m);
    let s: Record<string, RuleState> = {};
    const opens: number[] = [];
    for (let i = 0; i < 40; i++) {
      const r = propose(rules, view(T0 + i * MIN, { prices: { NVDA: i === 0 ? 100 : i < 35 ? 89 : 99 }, stockExposureUsd: { NVDA: 8000 } }), s);
      s = r.state;
      for (const x of r.intents) { expect(x.reduceOnly).toBe(false); opens.push(i); }
    }
    expect(opens).toEqual([1, 2, 4]); // first open, then re-sends after 1 and 2 min; HEDGE_MAX_TRIES = 3
    expect(Object.values(s)[0]!.hedged).toBe(false); // recovered with nothing open: cleared, no close
    expect(Object.values(s)[0]!.gaveUp).toBeUndefined(); // the event ended: the next drop starts afresh
  });

  test("can hedge again after a close, on a new drop", () => {
    const got = walk([100, 90, 96, 90]);
    expect(got.flat().map((i) => i.reduceOnly)).toEqual([false, true, false]);
  });

  test("one rule per stock; each stock hedged independently", () => {
    const m = parseMandate("protect", { dropPct: 5, stocks: ["NVDA", "TSLA"] }, T0);
    const rules = compile(m);
    expect(rules.map((r) => r.id.split(":").slice(1).join(":"))).toEqual(["protect:NVDA", "protect:TSLA"]);
    const venue = new SimVenue(rules);
    let r = propose(rules, view(T0, { prices: { NVDA: 100, TSLA: 100 }, stockExposureUsd: { NVDA: 1000, TSLA: 1000 } }), {});
    r = propose(rules, view(T0 + MIN, { prices: { NVDA: 95, TSLA: 99 }, stockExposureUsd: { NVDA: 1000, TSLA: 1000 } }), r.state);
    expect(r.intents.map((i) => i.market)).toEqual(["NVDA"]);
    venue.fill(r.intents);
    r = propose(rules, view(T0 + 2 * MIN, { prices: { NVDA: 94, TSLA: 95 }, stockExposureUsd: { NVDA: 1000, TSLA: 1000 }, ...venue.view() }), r.state);
    expect(r.intents.map((i) => i.market)).toEqual(["TSLA"]);
  });

  test("r3-r3_runner_policy-02: a stale venue holds the hedge; recovery is decided on the next fresh read", () => {
    const m = parseMandate("protect", { dropPct: 10, stocks: ["NVDA"] }, T0);
    const rules = compile(m);
    const venue = new SimVenue(rules);
    let r = propose(rules, view(T0, { prices: { NVDA: 100 }, stockExposureUsd: { NVDA: 8000 } }), {});
    r = propose(rules, view(T0 + MIN, { prices: { NVDA: 89 }, stockExposureUsd: { NVDA: 8000 } }), r.state);
    venue.fill(r.intents);
    const stale = r.intents[0]!.venue;
    r = propose(rules, view(T0 + 2 * MIN, { prices: { NVDA: 99 }, stockExposureUsd: { NVDA: 8000 }, positions: {}, own: {}, stale: [stale] }), r.state);
    expect(r.intents).toEqual([]);
    expect(Object.values(r.state)[0]!.hedged).toBe(true);
    r = propose(rules, view(T0 + 3 * MIN, { prices: { NVDA: 99 }, stockExposureUsd: { NVDA: 8000 }, ...venue.view() }), r.state);
    expect(r.intents).toMatchObject([{ reduceOnly: true, side: "long", notionalUsd: 4000 }]);
  });
});
