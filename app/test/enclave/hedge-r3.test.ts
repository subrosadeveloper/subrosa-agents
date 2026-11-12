// Round 3, simplification 2: the hedge lifecycle is edge-triggered and capped. A hedge's fill is judged from its own
// client ids (never from the net position), an open is tried at most HEDGE_MAX_TRIES times, a stale venue read makes no
// hedge or recovery decision, and an unfilled open gives its day-cap booking back. Fixed sealer root and master ids:
// the slicer's plan depends on both, and these tests need a known one-child plan.
import { describe, expect, test } from "bun:test";
import { venueMarketId } from "../../src/mandate/markets";
import { MemorySealer } from "../../src/enclave/sealer";
import { addMaster, makeEnv, venueOf, MIN, type Env } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0); // Tuesday 10:00 ET
const DAY = "2026-11-17";
const NVDA = venueMarketId("testnet", "hl-tradexyz", "NVDA")!;
const ONE_CHILD = "0x0000000000000000000000000000000000000016" as const; // plans a single child for these hedges
const ROOT = new Uint8Array(32).fill(7);

const opens = async (env: Env) => (await env.log.verified(DAY)).filter((e) => e.kind === "decide" && e.inputs?.intent?.reduceOnly === false);
const booked = (env: Env, m: string) => Object.values(env.runner.master(m)!.newRiskByDay).reduce((a, b) => a + b, 0);

async function protect(params: { coverRatio: number; exposure: number }, mode?: "nofill" | "nomatch") {
  const env = await makeEnv({ sealer: new MemorySealer(ROOT) });
  const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 10, coverRatio: params.coverRatio, stocks: ["NVDA"] }, "hl-tradexyz", ONE_CHILD);
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: params.exposure } };
  await env.runner.tick(T0);
  const hl = venueOf(env, m);
  if (mode) hl.mode = mode;
  return { env, m, hl };
}

describe("r3-r3_runner_policy-01 a hedge's fill is judged by its own client ids", () => {
  test("user long +20,000, hedge 6,400: one decision is sold, never re-sent while the net stays long", async () => {
    const { env, hl } = await protect({ coverRatio: 0.8, exposure: 8_000 });
    hl.pos.set(NVDA, 20_000);
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 120; i++) await env.runner.tick(T0 + i * MIN);
    const sold = hl.orders.filter((o) => !o.reduceOnly && o.side === "sell").reduce((a, o) => a + o.usd, 0);
    expect((await opens(env)).length).toBe(1);
    expect(sold).toBeGreaterThan(0);
    expect(sold).toBeLessThanOrEqual(6_400);
  });

  test("a venue that never fills: the open is tried 3 times, then the rule gives up and says so", async () => {
    const { env, m } = await protect({ coverRatio: 1, exposure: 2_000 }, "nofill");
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 240; i++) await env.runner.tick(T0 + i * MIN);
    expect((await opens(env)).length).toBe(3);
    const notices = (env.runner as unknown as { hedgeNotices?: (m: string) => string[] }).hedgeNotices?.(m) ?? [];
    expect(notices.length).toBe(1);
  });
});

describe("r3-r3_runner_policy-04 an unfilled hedge open gives its day-cap booking back", () => {
  for (const mode of ["nomatch", "nofill"] as const) {
    test(`${mode}: every open unfilled leaves nothing booked on the day cap`, async () => {
      const { env, m } = await protect({ coverRatio: 1, exposure: 2_000 }, mode);
      env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
      for (let i = 1; i <= 10; i++) await env.runner.tick(T0 + i * MIN);
      expect((await opens(env)).length).toBeGreaterThan(1);
      expect(booked(env, m)).toBe(0);
    });
  }

  test("a filled open keeps its booking (the day cap still counts what was sent)", async () => {
    const { env, m, hl } = await protect({ coverRatio: 1, exposure: 2_000 });
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 10; i++) await env.runner.tick(T0 + i * MIN);
    expect(hl.pos.get(NVDA)).toBe(-2_000);
    expect(booked(env, m)).toBeGreaterThanOrEqual(2_000);
  });
});

describe("r3-r3_runner_policy-02 a failed venue read makes no hedge or recovery decision", () => {
  test("read fails on the tick after the open while the price recovers: the short is still closed", async () => {
    const { env, m, hl } = await protect({ coverRatio: 1, exposure: 2_000 });
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    await env.runner.tick(T0 + MIN);
    expect(hl.pos.get(NVDA)).toBe(-2_000); // one child, sent on the decision tick
    hl.readFails = true;
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 99 } };
    for (let i = 2; i <= 4; i++) await env.runner.tick(T0 + i * MIN);
    hl.readFails = false;
    for (let i = 5; i <= 10; i++) await env.runner.tick(T0 + i * MIN);
    expect(hl.pos.get(NVDA) ?? 0).toBe(0);
    expect(hl.orders.filter((o) => !o.reduceOnly).length).toBe(1); // never a second short
    expect(Object.values(env.runner.master(m)!.ruleState).every((s) => s.hedged === false)).toBe(true);
  });

  test("a drop seen only while the venue read fails decides nothing: no try is spent, the hedge opens once reads return", async () => {
    const { env, m, hl } = await protect({ coverRatio: 1, exposure: 2_000 });
    hl.readFails = true;
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
    for (let i = 1; i <= 6; i++) await env.runner.tick(T0 + i * MIN);
    expect((await opens(env)).length).toBe(0); // no decision at all on a stale book
    hl.readFails = false;
    for (let i = 7; i <= 12; i++) await env.runner.tick(T0 + i * MIN);
    expect(hl.pos.get(NVDA)).toBe(-2_000);
    expect(env.runner.hedgeNotices(m)).toEqual([]);
  });
});
