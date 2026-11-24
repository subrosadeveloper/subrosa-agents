// Runner read hygiene (follow-ups from the venues lane): no venue reads for a master with nothing to do, and an
// abandoned read is aborted and never piles up behind later ticks.
import { describe, expect, test } from "bun:test";
import { addMaster, makeEnv, MockVenue, DAY, MIN, activateAgent, pendingAgent } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);

class HangingVenue extends MockVenue {
  reads = 0; aborted = 0; hang = true;
  async positions(signal?: AbortSignal) {
    this.reads++;
    if (!this.hang) return super.positions();
    return new Promise<never>((_res, rej) => signal?.addEventListener("abort", () => { this.aborted++; rej(new Error("aborted")); }));
  }
}

describe("runner reads", () => {
  test("reads: a master with an agent but no mandate and nothing queued is never read", async () => {
    const env = await makeEnv();
    const m = "0x00000000000000000000000000000000000000a1";
    await pendingAgent(env, m, "hl-tradexyz", T0 - 1000);
    await activateAgent(env, m, "hl-tradexyz", T0 + 30 * DAY);
    env.runner.ensureMaster(m);
    for (let i = 0; i < 5; i++) await env.runner.tick(T0 + i * MIN);
    expect(env.venues.has(`${m}|hl-tradexyz`)).toBe(false);
  });

  test("reads: a hung read is aborted at its timeout and no second read starts while it is still running", async () => {
    const env = await makeEnv({ ioTimeoutMs: 30 });
    const m = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    const v = new HangingVenue("hl-tradexyz");
    env.venues.set(`${m}|hl-tradexyz`, v);
    for (let i = 0; i < 5; i++) await env.runner.tick(T0 + i * MIN);
    expect(v.aborted).toBe(v.reads); // every abandoned read was told to stop
    expect(v.reads).toBeLessThanOrEqual(5);
    v.hang = false;
    await env.runner.tick(T0 + 6 * MIN);
    expect(env.runner.master(m)!.equityKnown).toBe(true);
  });

  test("reads: a read that ignores the abort keeps its pair busy, so reads never pile up", async () => {
    const env = await makeEnv({ ioTimeoutMs: 30 });
    const m = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    const v = new MockVenue("hl-tradexyz");
    let reads = 0;
    v.positions = () => { reads++; return new Promise(() => {}); };
    env.venues.set(`${m}|hl-tradexyz`, v);
    for (let i = 0; i < 5; i++) await env.runner.tick(T0 + i * MIN);
    expect(reads).toBe(1);
  });
});
