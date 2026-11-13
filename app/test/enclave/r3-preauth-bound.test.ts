// r3-r3_enclave-01: work before signature recovery is bounded. A request naming a master with no live agent draws on a
// per-/64, per-/48 and global budget before recovery; a live master's requests always reach their signature check, so
// strangers sharing the gateway address cannot block the owner (r2-enclave-04). Vault lookups are by index, not a scan.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { DEFAULT_LIMITS, net48 } from "../../src/enclave/limits";
import { addMaster, makeEnv, newUser, signed, testClock, TEST_REGION, TEST_T0, type Env } from "./helpers";

const SMALL = { preAuthPerIpPerMin: 40, preAuthPerNet48PerMin: 160, preAuthGlobalPerMin: 400 };
const JUNK = `0x${"ab".repeat(65)}`;

function appAt(env: Env, ip: string | (() => string), limits: Record<string, number> = SMALL) {
  const inner = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: testClock, region: TEST_REGION, limits });
  return { fetch: (r: Request) => inner.fetch(r, { requestIP: () => ({ address: typeof ip === "string" ? ip : ip() }) }) };
}
const junk = (app: { fetch: (r: Request) => Response | Promise<Response> }, master: string, route = "status") =>
  signed(app, newUser(), route === "status" ? "GET" : "POST", `/v1/masters/${master}/${route}`, route === "status" ? undefined : { on: true }, { sig: JUNK });
const randomAddr = () => newUser().address;

describe("r3-r3_enclave-01 pre-recovery bound", () => {
  test("r3-enclave-01: junk signatures for unknown masters from one client are shed before recovery", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.50");
    const codes: number[] = [];
    for (let i = 0; i < SMALL.preAuthPerIpPerMin + 10; i++) codes.push((await junk(app, randomAddr(), i % 2 ? "status" : "mandate")).status);
    expect(codes.slice(0, SMALL.preAuthPerIpPerMin).every((c) => c === 401)).toBe(true);
    expect(codes.slice(SMALL.preAuthPerIpPerMin).every((c) => c === 429)).toBe(true);
  });

  test("r3-enclave-01: throwaway keys signing their own reduce-only are bounded per client", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.51");
    const codes: number[] = [];
    for (let i = 0; i < SMALL.preAuthPerIpPerMin + 5; i++) { const s = newUser(); codes.push((await signed(app, s, "POST", `/v1/masters/${s.address}/reduce-only`, { on: true })).status); }
    expect(codes.filter((c) => c === 200).length).toBe(SMALL.preAuthPerIpPerMin);
    expect(codes.slice(-5).every((c) => c === 429)).toBe(true);
  });

  test("r3-enclave-01: the /48 and global tiers bound a client rotating addresses", async () => {
    const env = await makeEnv();
    let i = 0;
    const app = appAt(env, () => `2001:db8:5:${(i % 4096).toString(16)}::1`);
    let shed = 0;
    for (; i < SMALL.preAuthPerNet48PerMin + 20; i++) if ((await junk(app, randomAddr())).status === 429) shed++;
    expect(shed).toBe(20);
    expect(net48("2001:db8:5:7::/64")).toBe("2001:db8:5::/48");
  });

  test("r3-enclave-01: behind the shared gateway address, a flood never blocks a live owner's brake, status or renewal", async () => {
    const env = await makeEnv();
    const app = appAt(env, "10.9.9.9");
    const u = newUser();
    await addMaster(env, TEST_T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address);
    for (let i = 0; i < SMALL.preAuthGlobalPerMin + 50; i++) await junk(app, randomAddr(), i % 3 ? "status" : "reduce-only");
    for (let i = 0; i < 30; i++) await junk(app, u.address, "reduce-only");
    const t0 = performance.now();
    const r = await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true });
    expect(r.status).toBe(200);
    expect(performance.now() - t0).toBeLessThan(100);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    expect((await signed(app, u, "GET", `/v1/masters/${u.address}/status`)).status).toBe(200);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" })).status).toBe(200);
  });

  test("r3-enclave-01: once the budget is spent, junk on a live master and on an unknown address answer alike", async () => {
    const env = await makeEnv();
    const app = appAt(env, "203.0.113.52");
    const u = newUser();
    await addMaster(env, TEST_T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address);
    for (let i = 0; i < SMALL.preAuthPerIpPerMin; i++) await junk(app, randomAddr());
    expect((await junk(app, randomAddr())).status).toBe(429);
    expect((await junk(app, u.address)).status).toBe(429);
    const bad = await app.fetch(new Request(`http://e/v1/masters/${u.address}/status`, { headers: { "x-subrosa-ts": "1", "x-subrosa-sig": "0x00" } }));
    expect(bad.status).toBe(429);
  });

  test("r3-enclave-01: the default budget is generous enough that no real user meets it", () => {
    expect(DEFAULT_LIMITS.preAuthPerIpPerMin).toBeGreaterThanOrEqual(600);
    expect(DEFAULT_LIMITS.preAuthPerNet48PerMin).toBeGreaterThanOrEqual(4 * DEFAULT_LIMITS.preAuthPerIpPerMin);
    expect(DEFAULT_LIMITS.preAuthGlobalPerMin).toBeGreaterThanOrEqual(10 * DEFAULT_LIMITS.preAuthPerIpPerMin);
    expect(DEFAULT_LIMITS.getsPerMasterPerMin).toBeGreaterThanOrEqual(600);
  });

  test("r3-enclave-01: a master's records are index lookups, not a scan of the vault", async () => {
    const env = await makeEnv();
    const u = newUser();
    await addMaster(env, TEST_T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address);
    // todo 32: the vault's records moved from one index object to maps; the same 200,000 strangers are planted there
    const pending = (env.vault as unknown as { pending: Map<string, unknown> }).pending;
    for (let i = 0; i < 200_000; i++) {
      const m = `0x${i.toString(16).padStart(40, "0")}`;
      pending.set(`${m}|hl-tradexyz`, { masterId: m, venue: "hl-tradexyz", seq: i, address: m, createdMs: 0, validUntilMs: null, active: false });
    }
    const t0 = performance.now();
    for (let i = 0; i < 300; i++) env.vault.records(u.address);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(env.vault.records(u.address).map((r) => r.active)).toEqual([true]);
    expect(env.vault.records(`0x${(7).toString(16).padStart(40, "0")}`).length).toBe(1);
  }, 120_000);
});
