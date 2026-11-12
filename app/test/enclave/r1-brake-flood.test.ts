// R1 (rescore, from 10bf33b): the slow lane let every request whose UNSIGNED body read {"on":true} past slowLaneMax,
// so canonical junk brakes (r=1, s=k, v=27) for a live master queued without bound; the FIFO pump drained them at
// 200/s and the owner's real brake waited behind them until its timestamp left the auth window (401, brake off).
// Now: the cap applies to every request, nothing is decided from the body before recovery, and each source (IPv6 /48
// or IPv4 address, with the master) has its own small share of the lane, served in turn; a full share drops that
// source's oldest waiter.
// Ported from the checker's PoC (junk brakes, slowLaneMax 16, interval 5 ms). Nothing here reads wall time: the API's
// clock and the lane's timer are both manual, and the clock moves only when a pump fires, by the pump interval, so
// 12,600 junk (less the 400 the global pre-auth budget recovers at once) leave 12,200 waiters ahead of the owner:
// 61 s of lane, just past the 60 s auth window (the checker's 12,000 at defaults). Each step waits until the event loop is quiet (no answer and no timer for 3 macrotask turns), which
// counts turns, not milliseconds, so machine load cannot move a request across the window.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { addMaster, makeEnv, newUser, testClock, TEST_REGION, TEST_T0 } from "./helpers";

const SMALL = { preAuthPerIpPerMin: 40, preAuthPerNet48PerMin: 160, preAuthGlobalPerMin: 400, recoverFailsPerIpMasterPerMin: 20 };
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const INTERVAL = 5;
const JUNK_N = 12_600; // (12,600 - 400) x 5 ms = 61 s, past AUTH_WINDOW_MS
const MAX_PUMPS = JUNK_N + 1_000;

async function harness(limits: Record<string, number> = {}) {
  let t = testClock();
  const clock = () => t;
  const timers: (() => void)[] = [];
  const schedule = (fn: () => void, ms: number) => void timers.push(() => { t += ms; fn(); });
  const env: any = await makeEnv();
  const inner = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: clock, region: TEST_REGION, limits: { ...SMALL, slowLaneMax: 16, slowLaneIntervalMs: INTERVAL, ...limits }, schedule });
  const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address);
  let sent = 0, settled = 0;
  const flood: Promise<Response>[] = [];
  const send = (ip: string, r: Request): Promise<Response> => {
    sent++;
    return Promise.resolve(inner.fetch(r, { requestIP: () => ({ address: ip }) })).then((x) => { settled++; return x; });
  };
  /** Waits until nothing changes for 3 macrotask turns: every request sent so far is answered or waiting in the lane. */
  const quiet = async () => {
    let same = 0, last = "";
    while (same < 3) { await Bun.sleep(0); const k = `${settled}|${timers.length}`; same = k === last ? same + 1 : 0; last = k; }
  };
  /** Fires one pump (the clock moves by its interval) and lets its waiter finish. */
  const pump = async (): Promise<boolean> => { const f = timers.shift(); if (!f) return false; f(); await quiet(); return true; };
  const junk = (ip: string, k: number) => flood.push(send(ip, brakeReq(u.address, clock(), junkSig(k))));
  /** Sends the owner's signed brake from `ip`, then pumps (calling `between` after each) until it is answered. */
  const ownerBrake = async (ip: string, between: (n: number) => void = () => {}) => {
    const path = `/v1/masters/${u.address}/reduce-only`, ts = clock();
    const sig = await u.signMessage({ message: `POST\n${path}\n${sha256Hex(JSON.stringify({ on: true }))}\n${ts}` });
    let status = 0;
    void send(ip, brakeReq(u.address, ts, sig)).then((r) => { status = r.status; });
    await quiet();
    let n = 0;
    while (status === 0 && n < MAX_PUMPS && (await pump())) { n++; between(n); await quiet(); }
    return { status, pumps: n, simMs: clock() - ts };
  };
  const drain = async () => { while (await pump()); return (await Promise.all(flood)).map((x) => x.status); };
  return { env, u, clock, quiet, pump, junk, ownerBrake, drain, counts: () => ({ sent, settled }), timers };
}
/** A canonical but meaningless signature: r = 1, s = k, v = 27. It passes the shape check and fails recovery. */
const junkSig = (k: number) => `0x${"1".padStart(64, "0")}${k.toString(16).padStart(64, "0")}1b`;
const brakeReq = (master: string, ts: number, sig: string) => new Request(`http://enclave/v1/masters/${master}/reduce-only`,
  { method: "POST", body: JSON.stringify({ on: true }), headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } });
