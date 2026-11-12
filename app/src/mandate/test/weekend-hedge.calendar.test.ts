// R3: the weekend hedge opens once at the week's last close and closes at the next trading day's pre-market.
import { describe, expect, test } from "bun:test";
import { regime } from "../../../../sdk/src/calendar";
import type { Intent } from "../../../../sdk/src/policy";
import { parseMandate } from "../parse";
import { compile, propose, type RuleState } from "../rules";
import { HOUR, MIN, et, view } from "./helpers";

function run(from: number, to: number, step = 15 * MIN, exposure = { NVDA: 6000, TSLA: 4000 }) {
  const m = parseMandate("weekend-hedge", { hedgeRatio: 0.5, index: "SPX", venue: "hl-tradexyz" }, from);
  const rules = compile(m);
  let state: Record<string, RuleState> = {};
  const out: { at: number; intent: Intent }[] = [];
  let held = 0;
  for (let t = from; t <= to; t += step) {
    const r = propose(rules, view(t, { stockExposureUsd: exposure, positions: { SPX: held } }), state);
    state = r.state;
    for (const i of r.intents) {
      out.push({ at: t, intent: i });
      held += (i.side === "long" ? 1 : -1) * i.notionalUsd;
    }
  }
  return out;
}

const cases: [name: string, weekStart: string, openAt: number, closeAt: number][] = [
  ["ordinary week (Fri 16:00 -> Mon 04:00)", "2026-11-09", et("2026-11-13", 16), et("2026-11-16", 4)],
  ["Thanksgiving week, Friday early close 13:00", "2026-11-23", et("2026-11-27", 13), et("2026-11-30", 4)],
  ["Good Friday holiday: Thursday close", "2027-03-22", et("2027-03-25", 16), et("2027-03-29", 4)],
  ["Christmas Eve early close, Friday holiday", "2026-12-21", et("2026-12-24", 13), et("2026-12-28", 4)],
  ["Monday holiday (MLK): close on Tuesday pre-market", "2027-01-11", et("2027-01-15", 16), et("2027-01-19", 4)],
];

describe("R3 weekend-hedge.calendar", () => {
  for (const [name, weekStart, openAt, closeAt] of cases) {
    test(name, () => {
      const got = run(et(weekStart, 0), closeAt + 8 * HOUR);
      expect(got.length).toBe(2);
      const [o, c] = got;
      expect(o.at).toBe(openAt);
      expect(o.intent).toMatchObject({ venue: "hl-tradexyz", market: "SPX", side: "short", notionalUsd: 5000, reduceOnly: false });
      expect(regime(o.at)).not.toBe("rth");
      expect(regime(o.at - 15 * MIN)).toBe("rth");
      expect(c.at).toBe(closeAt);
      expect(regime(c.at)).toBe("pre");
      expect(c.intent).toMatchObject({ market: "SPX", side: "long", notionalUsd: 5000, reduceOnly: true });
    });
  }

  test("opens once even with ticks every minute through the weekend", () => {
    const got = run(et("2026-11-13", 15), et("2026-11-16", 10), MIN);
    expect(got.map((g) => g.intent.reduceOnly)).toEqual([false, true]);
  });

  test("no exposure, no hedge", () => {
    expect(run(et("2026-11-09", 0), et("2026-11-17", 0), 15 * MIN, { NVDA: 0, TSLA: 0 })).toEqual([]);
  });

  test("does not open on a Thursday close of an ordinary week", () => {
    const got = run(et("2026-11-12", 9), et("2026-11-13", 15, 45));
    expect(got).toEqual([]);
  });

  test("NDX on testnet maps to hl-tradexyz; SPX on testnet hl-tradexyz is refused (no SP500 there)", () => {
    expect(() => parseMandate("weekend-hedge", { hedgeRatio: 1, index: "NDX", venue: "hl-tradexyz" }, 0, "testnet")).not.toThrow();
    expect(() => parseMandate("weekend-hedge", { hedgeRatio: 1, index: "SPX", venue: "hl-tradexyz" }, 0, "testnet")).toThrow("venue: index_not_listed_on_venue");
    expect(() => parseMandate("weekend-hedge", { hedgeRatio: 1, index: "SPX", venue: "arcus" }, 0, "testnet")).not.toThrow();
  });
});
