// RC4 (r1-enclave-02, r1-policy-01): one unreadable or lapsed venue makes equity unknown: no new risk for that master
// (fail closed), never decisions on frozen equity. Closes still go out.
import { describe, expect, test } from "bun:test";
import { addMaster, makeEnv, venueOf, DAY, MIN, activateAgent, pendingAgent } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const DIP = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };

async function twoVenues(kinDays: number) {
  const env = await makeEnv({ equity: 10_000 });
  const m = await addMaster(env, T0 - 1000, "quiet-dip", DIP);
  await pendingAgent(env, m, "hl-kinetiq", T0 - 1000);
  await activateAgent(env, m, "hl-kinetiq", T0 + kinDays * DAY);
  await env.runner.tick(T0); // both venues read: equity 20,000, peak 20,000
  return { env, m, hl: venueOf(env, m), arcus: venueOf(env, m, "hl-kinetiq") };
}

describe("RC4 equity unknown = no new risk", () => {
  test("rc4: a Kinetiq read fails while HL loses 70%: new risk on HL is refused, not sized on frozen equity", async () => {
    const { env, m, hl, arcus } = await twoVenues(30);
    arcus.pos.set("NVDA", 1_000);
    arcus.readFails = true;
    hl.equity = 3_000;
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    for (let i = 1; i <= 10; i++) await env.runner.tick(T0 + i * MIN);
    expect(hl.orders.length).toBe(0);
    const es = await env.log.verified("2026-11-17");
    const ds = es.filter((e) => e.kind === "decide" && e.inputs?.intent?.venue === "hl-tradexyz");
    expect(ds.length).toBeGreaterThan(0);
    for (const d of ds) expect(d.decision!.reasons).toContain("equity_unknown");
    expect(env.runner.master(m)!.lastEquityUsd).toBe(20_000); // the last known value is kept, but never used for new risk
  });

  test("rc4: a lapsed venue that holds a position makes equity unknown until it is renewed", async () => {
    const { env, hl, arcus } = await twoVenues(0.001);
    arcus.pos.set("NVDA", 500);
    await env.runner.tick(T0 + MIN); // last good read shows Kinetiq holding NVDA, then the key lapses
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    hl.equity = 4_000;
    for (let i = 2; i <= 10; i++) await env.runner.tick(T0 + DAY + i * MIN);
    expect(hl.orders.length).toBe(0);
  });

  test("rc4: within its short grace a lapsed venue that held nothing counts at its last cash, so drawdown on HL still trips", async () => {
    const { env, hl } = await twoVenues(0.001); // the Kinetiq key lapses 86 s after the T0 read
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    hl.equity = 4_000; // 14,000 of a 20,000 peak = 30% down, over the 20% stop
    await env.runner.tick(T0 + 100_000);
    expect(hl.orders.length).toBe(0);
    const es = await env.log.verified("2026-11-17");
    const d = es.find((e) => e.kind === "decide")!;
    expect(d.decision!.reasons).toContain("drawdown_kill");
  });

  test("policy-03: past the grace a lapsed venue's equity is unknown: no new risk on any venue, never its old cash", async () => {
    const { env, m, hl } = await twoVenues(0.001);
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    for (let i = 2; i <= 10; i++) await env.runner.tick(T0 + DAY + i * MIN);
    expect(hl.orders.length).toBe(0);
    const ds = (await env.log.verified("2026-11-18")).filter((e) => e.kind === "decide");
    expect(ds.length).toBeGreaterThan(0);
    for (const d of ds) expect(d.decision!.reasons).toContain("equity_unknown");
    expect(env.runner.master(m)!.equityKnown).toBe(false);
  });

  test("policy-03: the lapsed venue's cash is withdrawn; HL then loses 30% of its own equity: new risk is refused", async () => {
    // reviewer case: HL 2,000 + Kinetiq 8,000 flat; Kinetiq lapses and the user withdraws its 8,000 directly
    const env = await makeEnv({ equity: 2_000 });
    const m = await addMaster(env, T0 - 1000, "quiet-dip", DIP);
    await pendingAgent(env, m, "hl-kinetiq", T0 - 1000);
    await activateAgent(env, m, "hl-kinetiq", T0 + 0.001 * DAY);
    await env.runner.tick(T0);
    const hl = venueOf(env, m), arcus = venueOf(env, m, "hl-kinetiq");
    arcus.equity = 8_000;
    await env.runner.tick(T0 + 30_000); // last good Kinetiq read: 8,000, flat; peak 10,000
    arcus.equity = 0; // withdrawn after the key lapsed: the enclave cannot see it
    hl.equity = 1_400; // HL down 30% of its own equity
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    for (let i = 3; i <= 60; i++) await env.runner.tick(T0 + i * MIN);
    expect(hl.orders.length).toBe(0);
    // the key is renewed: Kinetiq reads 0, and the withdrawn 8,000 is no longer in the peak, so HL's loss trips the stop
    await activateAgent(env, m, "hl-kinetiq", T0 + 30 * DAY);
    for (let i = 61; i <= 70; i++) await env.runner.tick(T0 + i * MIN);
    expect(hl.orders.length).toBe(0);
    expect(env.runner.master(m)!.peakEquityUsd).toBeLessThanOrEqual(2_000);
    const ds = (await env.log.verified("2026-11-17")).filter((e) => e.kind === "decide" && e.nowMs > T0 + 60 * MIN);
    expect(ds.length).toBeGreaterThan(0);
    for (const d of ds) expect(d.decision!.reasons).toContain("drawdown_kill");
  });

  test("policy-03: closes still go out while a lapsed venue makes equity unknown", async () => {
    const env = await makeEnv({ equity: 10_000 });
    const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 1, stocks: ["NVDA"] });
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2000 } };
    await env.runner.tick(T0);
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
    for (let i = 1; i <= 30; i++) await env.runner.tick(T0 + i * MIN);
    const hl = venueOf(env, m);
    expect(hl.gross()).toBeGreaterThan(0);
    await pendingAgent(env, m, "hl-kinetiq", T0 + 30 * MIN);
    await activateAgent(env, m, "hl-kinetiq", T0 + 32 * MIN);
    await env.runner.tick(T0 + 31 * MIN); // Kinetiq read once, flat; then it lapses
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 100 } };
    for (let i = 40; i <= 70; i++) await env.runner.tick(T0 + i * MIN);
    expect(env.runner.master(m)!.equityKnown).toBe(false);
    expect(hl.gross()).toBe(0);
  });

  test("rc4: closes still go out while equity is unknown", async () => {
    const env = await makeEnv({ equity: 10_000 });
    const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 1, stocks: ["NVDA"] });
    await pendingAgent(env, m, "hl-kinetiq", T0 - 1000);
    await activateAgent(env, m, "hl-kinetiq", T0 + 30 * DAY);
    env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2000 } };
    await env.runner.tick(T0);
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
    for (let i = 1; i <= 30; i++) await env.runner.tick(T0 + i * MIN);
    const hl = venueOf(env, m);
    expect(hl.gross()).toBeGreaterThan(0);
    venueOf(env, m, "hl-kinetiq").readFails = true;
    env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 100 } };
    for (let i = 31; i <= 60; i++) await env.runner.tick(T0 + i * MIN);
    expect(hl.gross()).toBe(0);
  });
});
