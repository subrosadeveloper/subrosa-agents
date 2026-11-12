// r2-r2_enclave-01: reduce-only from a key with no active agent keeps no runner state and seals nothing; the real
// owner's brake always works (never rate limited when turning it on) and a repeat call does not re-seal the store.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { MemorySealer } from "../../src/enclave/sealer";
import { addMaster, makeEnv, MON_RTH, newUser, signed, testClock, TEST_REGION, withPeer } from "./helpers";

class CountingSealer extends MemorySealer {
  seals = new Map<string, number>();
  override async seal(name: string, bytes: Uint8Array): Promise<void> {
    this.seals.set(name, (this.seals.get(name) ?? 0) + 1);
    return super.seal(name, bytes);
  }
}

async function setup() {
  const sealer = new CountingSealer();
  const env = await makeEnv({ sealer, persist: true });
  const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: testClock, region: TEST_REGION }), "203.0.113.40");
  return { env, sealer, app };
}

describe("r2-r2_enclave-01 reduce-only is not a state-creation route", () => {
  test("r2-enclave-01: 1000 throwaway keys calling reduce-only leave no runner state and seal nothing", async () => {
    const { env, sealer, app } = await setup();
    const before = sealer.seals.get("masters/index") ?? 0;
    const keys = Array.from({ length: 1000 }, () => newUser());
    for (const u of keys) {
      const r = await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true });
      // r3-enclave-01: past the per-client pre-recovery budget a throwaway key is shed (429) before recovery
      expect([200, 429]).toContain(r.status);
    }
    for (const u of keys) expect(env.runner.master(u.address)).toBeUndefined();
    expect(sealer.seals.get("masters/index") ?? 0).toBe(before);
  }, 60_000);

  test("r2-enclave-01: the real owner's brake engages and lifts; repeats do not re-seal", async () => {
    const { env, sealer, app } = await setup();
    const u = newUser();
    const m = await addMaster(env, MON_RTH, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true })).status).toBe(200);
    expect(env.runner.killed(m)).toBe(true);
    const n = sealer.seals.get("masters/index") ?? 0;
    for (let i = 0; i < 50; i++) expect((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true })).status).toBe(200);
    expect(sealer.seals.get("masters/index") ?? 0).toBe(n);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: false })).status).toBe(200);
    expect(env.runner.killed(m)).toBe(false);
  });

  test("r2-enclave-01: turning the brake on is never limited, even after the lift budget is spent", async () => {
    const { env, app } = await setup();
    const u = newUser();
    const m = await addMaster(env, MON_RTH, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address);
    const codes: number[] = [];
    for (let i = 0; i < 100; i++) {
      codes.push((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true })).status);
      codes.push((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: false })).status);
    }
    expect(codes.filter((c, i) => i % 2 === 0).every((c) => c === 200)).toBe(true); // every "on" answered 200
    expect(codes).toContain(429); // lifting is bounded per master
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true })).status).toBe(200);
    expect(env.runner.killed(m)).toBe(true);
  }, 60_000);
});
