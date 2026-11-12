// r2-r2_enclave-04: client identity behind the dstack gateway. Per-IP bounds count only signed requests (after auth),
// so unsigned junk cannot fill them; a master with an active agent is bounded per master, never by a bucket it shares
// with strangers; the forwarded client address is read only from the trusted gateway's own address, right-most rule.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { clientIp, DEFAULT_LIMITS } from "../../src/enclave/limits";
import { addMaster, makeEnv, MON_RTH, newUser, signed, testClock, TEST_REGION, type Env } from "./helpers";

const GATEWAY = "10.0.0.2";
const MANDATE = { template: "quiet-dip", params: { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" } };

function behind(env: Env, trustedProxies: string[] = [], xff?: () => string) {
  const inner = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: testClock, region: TEST_REGION, trustedProxies });
  return { fetch: (r: Request) => { if (xff) r.headers.set("x-forwarded-for", xff()); return inner.fetch(r, { requestIP: () => ({ address: GATEWAY }) }); } };
}
const active = async (env: Env) => { const u = newUser(); await addMaster(env, MON_RTH, "quiet-dip", MANDATE.params, "hl-tradexyz", u.address); return u; };

describe("r2-r2_enclave-04 client identity and shared buckets", () => {
  test("r2-enclave-04: unsigned junk through the gateway cannot starve a signed user", async () => {
    const env = await makeEnv();
    const app = behind(env);
    const u = await active(env);
    for (let i = 0; i < DEFAULT_LIMITS.perIpPerMin * 2; i++) {
      await app.fetch(new Request("http://e/v1/masters/0x0000000000000000000000000000000000000001/status", { headers: { "x-subrosa-ts": "1", "x-subrosa-sig": "0x00" } }));
    }
    expect((await signed(app, u, "GET", `/v1/masters/${u.address}/status`)).status).toBe(200);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/mandate`, MANDATE)).status).toBe(200);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {})).status).toBe(200);
  });

  test("r2-enclave-04: strangers' signed traffic on the shared gateway address cannot block a master with an active agent", async () => {
    const env = await makeEnv();
    const app = behind(env);
    const u = await active(env);
    let limited = 0;
    for (let i = 0; i < DEFAULT_LIMITS.perIpPerMin + 10; i++) { const s = newUser(); if ((await signed(app, s, "GET", `/v1/masters/${s.address}/status`)).status === 429) limited++; }
    expect(limited).toBeGreaterThan(0); // strangers share the bucket
    expect((await signed(app, u, "GET", `/v1/masters/${u.address}/status`)).status).toBe(200);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/mandate`, MANDATE)).status).toBe(200);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" })).status).toBe(200);
  });

  test("r2-enclave-04: a master with an active agent is bounded per master on writes", async () => {
    const env = await makeEnv();
    const app = behind(env);
    const u = await active(env);
    const codes: number[] = [];
    for (let i = 0; i < DEFAULT_LIMITS.perMasterPerMin + 2; i++) codes.push((await signed(app, u, "POST", `/v1/masters/${u.address}/mandate`, MANDATE)).status);
    expect(codes.at(-1)).toBe(429);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true })).status).toBe(200);
  });

  test("r2-enclave-04: from the trusted gateway, the right-most hop names the client; forged left hops change nothing", async () => {
    const env = await makeEnv();
    let n = 0;
    const app = behind(env, [GATEWAY], () => `198.51.100.${++n % 250}, 203.0.113.9`);
    const codes: number[] = [];
    for (let i = 0; i < DEFAULT_LIMITS.perIpPerMin + 2; i++) { const s = newUser(); codes.push((await signed(app, s, "GET", `/v1/masters/${s.address}/status`)).status); }
    expect(codes.at(-1)).toBe(429);
    const req = (h: string) => new Request("http://e/", { headers: { "x-forwarded-for": h } });
    expect(clientIp(req("1.2.3.4, 203.0.113.9"), GATEWAY, [GATEWAY])).toBe("203.0.113.9");
    expect(clientIp(req("1.2.3.4, 203.0.113.9"), "203.0.113.50", [GATEWAY])).toBe("203.0.113.50"); // not the gateway: header ignored
  });
});
