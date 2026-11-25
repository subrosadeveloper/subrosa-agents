// Day cap across UTC midnight: parents decided at 23:58 UTC slice into children that are sent after midnight, next to
// full-cap decisions on the new day. The vault counts a rolling day (3-hour buckets, the current one plus the 8
// before it), so midnight gives nothing back: every new-risk order the runner sends is replayed here against a copy
// of the vault's own bucket arithmetic (AgentVault._spend) and none may be refused (DayCapHit). Room returns once the
// buckets leave the window, 24 to 27 hours later; reduce-only orders are never held back by the cap.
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
/** AgentVault's rolling day cap, bucket for bucket (contracts/src/AgentVault.sol: BUCKET, SLOTS, _windowUsed, _spend). */
class VaultDayCap {
  static readonly BUCKET_S = 3 * 3600;
  static readonly SLOTS = 9;
  private spent = new Array<number>(VaultDayCap.SLOTS).fill(0);
  private last = 0;
  constructor(private readonly cap: number) {}
  /** Throws DayCapHit exactly when the vault would revert a trade of `usd` at `ms`. */
  spend(usd: number, ms: number): void {
    const cur = Math.floor(ms / 1000 / VaultDayCap.BUCKET_S), S = VaultDayCap.SLOTS;
    let used = 0;
    for (let b = Math.max(cur + 1 - S, 0); b <= this.last; b++) used += this.spent[b % S];
    if (used + usd > this.cap + 0.005) throw new Error(`DayCapHit: ${used.toFixed(2)} used + ${usd.toFixed(2)} > ${this.cap} at ${new Date(ms).toISOString()}`);
    if (cur !== this.last) {
      for (let b = cur - this.last >= S ? cur + 1 - S : this.last + 1; b <= cur; b++) this.spent[b % S] = 0;
      this.last = cur;
    }
    this.spent[cur % S] += usd;
  }
}
const intent = (market: string, side: "long" | "short", usd: number, reduceOnly = false): Intent =>
  ({ venue: "hl-tradexyz", market, side, notionalUsd: usd, leverage: 1, reduceOnly, maintMarginFrac: 0.05 });

describe("day cap across UTC midnight", () => {
  test("(c) 23:58 parents with children after midnight + full-cap decisions after it: the vault's rolling cap never refuses a send", async () => {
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
    const vault = new VaultDayCap(P.dayCapUsd);
    let seen = 0, ro = 0, newRisk = 0;
    const tick = async (nowMs: number) => {
      await env.runner.tick(nowMs);
      const v = venueOf(env, m);
      for (const o of v.orders.slice(seen)) {
        if (o.reduceOnly) { ro++; continue; }
        vault.spend(o.usd, nowMs); // throws where the vault would revert DayCapHit
        newRisk += o.usd;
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
    for (let t = D1; t <= D1 + 5 * MIN; t += MIN) await tick(t);
    await decideMany(D1 + 5 * MIN, 12, P.maxOrderUsd); //   again once the late children have gone: whatever room is left
    for (let t = D1 + 5 * MIN; t <= D1 + 10 * MIN; t += MIN) await tick(t);

    // the scenario is real: some child planned before midnight was due on the new day's first tick
    const sends = (await env.log.verified(utcDay(D1))).filter((e) => e.kind === "send").map((e) => e.venueResults[0] as { atMs: number; ok: boolean; code?: string });
    const late = sends.filter((x) => utcDay(x.atMs) === utcDay(D0));
    expect(late.length).toBeGreaterThan(0);

    const day0 = sentByDay.get(utcDay(D0)) ?? 0, day1 = sentByDay.get(utcDay(D1)) ?? 0;
    console.log(`midnight: day0=${day0.toFixed(2)} day1=${day1.toFixed(2)} lateChildren=${late.length} lateSent=${late.filter((x) => x.ok).length} dayCapDrops=${sends.filter((x) => x.code === "day_cap").length}`);
    // one rolling window holds both sides of midnight: together they stay under the cap, and the cap was pressed
    expect(day0 + day1).toBeLessThanOrEqual(P.dayCapUsd + 0.005);
    expect(day0 + day1).toBeGreaterThan(P.dayCapUsd * 0.9);
    expect(day0).toBeGreaterThan(0);

    // closing is never blocked by the cap, even with the new day full
    const nvda = venueMarketId("testnet", "hl-tradexyz", "NVDA")!;
    const held = venueOf(env, m).pos.get(nvda) ?? 0;
    expect(held).toBeGreaterThan(0);
    const t2 = D1 + 11 * MIN;
    await r.decideOne(env.runner.master(m)!, intent("NVDA", "short", held, true), t2, await r.configHashP, sliceSeed(env.runner.seedKeyForReplay, m, t2), gates, res);
    for (let t = t2; t <= t2 + 10 * MIN; t += MIN) await tick(t);
    expect(ro).toBeGreaterThan(0);
    expect(venueOf(env, m).pos.get(nvda) ?? 0).toBeCloseTo(0, 2);

    // 12 hours on the window is still full: nothing new is sent. Once every bucket has left it (27 hours after the
    // last send, plus the clock allowance) the room is back, and the vault accepts what the runner then sends.
    const before = newRisk;
    const t3 = D1 + 12 * 60 * MIN;
    await decideMany(t3, 12, P.maxOrderUsd);
    for (let t = t3; t <= t3 + 10 * MIN; t += MIN) await tick(t);
    expect(newRisk - before).toBeLessThanOrEqual(P.dayCapUsd - (day0 + day1) + 0.005);
    const mid = newRisk;
    const t4 = D1 + 11 * MIN + (27 * 60 + 10) * MIN;
    await decideMany(t4, 4, P.maxOrderUsd);
    for (let t = t4; t <= t4 + 10 * MIN; t += MIN) await tick(t);
    expect(newRisk - mid).toBeGreaterThan(0);
  });

  test("(d) a booking sealed under the old per-day key counts until its day's last bucket leaves the window", async () => {
    const env = await makeEnv({ equity: 60_000, sealer: new MemorySealer(new Uint8Array(32).fill(4)) });
    const m = await addMaster(env, D0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 50_000, venue: "hl-tradexyz" }, "hl-tradexyz", "0x00000000000000000000000000000000000c0fff");
    const r = env.runner as unknown as { decideOne: (...a: unknown[]) => Promise<void>; configHashP: Promise<`0x${string}`> };
    const res: TickResult = { nowMs: 0, masters: 0, intents: 0, allow: 0, clip: 0, reject: 0, sent: 0, failed: 0, cancelled: 0 };
    const gates = { killed: false, readFailed: {}, expired: {}, skew: () => false };
    await env.runner.tick(D0);
    const st = env.runner.master(m)!;
    st.mandate = null;
    st.newRiskByDay = { [utcDay(D0)]: P.dayCapUsd }; // the whole cap, booked on 2026-11-18 by the old code
    const decideAt = async (t: number) => r.decideOne(st, intent("NVDA", "long", P.maxOrderUsd), t, await r.configHashP, sliceSeed(env.runner.seedKeyForReplay, m, t), gates, res);
    const midnight = D0 + 2 * MIN;
    await decideAt(midnight + 12 * 60 * MIN); //            noon the next day: the old code had a fresh cap here
    expect(res.reject).toBe(1);
    await decideAt(midnight + 24 * 60 * MIN + MIN); //      24 h after the day ended, inside the clock allowance: still counted
    expect(res.reject).toBe(2);
    await decideAt(midnight + 24 * 60 * MIN + 6 * MIN); //  past it: the room is back
    expect(res.allow + res.clip).toBe(1);
  });
});
