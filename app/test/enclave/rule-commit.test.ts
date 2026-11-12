// RC5 (r1-enclave-03, r1-policy-02, r1-prices-03): a rule's state commits only when its intent is accepted, and a close
// is level-triggered: refused, failed or dropped closes are retried until the position reads flat.
import { describe, expect, test } from "bun:test";
import { parseMandate } from "../../src/mandate/parse";
import { addMaster, makeEnv, venueOf, MIN } from "./helpers";

const FRI_CLOSE = Date.UTC(2026, 10, 20, 21, 0); // Friday 2026-11-20 16:00 ET
const NVDA_T0 = Date.UTC(2026, 10, 17, 15, 0); //   Tuesday 10:00 ET
const PROTECT = { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] };

describe("RC5 rule state commits on acceptance", () => {
  test("rc5: a price refusal on the first Friday-close tick does not skip the weekend hedge; it opens on the next fresh tick", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, FRI_CLOSE - 1000, "weekend-hedge", { hedgeRatio: 0.5, index: "NDX", venue: "hl-tradexyz" });
    let stale = true;
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: { AAPL: 4_000 }, refuseNewRisk: () => (stale ? "stale NDX" : null) };
    await env.runner.tick(FRI_CLOSE);
    stale = false;
    for (let i = 1; i <= 30; i++) await env.runner.tick(FRI_CLOSE + i * MIN);
    const hl = venueOf(env, m);
    expect(hl.orders.filter((o) => o.side === "sell").length).toBeGreaterThan(0);
    expect(hl.gross()).toBeGreaterThan(1_000); // 0.5 x 4,000, after the post-close size multiplier
  });

  test("rc5: the venue fails every protect close for 15 minutes; the short still ends flat", async () => {
    const env = await makeEnv({ ioTimeoutMs: 50 });
    const m = await addMaster(env, NVDA_T0 - 1000, "protect", PROTECT);
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } };
    await env.runner.tick(NVDA_T0);
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 30; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    const hl = venueOf(env, m);
    expect(hl.gross()).toBeGreaterThan(0); // hedged
    hl.mode = "throw";
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 99 } };
    for (let i = 31; i <= 45; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(hl.gross()).toBeGreaterThan(0); // still short while the venue is down
    hl.mode = "ok";
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 120 } };
    for (let i = 46; i <= 90; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(hl.gross()).toBe(0);
  });

  test("rc5: replacing the mandate while hedged still closes the old hedge", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, NVDA_T0 - 1000, "protect", PROTECT);
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } };
    await env.runner.tick(NVDA_T0);
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 30; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    const hl = venueOf(env, m);
    expect(hl.gross()).toBeGreaterThan(0);
    await env.runner.setMandate(m, parseMandate("quiet-dip", { watchlist: ["TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, NVDA_T0 + 31 * MIN, "testnet"));
    for (let i = 31; i <= 60; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(hl.pos.get([...hl.pos.keys()].find((k) => k.includes("NVDA"))!) ?? 0).toBe(0);
  });

  test("rc5: a refused quiet-dip piece burns no weekly budget and is retried", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, NVDA_T0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    let refuse = true;
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {}, refuseNewRisk: () => (refuse ? "stale NVDA" : null) };
    await env.runner.tick(NVDA_T0);
    const st = env.runner.master(m)!.ruleState;
    expect(Object.values(st).every((s) => (s as { proposedUsd?: number }).proposedUsd === undefined || (s as { proposedUsd: number }).proposedUsd === 0)).toBe(true);
    refuse = false;
    for (let i = 1; i <= 10; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(venueOf(env, m).orders.length).toBeGreaterThan(0);
  });
});
