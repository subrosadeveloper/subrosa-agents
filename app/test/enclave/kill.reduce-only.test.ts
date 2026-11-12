// R6 (D17): with the global or the master's flag on, every non-reduce-only intent is rejected (reason kill_switch),
// resting and queued non-reduce-only orders are cancelled, and reduce-only orders still go out.
import { describe, expect, test } from "bun:test";
import { addMaster, makeEnv, venueOf } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0); // Tue 10:00 ET

async function protectSetup(tif: "Ioc" | "Gtc" = "Ioc") {
  const env = await makeEnv({ childTif: tif });
  const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 0.5, stocks: ["NVDA"] });
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 4000 } };
  await env.runner.tick(T0); // sets the high
  return { env, m };
}
const decides = async (env: Awaited<ReturnType<typeof makeEnv>>) =>
  (await env.log.verified("2026-11-17")).filter((e) => e.kind === "decide");

describe("R6 kill switch is reduce-only", () => {
  for (const scope of ["global", "master"] as const) {
    test(`${scope} flag: new risk rejected with kill_switch`, async () => {
      const { env, m } = await protectSetup();
      if (scope === "global") env.kill.global = true; else env.kill.masters.add(m);
      env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
      await env.runner.tick(T0 + 60_000);
      const d = await decides(env);
      expect(d.length).toBe(1);
      expect(d[0].inputs!.intent.reduceOnly).toBe(false);
      expect(d[0].decision!.action).toBe("reject");
      expect(d[0].decision!.reasons).toEqual(["kill_switch"]);
      expect(d[0].children).toEqual([]);
    });
  }

  test("reduce-only close still goes out with the switch on", async () => {
    const { env, m } = await protectSetup();
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
    for (let i = 1; i <= 20; i++) await env.runner.tick(T0 + i * 60_000); // hedge opens, all children sent
    const v = venueOf(env, m);
    expect(v.pos.get("xyz:NVDA")).toBeLessThan(0);
    env.kill.global = true;
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 99 } }; // recovered: rule closes the hedge
    for (let i = 21; i <= 40; i++) await env.runner.tick(T0 + i * 60_000);
    const ro = (await decides(env)).filter((e) => e.inputs!.intent.reduceOnly);
    expect(ro.length).toBe(1);
    expect(ro[0].decision!.action).not.toBe("reject");
    expect(v.orders.filter((o) => o.reduceOnly).length).toBeGreaterThan(0);
    expect(v.pos.get("xyz:NVDA") ?? 0).toBe(0);
  });

  test("queued and resting new-risk children are cancelled; reduce-only ones are kept", async () => {
    const { env, m } = await protectSetup("Gtc");
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
    await env.runner.tick(T0 + 60_000); // decision; first child due now, the rest queued
    const st = env.runner.master(m)!;
    const queued = st.pending.length, resting = st.resting.length;
    expect(queued + resting).toBeGreaterThan(0);
    env.kill.masters.add(m);
    const r = await env.runner.tick(T0 + 120_000);
    expect(r.cancelled).toBe(queued + resting);
    expect(st.pending.filter((p) => !p.reduceOnly)).toEqual([]);
    expect(st.resting.filter((p) => !p.reduceOnly)).toEqual([]);
    expect(venueOf(env, m).cancels.length).toBe(resting);
  });

  test("the user's own brake is reduce-only too, and the operator unpause does not lift it", async () => {
    const { env, m } = await protectSetup();
    await env.runner.setUserBrake(m, true);
    env.kill.global = false; env.kill.masters.delete(m);
    expect(env.runner.killed(m)).toBe(true);
  });
});
