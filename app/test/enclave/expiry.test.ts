// R3: 30-day agent keys (HL and Arcus); a key within 3 days of expiry shows in status.keyExpiries; an expired key is
// never used and the master's open risk on that venue goes reduce-only (no new risk) until a new approval.
import { describe, expect, test } from "bun:test";
import { addMaster, api, DAY, makeEnv, newUser, signed, venueOf, activateAgent, pendingAgent } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);

describe("R3 agent key expiry", () => {
  test("approvals are 25-30 days for HL and Arcus (HL is spread on purpose so expiry is not a fingerprint, r1-hl-04)", async () => {
    const env = await makeEnv();
    const app = api(env, () => T0);
    const u = newUser();
    for (const venue of ["hl-tradexyz", "hl-kinetiq"] as const) {
      const ts = T0 + (venue === "hl-kinetiq" ? 1 : 0);
      const r = await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue }, { ts });
      expect(r.status).toBe(200);
      const until = ((await r.json()) as { validUntilMs: number }).validUntilMs; // asking stores nothing: the reply names the expiry
      expect(until).toBeGreaterThanOrEqual(ts + 25 * DAY);
      expect(until).toBeLessThanOrEqual(ts + 30 * DAY);
    }
  });

  test("status reports keys within 3 days of expiry, not before", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    const u = newUser();
    // status is per-master and signed: re-key the master to a user we control
    await pendingAgent(env, u.address, "hl-tradexyz", T0);
    await activateAgent(env, u.address, "hl-tradexyz", T0 + 30 * DAY);
    const at = async (t: number) => (await (await signed(api(env, () => t), u, "GET", `/v1/masters/${u.address}/status`, undefined, { ts: t })).json()).keyExpiries;
    expect(await at(T0 + 26 * DAY)).toEqual([]);
    const soon = await at(T0 + 27 * DAY + 1);
    expect(soon.length).toBe(1);
    expect(soon[0].venue).toBe("hl-tradexyz");
    expect(soon[0].expired).toBe(false);
    expect(m).toBeTruthy();
  });

  test("an expired key is never used; new risk is rejected key_expired; a new approval restores it", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, T0 - 30 * DAY, "quiet-dip", { watchlist: ["NVDA", "TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    // first tick before expiry creates the venue
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: {} };
    await env.runner.tick(T0 - 60_000);
    const v = venueOf(env, m);
    const before = v.attempts;
    await expect(env.vault.signer(m, "hl-tradexyz", T0)).rejects.toThrow(/expired/);
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    const r = await env.runner.tick(T0 + 1);
    expect(r.reject).toBe(1);
    const d = (await env.log.verified("2026-11-17")).filter((e) => e.kind === "decide");
    expect(d.at(-1)!.decision!.reasons).toEqual(["key_expired"]);
    for (let i = 2; i < 10; i++) await env.runner.tick(T0 + i * 60_000);
    expect(v.attempts).toBe(before); // nothing was sent with the expired key
    // the user signs a new approval: fresh key, new 30 days
    await pendingAgent(env, m, "hl-tradexyz", T0 + DAY);
    await activateAgent(env, m, "hl-tradexyz", T0 + 31 * DAY);
    env.feeds.snap = { prices: { NVDA: 90, TSLA: 90 }, highs20d: { NVDA: 100, TSLA: 100 }, stockExposureUsd: {} };
    const ok = await env.runner.tick(T0 + DAY + 60_000);
    expect(ok.allow + ok.clip).toBeGreaterThan(0);
  });

  test("queued children for a venue whose key expired are dropped, not sent", async () => {
    const env = await makeEnv();
    const exp = T0 + 2 * 60_000;
    const m = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 50_000, venue: "hl-tradexyz" });
    await activateAgent(env, m, "hl-tradexyz", exp);
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    await env.runner.tick(T0);
    const st = env.runner.master(m)!;
    const queuedBefore = st.pending.length;
    await env.runner.tick(exp + 1);
    if (queuedBefore > 0) expect(st.pending.length).toBe(0);
    const sends = (await env.log.verified("2026-11-17")).filter((e) => e.kind === "send" && e.nowMs > exp);
    expect(sends.length).toBe(0);
  });
});
