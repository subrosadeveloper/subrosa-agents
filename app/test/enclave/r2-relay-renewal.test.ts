// r2-r2_enclave-02: strangers filling the global relay bucket cannot stop a renewal; /agents never destroys the active
// key before the new one is approved; a master's retries after a 429 do not lock it out.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { DEFAULT_LIMITS } from "../../src/enclave/limits";
import type { VenueSigner } from "../../src/enclave/vault";
import { DAY, makeEnv, newUser, signed, TEST_REGION, type Env } from "./helpers";
import type { PrivateKeyAccount } from "viem/accounts";

const T0 = Date.UTC(2026, 10, 18, 15, 0);

function setup(env: Env, clock: () => number, relaysPerMin = 2) {
  let ip = 0; // every caller on its own address, so only the global and per-master buckets are in play
  const inner = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev",
    poster: env.poster, now: clock, region: TEST_REGION, limits: { relaysPerMin } });
  return { fetch: (r: Request) => inner.fetch(r, { requestIP: () => ({ address: `198.18.${(++ip >> 8) & 255}.${ip & 255}` }) }) };
}

async function requestAndActivate(app: { fetch: (r: Request) => Response | Promise<Response> }, u: PrivateKeyAccount, ts: number) {
  const a = await (await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" }, { ts })).json();
  const signature = await u.signTypedData(a.typedData);
  return { agent: a.agentAddress as string, activate: (ts2: number) => signed(app, u, "POST", `/v1/masters/${u.address}/agents/active`, { venue: "hl-tradexyz", signature }, { ts: ts2 }) };
}

describe("r2-r2_enclave-02 relay and renewal", () => {
  test("r2-enclave-02: with the relay drained by strangers, a renewing master keeps its key and renews", async () => {
    const env = await makeEnv();
    let t = T0;
    const app = setup(env, () => t);
    const victim = newUser();
    const first = await requestAndActivate(app, victim, t);
    expect((await first.activate(t + 1)).status).toBe(200);
    // strangers drain the global relay bucket
    for (let i = 0; i < 5; i++) { const s = newUser(); await (await requestAndActivate(app, s, t + 10 + i)).activate(t + 20 + i); }
    t += 1000;
    const renew = await requestAndActivate(app, victim, t);
    // the old approved key still signs while the renewal is pending
    const rec = env.vault.record(victim.address, "hl-tradexyz")!;
    expect(rec.active).toBe(true);
    expect(rec.address).toBe(first.agent as `0x${string}`);
    const s = (await env.vault.signer(victim.address, "hl-tradexyz", t)) as VenueSigner;
    expect(s.address.toLowerCase()).toBe(first.agent.toLowerCase());
    expect((await renew.activate(t + 1)).status).toBe(200);
    expect(env.vault.record(victim.address, "hl-tradexyz")!.address).toBe(renew.agent as `0x${string}`);
  });

  test("r2-enclave-02: a refused renewal leaves the working key in place", async () => {
    const env = await makeEnv();
    const t = T0;
    const app = setup(env, () => t, 100);
    const u = newUser();
    const first = await requestAndActivate(app, u, t);
    expect((await first.activate(t + 1)).status).toBe(200);
    env.poster.post = async () => ({ ok: false, code: "http_400" });
    const renew = await requestAndActivate(app, u, t + 2);
    expect((await renew.activate(t + 3)).status).toBe(502);
    const rec = env.vault.record(u.address, "hl-tradexyz")!;
    expect(rec.active).toBe(true);
    expect(rec.address).toBe(first.agent as `0x${string}`);
    expect(((await env.vault.signer(u.address, "hl-tradexyz", t + 4)) as VenueSigner).address.toLowerCase()).toBe(first.agent.toLowerCase());
    expect(rec.validUntilMs!).toBeGreaterThan(t + 20 * DAY);
  });

  test("r2-enclave-02: retries after a relay 429 do not burn the master's own budget", async () => {
    const env = await makeEnv();
    let t = T0;
    const app = setup(env, () => t, 1);
    const u = newUser();
    const mine = await requestAndActivate(app, u, t);
    const s = newUser();
    await (await requestAndActivate(app, s, t + 1)).activate(t + 2); // the only relay token this minute
    for (let i = 0; i < DEFAULT_LIMITS.agentsPerMasterPerHour + 3; i++) expect((await mine.activate(t + 10 + i)).status).toBe(429);
    t += 61_000;
    expect((await mine.activate(t)).status).toBe(200);
  });
});
