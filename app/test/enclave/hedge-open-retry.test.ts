// r2-r2_policy-02, simplification 2: a hedge open that fails, is dropped or comes back unfilled is re-sent with backoff,
// at most HEDGE_MAX_TRIES opens per event, then the rule gives up and says so; a hedge that never opened is never
// "taken off". Whether it filled is read from its own clientIds.
import { describe, expect, test } from "bun:test";
import { HEDGE_MAX_TRIES } from "../../src/mandate/rules";
import { MemorySealer } from "../../src/enclave/sealer";
import { addMaster, makeEnv as makeEnvAny, venueOf, MIN } from "./helpers";

const FRI_CLOSE = Date.UTC(2026, 10, 20, 21, 0); // Friday 2026-11-20 16:00 ET (last trading day of the week)
const MON_PRE = Date.UTC(2026, 10, 23, 9, 0); //    Monday 04:00 ET
const NVDA_T0 = Date.UTC(2026, 10, 17, 15, 0); //   Tuesday 10:00 ET
const PROTECT = { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] };
const WH = { hedgeRatio: 0.5, index: "NDX", venue: "hl-tradexyz" };
// fixed sealer root and master id: the slicer's plan (child count and gaps) depends on both
const ROOT = new Uint8Array(32).fill(7);
const ID = "0x0000000000000000000000000000000000000016" as const;
const makeEnv = (o: Parameters<typeof makeEnvAny>[0] = {}) => makeEnvAny({ ...o, sealer: new MemorySealer(ROOT) });

describe("r2-policy-02 failed or dropped hedge opens are retried", () => {
  test("policy-02: every weekend-hedge open fails all retries: 3 opens, then it gives up and says so", async () => {
    const env = await makeEnv({ ioTimeoutMs: 50, placeMode: "throw" });
    const m = await addMaster(env, FRI_CLOSE - 1000, "weekend-hedge", WH, "hl-tradexyz", ID);
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: { AAPL: 4_000 } };
    await env.runner.tick(FRI_CLOSE);
    const hl = venueOf(env, m);
    for (let i = 1; i <= 40; i++) await env.runner.tick(FRI_CLOSE + i * MIN);
    hl.mode = "ok";
    for (let i = 41; i <= 120; i++) await env.runner.tick(FRI_CLOSE + i * MIN);
    expect(hl.gross()).toBe(0);
    const decides = (await env.log.verified("2026-11-20")).concat(await env.log.verified("2026-11-21")).filter((e) => e.kind === "decide" && e.inputs?.intent?.reduceOnly === false);
    expect(decides.length).toBe(HEDGE_MAX_TRIES);
    expect(env.runner.hedgeNotices(m).length).toBe(1);
  });

  test("policy-02: a protect open IOC is acknowledged with no fill; once any of it fills the hedge holds, never re-sent", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, NVDA_T0 - 1000, "protect", PROTECT, "hl-tradexyz", ID);
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 500 } };
    await env.runner.tick(NVDA_T0);
    const hl = venueOf(env, m);
    hl.mode = "nofill";
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    await env.runner.tick(NVDA_T0 + MIN);
    expect(hl.gross()).toBe(0);
    hl.mode = "ok";
    for (let i = 2; i <= 60; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(hl.gross()).toBeGreaterThan(0);
    expect(hl.gross()).toBeLessThanOrEqual(500);
    const decides = (await env.log.verified("2026-11-17")).filter((e) => e.kind === "decide" && e.inputs?.intent?.reduceOnly === false);
    expect(decides.length).toBeLessThanOrEqual(2);
    expect(env.runner.hedgeNotices(m)).toEqual([]);
  });

  test("policy-02: a venue that never fills sees exactly HEDGE_MAX_TRIES opens, never one per tick", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, NVDA_T0 - 1000, "protect", PROTECT, "hl-tradexyz", ID);
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } };
    await env.runner.tick(NVDA_T0);
    const hl = venueOf(env, m);
    hl.mode = "nofill";
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 240; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    const decides = (await env.log.verified("2026-11-17")).filter((e) => e.kind === "decide" && e.inputs?.intent?.reduceOnly === false);
    expect(decides.length).toBe(HEDGE_MAX_TRIES);
  });

  test("policy-02: a weekend hedge that never opened is not 'taken off' on Monday (no reduce-only order)", async () => {
    const env = await makeEnv({ placeMode: "nofill" });
    const m = await addMaster(env, FRI_CLOSE - 1000, "weekend-hedge", WH, "hl-tradexyz", ID);
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: { AAPL: 4_000 } };
    await env.runner.tick(FRI_CLOSE);
    const hl = venueOf(env, m);
    for (let i = 1; i <= 60; i++) await env.runner.tick(FRI_CLOSE + i * 10 * MIN);
    for (let i = 0; i <= 10; i++) await env.runner.tick(MON_PRE + i * MIN);
    expect(hl.placed.filter((o) => o.reduceOnly).length).toBe(0);
    expect(env.runner.master(m)!.ruleState[Object.keys(env.runner.master(m)!.ruleState)[0]!]!.openDate).toBe(null);
  });
});
