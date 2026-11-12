// r2-r2_policy-02: a hedge open that is planned but fails, is dropped or comes back unfilled at send time is re-sent
// (bounded backoff) until the short reads open; a hedge that never opened is never "taken off".
import { describe, expect, test } from "bun:test";
import { addMaster, makeEnv, venueOf, MIN } from "./helpers";

const FRI_CLOSE = Date.UTC(2026, 10, 20, 21, 0); // Friday 2026-11-20 16:00 ET (last trading day of the week)
const MON_PRE = Date.UTC(2026, 10, 23, 9, 0); //    Monday 04:00 ET
const NVDA_T0 = Date.UTC(2026, 10, 17, 15, 0); //   Tuesday 10:00 ET
const PROTECT = { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] };
const WH = { hedgeRatio: 0.5, index: "NDX", venue: "hl-tradexyz" };

describe("r2-policy-02 failed or dropped hedge opens are retried", () => {
  test("policy-02: every weekend-hedge open child fails all retries; the hedge is open later that evening", async () => {
    const env = await makeEnv({ ioTimeoutMs: 50, placeMode: "throw" });
    const m = await addMaster(env, FRI_CLOSE - 1000, "weekend-hedge", WH);
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: { AAPL: 4_000 } };
    await env.runner.tick(FRI_CLOSE);
    const hl = venueOf(env, m);
    for (let i = 1; i <= 40; i++) await env.runner.tick(FRI_CLOSE + i * MIN);
    expect(hl.gross()).toBe(0);
    hl.mode = "ok";
    for (let i = 41; i <= 120; i++) await env.runner.tick(FRI_CLOSE + i * MIN);
    expect(hl.gross()).toBeGreaterThan(500); // short open (sized after the post-close multiplier)
  });

  test("policy-02: a protect open IOC is acknowledged with no fill; it is re-sent and the hedge opens", async () => {
    // (an unfilled IOC still counts against the day cap, so the holding is small enough for several re-sends)
    const env = await makeEnv();
    const m = await addMaster(env, NVDA_T0 - 1000, "protect", PROTECT);
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 500 } };
    await env.runner.tick(NVDA_T0);
    const hl = venueOf(env, m);
    hl.mode = "nofill";
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 40; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(hl.gross()).toBe(0);
    hl.mode = "ok";
    for (let i = 41; i <= 120; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    // open again (a re-send's slices that land while the book is still dry stay unfilled: a partial short is "open")
    expect(hl.gross()).toBeGreaterThan(0);
  });

  test("policy-02: retries back off: a venue that never fills sees a bounded number of opens, never one per tick", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, NVDA_T0 - 1000, "protect", PROTECT);
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } };
    await env.runner.tick(NVDA_T0);
    const hl = venueOf(env, m);
    hl.mode = "nofill";
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 240; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    const decides = (await env.log.verified("2026-11-17")).filter((e) => e.kind === "decide" && e.inputs?.intent?.reduceOnly === false);
    expect(decides.length).toBeGreaterThan(1); //  re-sent
    expect(decides.length).toBeLessThanOrEqual(16); // 240 ticks, backoff 1..32 min: about 13, never one per tick
  });

  test("policy-02: a weekend hedge that never opened is not 'taken off' on Monday (no reduce-only order)", async () => {
    const env = await makeEnv({ placeMode: "nofill" });
    const m = await addMaster(env, FRI_CLOSE - 1000, "weekend-hedge", WH);
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: { AAPL: 4_000 } };
    await env.runner.tick(FRI_CLOSE);
    const hl = venueOf(env, m);
    for (let i = 1; i <= 60; i++) await env.runner.tick(FRI_CLOSE + i * 10 * MIN);
    for (let i = 0; i <= 10; i++) await env.runner.tick(MON_PRE + i * MIN);
    expect(hl.placed.filter((o) => o.reduceOnly).length).toBe(0);
    expect(env.runner.master(m)!.ruleState[Object.keys(env.runner.master(m)!.ruleState)[0]!]!.openDate).toBe(null);
  });
});
