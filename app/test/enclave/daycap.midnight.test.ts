// Day cap across UTC midnight: parents decided at 23:58 UTC slice into children that are sent after midnight, next to
// full-cap decisions on the new day. New-risk USD actually sent per master per UTC day (the day of the send, as the
// vault counts it) must stay <= dayCapUsd on both days; reduce-only orders are never held back by the cap.
import { describe, expect, test } from "bun:test";
import { brand } from "../../../sdk/src/brands/active";
import type { Intent } from "../../../sdk/src/policy";
import { utcDay } from "../../src/enclave/canon";
import { sliceSeed } from "../../src/enclave/engine";
import { MemorySealer } from "../../src/enclave/sealer";
import { venueMarketId } from "../../src/mandate/markets";
import type { TickResult } from "../../src/enclave/runner";
import { addMaster, makeEnv, MIN, venueOf } from "./helpers";

const P = brand.policy;
const D0 = Date.UTC(2026, 10, 18, 23, 58); // Wednesday 18:58 ET (post), the new day starts at 19:00 ET (post)
const MARKETS = ["NVDA", "TSLA", "AAPL", "MSFT"];
const intent = (market: string, side: "long" | "short", usd: number, reduceOnly = false): Intent =>
  ({ venue: "hl-tradexyz", market, side, notionalUsd: usd, leverage: 1, reduceOnly, maintMarginFrac: 0.05 });

describe("day cap across UTC midnight", () => {
  test("(c) 23:58 parents with children after midnight + a full-cap new day: sent per UTC day <= cap", async () => {
    const env = await makeEnv({ equity: 60_000, sealer: new MemorySealer(new Uint8Array(32).fill(3)) });
    const m = await addMaster(env, D0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 50_000, venue: "hl-tradexyz" }, "hl-tradexyz", "0x00000000000000000000000000000000000c0ffe");
    // private hooks: drive decideOne directly so the test controls each intent and its decision time
    const r = env.runner as unknown as { decideOne: (...a: unknown[]) => Promise<void>; configHashP: Promise<`0x${string}`> };
    const res: TickResult = { nowMs: 0, masters: 0, intents: 0, allow: 0, clip: 0, reject: 0, sent: 0, failed: 0, cancelled: 0 };
    const gates = { killed: false, readFailed: {}, expired: {}, skew: () => false };
    const decideMany = async (nowMs: number, n: number, usd: number) => {
      const cfg = await r.configHashP, seed = sliceSeed(env.runner.seedKeyForReplay, m, nowMs);
      for (let i = 0; i < n; i++) await r.decideOne(env.runner.master(m)!, intent(MARKETS[i % MARKETS.length], "long", usd), nowMs, cfg, seed, gates, res);
    };
    const sentByDay = new Map<string, number>();
    let seen = 0, ro = 0;
    const tick = async (nowMs: number) => {
      await env.runner.tick(nowMs);
      const v = venueOf(env, m);
      for (const o of v.orders.slice(seen)) {
        if (o.reduceOnly) { ro++; continue; }
        sentByDay.set(utcDay(nowMs), (sentByDay.get(utcDay(nowMs)) ?? 0) + o.usd);
      }
      seen = v.orders.length;
    };

    await tick(D0); //                                     reads the venue (equity) and opens the config hash
    env.runner.master(m)!.mandate = null; // only the intents below are decided (after the first read: a master with
    //                                       no mandate and nothing queued is not read at all)
    await decideMany(D0, 4, P.maxOrderUsd); //             half the cap decided at 23:58
    await tick(D0 + MIN);
    await decideMany(D0 + MIN, 12, P.maxOrderUsd); //      the rest (and more) at 23:59: children spill past midnight
    await tick(D0 + MIN + 1);
    const D1 = D0 + 2 * MIN; //                            00:00 UTC, the new day
    await decideMany(D1, 12, P.maxOrderUsd); //            full-cap decisions on the new day, before the late children go
    for (let t = D1; t <= D1 + 10 * MIN; t += MIN) await tick(t);

    // the scenario is real: some child planned before midnight was due on the new day's first tick
    const sends = (await env.log.verified(utcDay(D1))).filter((e) => e.kind === "send").map((e) => e.venueResults[0] as { atMs: number; ok: boolean; code?: string });
    const late = sends.filter((x) => utcDay(x.atMs) === utcDay(D0));
    expect(late.length).toBeGreaterThan(0);

    const day0 = sentByDay.get(utcDay(D0)) ?? 0, day1 = sentByDay.get(utcDay(D1)) ?? 0;
    console.log(`midnight: day0=${day0.toFixed(2)} day1=${day1.toFixed(2)} lateChildren=${late.length} lateSent=${late.filter((x) => x.ok).length} dayCapDrops=${sends.filter((x) => x.code === "day_cap").length}`);
    expect(day0).toBeLessThanOrEqual(P.dayCapUsd + 0.005);
    expect(day1).toBeLessThanOrEqual(P.dayCapUsd + 0.005);
    expect(day0 + day1).toBeGreaterThan(P.dayCapUsd); // both days were actually pressed

    // closing is never blocked by the cap, even with the new day full
    const nvda = venueMarketId("testnet", "hl-tradexyz", "NVDA")!;
    const held = venueOf(env, m).pos.get(nvda) ?? 0;
    expect(held).toBeGreaterThan(0);
    const t2 = D1 + 11 * MIN;
    await r.decideOne(env.runner.master(m)!, intent("NVDA", "short", held, true), t2, await r.configHashP, sliceSeed(env.runner.seedKeyForReplay, m, t2), gates, res);
    for (let t = t2; t <= t2 + 10 * MIN; t += MIN) await tick(t);
    expect(ro).toBeGreaterThan(0);
    expect(venueOf(env, m).pos.get(nvda) ?? 0).toBeCloseTo(0, 2);
  });
});
