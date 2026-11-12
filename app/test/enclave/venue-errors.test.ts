// R10: an adapter error or timeout fails that child only, is logged, is never retried more than twice, and never turns
// into a larger order later (unsent USD is dropped, not rolled into the next child).
import { describe, expect, test } from "bun:test";
import { MAX_RETRIES } from "../../src/enclave/runner";
import { addMaster, makeEnv, venueOf } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const DAYS = "2026-11-17";

async function run(script: ("ok" | "reject" | "throw" | "hang")[]) {
  const env = await makeEnv({ ioTimeoutMs: 50 });
  const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 1, stocks: ["NVDA"] });
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 9000 } };
  await env.runner.tick(T0);
  const v = venueOf(env, m);
  v.script = [...script];
  env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
  for (let i = 1; i <= 30; i++) await env.runner.tick(T0 + i * 60_000);
  const es = await env.log.verified(DAYS);
  const d = es.find((e) => e.kind === "decide")!;
  // R10 is about the children of one decision. r2-policy-02: when every child of the hedge open failed (the slicer
  // planned only one, which depends on the master id), the rule re-sends the open later as a NEW decision; those
  // sends and orders belong to that decision and are not counted here.
  const all = es.filter((e) => e.kind === "send").map((e) => e.venueResults[0] as { ok: boolean; attempts: number; usd: number; code?: string; parent: string; clientId: string });
  const sends = all.filter((r) => r.parent.startsWith(`${d.hash}:`));
  const ids = new Set(sends.map((r) => r.clientId));
  const orders = v.orders.filter((o) => ids.has(o.clientId));
  return { env, v, d, sends, all, orders };
}

describe("R10 venue errors", () => {
  for (const mode of ["throw", "reject", "hang"] as const) {
    test(`${mode}: first child fails after 1 + ${MAX_RETRIES} tries, others are untouched and not enlarged`, async () => {
      const { v, d, sends, all, orders, env } = await run([mode, mode, mode]);
      expect(d.children.length).toBeGreaterThan(0);
      expect(sends.length).toBe(d.children.length);
      expect(sends[0].ok).toBe(false);
      expect(sends[0].attempts).toBe(1 + MAX_RETRIES);
      if (mode === "hang") expect(sends[0].code).toBe("timeout");
      // later children are exactly the planned sizes, in order
      const planned = d.children.slice(1).map((c) => c.usd);
      expect(orders.map((o) => o.usd)).toEqual(planned);
      for (const s of sends.slice(1)) { expect(s.ok).toBe(true); expect(s.attempts).toBe(1); }
      // total sent = parent - failed child; the dropped USD is never re-sent
      const sent = orders.reduce((a, o) => a + o.usd, 0);
      expect(Math.round(sent * 100)).toBe(Math.round((d.decision!.notionalUsd - d.children[0].usd) * 100));
      expect(env.logLines.some((l) => l.includes("child failed"))).toBe(true);
      // a re-send happens only when the hedge never opened at all, and never re-uses a failed child's clientId
      if (d.children.length > 1) expect(all.length).toBe(sends.length);
      expect(v.orders.filter((o) => o.clientId === sends[0].clientId).length).toBe(0);
    });
  }

  test("a transient error succeeds on retry with the same clientId", async () => {
    const { v, sends } = await run(["throw", "ok"]);
    expect(sends[0].ok).toBe(true);
    expect(sends[0].attempts).toBe(2);
    expect(v.orders.length).toBe(sends.length);
  });

  test("a read failure blocks new risk for that tick only", async () => {
    const env = await makeEnv();
    const m = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA", "TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: {} };
    await env.runner.tick(T0);
    venueOf(env, m).readFails = true;
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    const a = await env.runner.tick(T0 + 60_000);
    expect(a.reject).toBe(1);
    venueOf(env, m).readFails = false;
    env.feeds.snap = { prices: { NVDA: 90, TSLA: 90 }, highs20d: { NVDA: 100, TSLA: 100 }, stockExposureUsd: {} };
    const b = await env.runner.tick(T0 + 120_000);
    expect(b.allow + b.clip).toBeGreaterThan(0);
  });

  test("clock skew over 5 s blocks new risk", async () => {
    const env = await makeEnv();
    await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {}, venueTimeMs: { "hl-tradexyz": T0 + 6000 } };
    const a = await env.runner.tick(T0);
    expect(a.reject).toBe(1);
    const d = (await env.log.verified(DAYS)).find((e) => e.kind === "decide")!;
    expect(d.decision!.reasons).toEqual(["clock_skew"]);
  });
});
