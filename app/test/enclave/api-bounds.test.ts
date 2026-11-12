// RC3 enclave part (r1-enclave-01, r1-arcus-03): bounded masters and agents per signer and per IP, a bounded relay of
// createApiKey/approveAgent posts, junk signatures never reach a venue, a body limit, and no runner state for a
// throwaway key. The user's brake (reduce-only, part of every exit) is never rate limited.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { clientIp, DEFAULT_LIMITS, ipBucket } from "../../src/enclave/limits";
import { makeEnv, newUser, signed, testClock, TEST_REGION, type Env } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);

function appAt(env: Env, ip: string | (() => string), now: () => number = testClock) {
  const inner = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now, region: TEST_REGION });
  return { fetch: (r: Request) => inner.fetch(r, { requestIP: () => ({ address: typeof ip === "string" ? ip : ip() }) }) };
}

describe("RC3 enclave request bounds", () => {
  test("rc3: one IP cannot register unlimited throwaway masters", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.7");
    const codes: number[] = [];
    for (let i = 0; i < DEFAULT_LIMITS.newMastersPerIpPerDay + 5; i++) {
      const u = newUser();
      codes.push((await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" })).status);
    }
    expect(codes.filter((c) => c === 200).length).toBe(DEFAULT_LIMITS.newMastersPerIpPerDay);
    expect(codes.slice(-5).every((c) => c === 429)).toBe(true);
  });

  test("rc3: an IPv6 /64 counts as one client", async () => {
    const env = await makeEnv();
    const codes: number[] = [];
    let i = 0;
    const app = appAt(env, () => `2001:db8:1:2::${(i + 1).toString(16)}`);
    for (; i < DEFAULT_LIMITS.newMastersPerIpPerDay + 2; i++) {
      const u = newUser();
      codes.push((await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" })).status);
    }
    expect(codes.filter((c) => c === 429).length).toBe(2);
    expect(ipBucket("2001:0db8:0001:0002:aaaa::1")).toBe(ipBucket("2001:db8:1:2:ffff::9"));
    expect(clientIp(new Request("http://e", { headers: { "x-forwarded-for": "198.51.100.9, 10.0.0.2" } }), "10.0.0.1", ["10.0.0.0/8"])).toBe("198.51.100.9");
  });

  test("rc3: a junk signature on /agents/active never reaches Arcus", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.8");
    const u = newUser();
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "arcus" })).status).toBe(200);
    for (let i = 0; i < 5; i++) {
      const r = await signed(app, u, "POST", `/v1/masters/${u.address}/agents/active`, { venue: "arcus", signature: `0x${"11".repeat(65)}` });
      expect([400, 429]).toContain(r.status);
    }
    expect(env.poster.calls).toBe(0);
  });

  test("rc3: createApiKey relays per master are bounded and a failed post clears the pending request", async () => {
    const env = await makeEnv();
    env.poster.post = async () => { env.poster.calls++; return { ok: false, code: "http_429" }; };
    const app = appAt(env, "203.0.113.9");
    const u = newUser();
    for (let i = 0; i < 50; i++) {
      const made = await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "arcus" });
      if (made.status !== 200) continue;
      const td = (await made.json()).typedData;
      await signed(app, u, "POST", `/v1/masters/${u.address}/agents/active`, { venue: "arcus", signature: await u.signTypedData(td) });
      // the pending entry is gone after a failed post: a second activation needs a new /agents
      expect((await signed(app, u, "POST", `/v1/masters/${u.address}/agents/active`, { venue: "arcus", signature: await u.signTypedData(td) })).status).not.toBe(502);
    }
    expect(env.poster.calls).toBeLessThanOrEqual(DEFAULT_LIMITS.agentsPerMasterPerHour);
  });

  test("rc3: an agent request older than the pending window cannot be activated", async () => {
    const env = await makeEnv();
    let now = T0;
    const app = appAt(env, "203.0.113.10", () => now);
    const u = newUser();
    const made = await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" }, { ts: now });
    const td = (await made.json()).typedData;
    now += DEFAULT_LIMITS.pendingTtlMs + 1;
    const r = await signed(app, u, "POST", `/v1/masters/${u.address}/agents/active`, { venue: "hl-tradexyz", signature: await u.signTypedData(td) }, { ts: now });
    expect(r.status).toBe(400);
    expect(env.poster.calls).toBe(0);
  });

  test("rc3: a body over the limit is refused before it is read", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.11");
    const u = newUser();
    const r = await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz", pad: "x".repeat(DEFAULT_LIMITS.bodyMaxBytes) });
    expect(r.status).toBe(413);
  });

  test("rc3: a throwaway key's mandate keeps no runner state", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.12");
    const u = newUser();
    const r = await signed(app, u, "POST", `/v1/masters/${u.address}/mandate`, { template: "quiet-dip", params: { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 500, venue: "hl-tradexyz" } });
    expect(r.status).toBe(409);
    expect(env.runner.master(u.address)).toBeUndefined();
  });

  test("rc3: the user's brake is never rate limited, even past the per-IP budget", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.13");
    const u = newUser();
    for (let i = 0; i < DEFAULT_LIMITS.perIpPerMin + 5; i++) await signed(app, u, "GET", `/v1/masters/${u.address}/status`);
    expect((await signed(app, u, "GET", `/v1/masters/${u.address}/status`)).status).toBe(429);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true })).status).toBe(200);
  });
});
