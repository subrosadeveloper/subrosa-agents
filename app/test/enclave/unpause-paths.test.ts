// Every pause names its unpause (todo 09 "Safety inputs and pauses"): each path below lifts its own pause and
// nothing else, and the way out (reduce-only) stays open while paused.
//   operator kill switch (global or master): the operator switches it off, the next tick takes new risk again
//   user brake: only the user lifts it; the operator unpause leaves it on (kill.reduce-only.test.ts)
//   drawdown_kill: a new mandate signed by the user resets the peak to the last equity
import { describe, expect, test } from "bun:test";
import { parseMandate } from "../../src/mandate/parse";
import { addMaster, makeEnv } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0); // Tue 10:00 ET

async function protectSetup() {
  const env = await makeEnv({ childTif: "Ioc" });
  const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 0.5, stocks: ["NVDA"] });
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 4000 } };
  await env.runner.tick(T0); // sets the high
  return { env, m };
}
const decides = async (env: Awaited<ReturnType<typeof makeEnv>>) =>
  (await env.log.verified("2026-11-17")).filter((e) => e.kind === "decide");

describe("every pause has a tested unpause", () => {
  for (const scope of ["global", "master"] as const) {
    test(`operator ${scope} kill switch: switched off, the next tick takes new risk again`, async () => {
      const { env, m } = await protectSetup();
      if (scope === "global") env.kill.global = true; else env.kill.masters.add(m);
      expect(env.runner.killed(m)).toBe(true);
      env.kill.global = false; env.kill.masters.delete(m);
      expect(env.runner.killed(m)).toBe(false);
      env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
      await env.runner.tick(T0 + 60_000);
      const d = await decides(env);
      expect(d.length).toBe(1);
      expect(d[0].inputs!.intent.reduceOnly).toBe(false);
      expect(d[0].decision!.reasons ?? []).not.toContain("kill_switch");
      expect(d[0].decision!.action).not.toBe("reject");
    });
  }

  test("user brake: the user lifts it, then new risk goes out again", async () => {
    const { env, m } = await protectSetup();
    await env.runner.setUserBrake(m, true);
    expect(env.runner.killed(m)).toBe(true);
    await env.runner.setUserBrake(m, false);
    expect(env.runner.killed(m)).toBe(false);
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
    await env.runner.tick(T0 + 60_000);
    const d = await decides(env);
    expect(d.length).toBe(1);
    expect(d[0].decision!.reasons ?? []).not.toContain("kill_switch");
    expect(d[0].decision!.action).not.toBe("reject");
  });

  test("drawdown_kill: a new mandate signed by the user resets the peak to the last equity", async () => {
    const { env, m } = await protectSetup();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const st = (env.runner as any).masters.get(m) as { peakEquityUsd: number; lastEquityUsd: number };
    st.peakEquityUsd = 10_000; st.lastEquityUsd = 7_000; // a 30% drop: past drawdownKillPct (20%)
    await env.runner.setMandate(m, parseMandate("protect", { dropPct: 5, coverRatio: 0.5, stocks: ["NVDA"] }, T0, "testnet"));
    expect(st.peakEquityUsd).toBe(7_000);
    expect(st.lastEquityUsd).toBe(7_000);
  });
});
