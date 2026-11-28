// P-H-02 / P-H-03 (port review r1): the weekend hedge on a deployer-halted HIP-3 market. While the market is halted the
// take-off is owed but not re-sent every tick (the rule records "halted"); the first tick it trades again the close
// goes out (closes are never dropped or price-gated).
import { describe, expect, test } from "bun:test";
import type { Intent } from "../../../../sdk/src/policy";
import { parseMandate } from "../parse";
import { compile, propose, type RuleState } from "../rules";
import { HOUR, MIN, SimVenue, et, view } from "./helpers";

function run(from: number, to: number, haltedAt: (t: number) => boolean) {
  const rules = compile(parseMandate("weekend-hedge", { hedgeRatio: 0.5, index: "SPX", venue: "hl-tradexyz" }, from));
  let state: Record<string, RuleState> = {};
  const out: { at: number; intent: Intent }[] = [];
  const states: { at: number; s: RuleState }[] = [];
  const venue = new SimVenue(rules);
  for (let t = from; t <= to; t += 15 * MIN) {
    const r = propose(rules, view(t, { stockExposureUsd: { NVDA: 6000, TSLA: 4000 }, ...venue.view(), ...(haltedAt(t) ? { halted: ["SPX"] } : {}) }), state);
    state = r.state;
    states.push({ at: t, s: Object.values(state)[0]! });
    for (const i of r.intents) out.push({ at: t, intent: i });
    venue.fill(r.intents);
  }
  return { out, states };
}

describe("P-H-03 weekend hedge on a deployer-halted market", () => {
  const openAt = et("2026-11-13", 16), offAt = et("2026-11-16", 4), resume = et("2026-11-16", 10);
  test("halted from Monday 04:00 to 10:00: the close waits (status halted, not re-sent), then goes out at 10:00", () => {
    const { out, states } = run(et("2026-11-09", 0), resume + 4 * HOUR, (t) => t >= offAt && t < resume);
    expect(out.length).toBe(2);
    expect(out[0]).toMatchObject({ at: openAt, intent: { side: "short", reduceOnly: false } });
    expect(out[1]).toMatchObject({ at: resume, intent: { side: "long", reduceOnly: true, notionalUsd: 5000 } });
    const during = states.filter((x) => x.at >= offAt && x.at < resume);
    expect(during.length).toBe(24);
    expect(during.every((x) => x.s.halted === true && x.s.closing === true)).toBe(true);
    expect(states.at(-1)!.s.halted).toBeUndefined();
    expect(states.at(-1)!.s.closing).toBeUndefined();
  });
  test("control: not halted, the close goes out at 04:00", () => {
    const { out } = run(et("2026-11-09", 0), offAt + HOUR, () => false);
    expect(out.map((x) => x.at)).toEqual([openAt, offAt]);
  });
  test("a close already being re-sent waits while halted, and resumes after", () => {
    // the venue refuses the first close (nothing fills), then the market halts for an hour
    const rules = compile(parseMandate("weekend-hedge", { hedgeRatio: 0.5, index: "SPX", venue: "hl-tradexyz" }, et("2026-11-09", 0)));
    const venue = new SimVenue(rules);
    let state: Record<string, RuleState> = {};
    const sent: number[] = [];
    for (let t = et("2026-11-09", 0); t <= offAt + 2 * HOUR; t += 15 * MIN) {
      const halted = t > offAt && t <= offAt + HOUR;
      const r = propose(rules, view(t, { stockExposureUsd: { NVDA: 6000, TSLA: 4000 }, ...venue.view(), ...(halted ? { halted: ["SPX"] } : {}) }), state);
      state = r.state;
      if (r.intents.some((i) => i.reduceOnly)) sent.push(t);
      venue.fill(t === offAt ? [] : r.intents);
    }
    expect(sent[0]).toBe(offAt);
    expect(sent.filter((t) => t > offAt && t <= offAt + HOUR)).toEqual([]);
    expect(sent[1]).toBe(offAt + HOUR + 15 * MIN);
  });
});