const braked = (h: any) => h.env.runner.master(h.u.address.toLowerCase())!.userBrake;

describe("R1 junk brakes cannot hold the owner's brake past the auth window", () => {
  test("R1 (checker PoC): 12,600 junk brakes behind the shared gateway address, then the owner's brake from it succeeds", async () => {
    const h = await harness();
    for (let k = 1; k <= JUNK_N; k++) h.junk("198.51.100.7", k);
    await h.quiet();
    const r = await h.ownerBrake("198.51.100.7");
    console.log(`R1 one source: owner brake ${r.status} after ${r.pumps} pumps (${r.simMs} ms of lane)`);
    expect(r.status).toBe(200);
    expect(braked(h)).toBe(true);
    const codes = await h.drain();
    expect(codes.filter((c) => c === 200).length).toBe(0);
  }, 120_000);

  test("R1 (many sources): 12,600 junk brakes from 100 addresses, then the owner's brake succeeds", async () => {
    const h = await harness();
    for (let k = 1; k <= JUNK_N; k++) h.junk(`198.51.${100 + (k % 100 >> 6)}.${k % 100}`, k);
    await h.quiet();
    const r = await h.ownerBrake("203.0.113.10");
    console.log(`R1 many sources: owner brake ${r.status} after ${r.pumps} pumps (${r.simMs} ms of lane)`);
    expect(r.status).toBe(200);
    expect(braked(h)).toBe(true);
    await h.drain();
  }, 120_000);

  test("R1: junk keeps arriving from many sources after the owner's brake, and the brake still succeeds", async () => {
    const h = await harness();
    let k = 0;
    const burst = (n: number, srcs: number) => { for (let i = 0; i < n; i++, k++) h.junk(`198.51.100.${k % srcs}`, k + 1); };
    burst(JUNK_N, 40); // spends the global budget, so the owner waits in the slow lane too
    await h.quiet();
    const r = await h.ownerBrake("203.0.113.11", () => burst(50, 8));
    console.log(`R1 continuing flood: owner brake ${r.status} after ${r.pumps} pumps, ${k} junk`);
    expect(r.status).toBe(200);
    expect(braked(h)).toBe(true);
    await h.drain();
  }, 120_000);

  test("R1 (one /48): junk from 10,000 distinct /64s inside one /48 counts as one source; the owner's brake succeeds", async () => {
    // a small global budget, so the owner (in another /48) also waits in the slow lane
    const h = await harness({ preAuthGlobalPerMin: 100 });
    let k = 0;
    const burst = (n: number) => { for (let i = 0; i < n && k < 10_000; i++, k++) h.junk(`2001:db8:77:${k.toString(16)}::1`, k + 1); };
    burst(5_000);
    await h.quiet();
    const r = await h.ownerBrake("2001:db8:99::5", () => burst(250));
    burst(10_000);
    console.log(`R1 one /48: owner brake ${r.status} after ${r.pumps} pumps, ${k} junk /64s`);
    expect(r.status).toBe(200);
    expect(braked(h)).toBe(true);
    const codes = await h.drain();
    expect(k).toBe(10_000);
    expect(codes.filter((c) => c === 200).length).toBe(0);
  }, 120_000);

  test("R1: the lane is bounded for every request, brake or not; the overflow is answered 429 before any pump", async () => {
    const h = await harness();
    for (let k = 1; k <= 500; k++) h.junk("198.51.100.8", k);
    await h.quiet();
    // the reserved budget recovers at once (401); one source's share of 4 waits; everything else is already answered
    expect(h.counts()).toEqual({ sent: 500, settled: 496 });
    let pumps = 0;
    while (await h.pump()) pumps++;
    expect(pumps).toBe(5); // four waiters, then one pump that finds the lane empty
    const codes = await h.drain();
    expect(codes.filter((c) => c === 401).length).toBe(SMALL.recoverFailsPerIpMasterPerMin);
    expect(codes.filter((c) => c === 429).length).toBe(500 - SMALL.recoverFailsPerIpMasterPerMin);
  }, 120_000);
});
