// RC13 (r1-policy-04): a rule closes the size held on its own venue, not the cross-venue net.
import { describe, expect, test } from "bun:test";
import { compile, propose } from "../rules";
import { parseMandate } from "../parse";
const posKey = (v: string, m: string) => `${v}|${m}`; // the documented MarketView key
import { view } from "./helpers";

const T0 = Date.UTC(2026, 10, 16, 15, 0);

describe("RC13 rule positions per venue", () => {
  test("rc13: protect closes exactly its own venue's short when another venue is long the same symbol", () => {
    const m = parseMandate("protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] }, T0, "testnet");
    const rules = compile(m);
    let s = propose(rules, view(T0, { prices: { NVDA: 100 }, stockExposureUsd: { NVDA: 500 } }), {}).state;
    const opened = propose(rules, view(T0 + 60_000, { prices: { NVDA: 89 }, stockExposureUsd: { NVDA: 500 } }), s);
    expect(opened.intents.length).toBe(1);
    const venue = opened.intents[0].venue;
    const other = venue === "hl-tradexyz" ? "hl-kinetiq" : "hl-tradexyz";
    const positions = { [posKey(venue, "NVDA")]: -450, [posKey(other, "NVDA")]: 2_000 };
    // the hedge's own 500 filled (read back by clientId); its venue now holds -450: the close is the smaller, on that venue
    const own = { [rules[0]!.id]: { opened: 500, closed: 0, inFlight: false } };
    const close = propose(rules, view(T0 + 120_000, { prices: { NVDA: 99 }, stockExposureUsd: { NVDA: 500 }, positions, own }), opened.state);
    expect(close.intents).toHaveLength(1);
    expect(close.intents[0]).toMatchObject({ venue, reduceOnly: true, side: "long", notionalUsd: 450 });
  });
});
