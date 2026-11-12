// R1 (rescore, from 10bf33b): the slow lane let every request whose UNSIGNED body read {"on":true} past slowLaneMax,
// so canonical junk brakes (r=1, s=k, v=27) for a live master queued without bound; the FIFO pump drained them at
// 200/s and the owner's real brake waited behind them until its timestamp left the auth window (401, brake off).
// Now: the cap applies to every request, nothing is decided from the body before recovery, and each (client, master)
// has its own small share of the lane, served in turn; a full share drops that source's oldest waiter.
// Ported from the checker's PoC: 2,000 junk brakes, slowLaneMax 16, interval 5 ms, a fast clock.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { addMaster, makeEnv, newUser, testClock, TEST_REGION, TEST_T0 } from "./helpers";

const SMALL = { preAuthPerIpPerMin: 40, preAuthPerNet48PerMin: 160, preAuthGlobalPerMin: 400, recoverFailsPerIpMasterPerMin: 20 };
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const SPEED = 40; // 60 s of auth window pass in 1.5 s of wall time
const JUNK_N = 2_000;

function setup(limits: Record<string, number>) {
  const start = Date.now(), base = testClock();
  const clock = () => base + (Date.now() - start) * SPEED;
  return makeEnv().then((env: any) => {
    const inner = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: clock, region: TEST_REGION, limits: { ...SMALL, ...limits } });
    const at = (ip: string) => (r: Request) => inner.fetch(r, { requestIP: () => ({ address: ip }) });
    return { env, clock, at };
  });
}
/** A canonical but meaningless signature: r = 1, s = k, v = 27. It passes the shape check and fails recovery. */
const junkSig = (k: number) => `0x${"1".padStart(64, "0")}${k.toString(16).padStart(64, "0")}1b`;
const brakeReq = (master: string, ts: number, sig: string) => new Request(`http://enclave/v1/masters/${master}/reduce-only`,
  { method: "POST", body: JSON.stringify({ on: true }), headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } });
async function ownerBrake(u: any, clock: () => number, send: (r: Request) => Promise<Response> | Response) {
  const path = `/v1/masters/${u.address}/reduce-only`, ts = clock();
  const sig = await u.signMessage({ message: `POST\n${path}\n${sha256Hex(JSON.stringify({ on: true }))}\n${ts}` });
  const t0 = Date.now();
  const r = await send(brakeReq(u.address, ts, sig));
  return { status: r.status, ms: Date.now() - t0 };
}

describe("R1 junk brakes cannot hold the owner's brake past the auth window", () => {
  test("R1 (checker PoC): 2,000 junk brakes behind the shared gateway address, then the owner's brake from it succeeds", async () => {
    const { env, clock, at } = await setup({ slowLaneMax: 16, slowLaneIntervalMs: 5 });
    const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address);
    const junk = at("198.51.100.7");
    const flood: Promise<Response>[] = [];
    for (let k = 1; k <= JUNK_N; k++) flood.push(Promise.resolve(junk(brakeReq(u.address, clock(), junkSig(k)))));
    const r = await ownerBrake(u, clock, junk);
    console.log(`R1 one source: owner brake ${r.status} after ${r.ms} ms`);
    expect(r.status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    const codes = (await Promise.all(flood)).map((x) => x.status);
    expect(codes.filter((c) => c === 200).length).toBe(0);
  }, 30_000);

  test("R1 (many sources): 2,000 junk brakes from 100 addresses, then the owner's brake succeeds", async () => {
    const { env, clock, at } = await setup({ slowLaneMax: 16, slowLaneIntervalMs: 5 });
    const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address);
    const flood: Promise<Response>[] = [];
    for (let k = 1; k <= JUNK_N; k++) flood.push(Promise.resolve(at(`198.51.${100 + (k % 100 >> 6)}.${k % 100}`)(brakeReq(u.address, clock(), junkSig(k)))));
    const r = await ownerBrake(u, clock, at("203.0.113.10"));
    console.log(`R1 many sources: owner brake ${r.status} after ${r.ms} ms`);
    expect(r.status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    await Promise.all(flood);
  }, 30_000);

  test("R1: junk keeps arriving from many sources after the owner's brake, and the brake still succeeds", async () => {
    const { env, clock, at } = await setup({ slowLaneMax: 16, slowLaneIntervalMs: 5 });
    const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address);
    const flood: Promise<Response>[] = [];
    let k = 0;
    const burst = (n: number, srcs: number) => { for (let i = 0; i < n; i++, k++) flood.push(Promise.resolve(at(`198.51.100.${k % srcs}`)(brakeReq(u.address, clock(), junkSig(k + 1))))); };
    burst(1_000, 40); // spends the global budget, so the owner waits in the slow lane too
    const brake = ownerBrake(u, clock, at("203.0.113.11"));
    const more = setInterval(() => burst(50, 8), 2);
    const r = await brake;
    clearInterval(more);
    expect(r.status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    await Promise.all(flood);
  }, 30_000);

  test("R1 (one /48): junk from 10,000 distinct /64s inside one /48 counts as one source; the owner's brake succeeds", async () => {
    // a small global budget, so the owner (in another /48) also waits in the slow lane
    const { env, clock, at } = await setup({ slowLaneMax: 16, slowLaneIntervalMs: 5, preAuthGlobalPerMin: 100 });
    const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address);
    const flood: Promise<Response>[] = [];
    let k = 0;
    const burst = (n: number) => { for (let i = 0; i < n && k < 10_000; i++, k++) flood.push(Promise.resolve(at(`2001:db8:77:${k.toString(16)}::1`)(brakeReq(u.address, clock(), junkSig(k + 1))))); };
    burst(5_000);
    const brake = ownerBrake(u, clock, at("2001:db8:99::5"));
    const more = setInterval(() => burst(250), 1);
    const r = await brake;
    clearInterval(more);
    burst(10_000);
    console.log(`R1 one /48: owner brake ${r.status} after ${r.ms} ms, ${k} junk /64s`);
    expect(r.status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    const codes = (await Promise.all(flood)).map((x) => x.status);
    expect(k).toBe(10_000);
    expect(codes.filter((c) => c === 200).length).toBe(0);
  }, 30_000);

  test("R1: the lane is bounded for every request, brake or not; the overflow is answered 429 at once", async () => {
    const { env, clock, at } = await setup({ slowLaneMax: 16, slowLaneIntervalMs: 5 });
    const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address);
    const send = at("198.51.100.8");
    const flood: Promise<Response>[] = [];
    for (let k = 1; k <= 500; k++) flood.push(Promise.resolve(send(brakeReq(u.address, clock(), junkSig(k)))));
    const t0 = Date.now();
    const codes = (await Promise.all(flood)).map((x) => x.status);
    // at most the reserved budget recovers at once (401) and at most slowLaneMax wait (each then 429 after one recovery)
    expect(codes.filter((c) => c === 401).length).toBe(SMALL.recoverFailsPerIpMasterPerMin);
    expect(codes.every((c) => c === 401 || c === 429)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(16 * 5 * 4 + 1_000);
  }, 30_000);
});
