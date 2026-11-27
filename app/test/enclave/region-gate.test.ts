// RC17 enclave part (r1-statements_bot_region-01): the region gate is mounted on the agent and mandate routes, and
// never on reduce-only, status or link routes (the enclave has no withdraw or revoke route).
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import type { RegionConfig } from "../../src/region";
import { DAY, makeEnv, newUser, signed, testClock, withPeer, activateAgent, pendingAgent } from "./helpers";

const MANDATE = { template: "quiet-dip", params: { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 500, venue: "hl-tradexyz" } };

async function at(country: string | undefined, mode: "db" | "header" = "db") {
  const env = await makeEnv();
  const region: RegionConfig = mode === "db" ? { mode, trustedProxies: [], lookup: () => country } : { mode, trustedProxies: ["10.0.0.1"] };
  const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", confirm: env.poster, now: testClock, region }), "198.51.100.20");
  const u = newUser();
  const m = u.address.toLowerCase();
  // an already active agent, so a 403 below can only come from the region gate
  await pendingAgent(env, m, "hl-tradexyz", testClock() - 1000);
  await activateAgent(env, m, "hl-tradexyz", testClock() + 30 * DAY);
  return { env, app, u, base: `/v1/masters/${u.address}` };
}

describe("RC17 region gate on new-strategy routes", () => {
  for (const [name, country, mode] of [["restricted country (US)", "US", "db"], ["unknown country", undefined, "db"], ["header from an untrusted peer", "DE", "header"]] as const) {
    test(`rc17: ${name}: agents, agents/active and mandate get 403`, async () => {
      const { app, u, base, env } = await at(country, mode);
      expect((await signed(app, u, "POST", `${base}/agents`, { venue: "hl-kinetiq" })).status).toBe(403);
      expect((await signed(app, u, "POST", `${base}/agents/active`, { ticket: "a.b", signature: `0x${"11".repeat(65)}`, reqKey: `0x${"5a".repeat(32)}` })).status).toBe(403);
      expect((await signed(app, u, "POST", `${base}/mandate`, MANDATE)).status).toBe(403);
      expect(env.poster.calls).toBe(0);
      expect(env.runner.master(u.address)?.mandate ?? null).toBeNull();
    });
    test(`rc17: ${name}: reduce-only, status and tg-link still work`, async () => {
      const { app, u, base } = await at(country, mode);
      expect((await signed(app, u, "POST", `${base}/reduce-only`, { on: true })).status).toBe(200);
      expect((await signed(app, u, "GET", `${base}/status`)).status).toBe(200);
      expect((await signed(app, u, "POST", `${base}/tg-link`, {})).status).toBe(200);
    });
  }

  test("rc17: an allowed country passes the gate", async () => {
    const { app, u, base } = await at("DE");
    expect((await signed(app, u, "POST", `${base}/mandate`, MANDATE)).status).toBe(200);
  });
});
