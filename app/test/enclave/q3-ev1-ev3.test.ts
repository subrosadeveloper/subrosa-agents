// Q3 (audit grade 6.9, Path 14 / EV-1 and Path 4 / EV-3), ported from the audit PoCs P1 and P2.
// EV-1: requests naming a LIVE master ran signature recovery every time (about 0.44 ms each in bun), even after the
//       pre-auth budget was spent. Now: a recovery that fails draws on a per-(client, master), per-client, per-/48 and
//       global budget reserved before it runs; past it, recoveries are paced through a bounded slow lane; a master's own
//       per-master window is checked before recovery; a correctly signed owner request still gets through.
// EV-3: the replay set keyed on the signature string, so v rewritten 27/28 -> 0/1 (or a high-s twin) replayed. Now only
//       canonical signatures (low-s, v in {27,28}) are accepted.
import { describe, expect, mock, test } from "bun:test";
import * as realViem from "viem";

let recoveries = 0;
const origRecover = realViem.recoverMessageAddress;
const realCopy = { ...realViem };
mock.module("viem", () => ({ ...realCopy, recoverMessageAddress: async (a: any) => { recoveries++; return origRecover(a); } }));

const { buildApi } = await import("../../src/enclave/api");
const { sha256Hex } = await import("../../src/enclave/canon");
const { addMaster, makeEnv, newUser, signed, testClock, TEST_REGION, TEST_T0 } = await import("./helpers");

const SMALL = { preAuthPerIpPerMin: 40, preAuthPerNet48PerMin: 160, preAuthGlobalPerMin: 400 };
const JUNK = `0x${"ab".repeat(65)}`;
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const N = SMALL.preAuthPerIpPerMin + 200;
const SECP_N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"); // not-a-key: the public secp256k1 curve order n

function appAt(env: any, ip: string, limits: Record<string, number> = {}, schedule?: (fn: () => void, ms: number) => void) {
  const inner = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: testClock, region: TEST_REGION, limits: { ...SMALL, ...limits }, schedule });
  return { fetch: (r: Request) => inner.fetch(r, { requestIP: () => ({ address: ip }) }) };
}
async function liveMaster(env: any) { const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address); return u; }
/** A canonical, correctly formed signature by a stranger: it recovers, to the wrong address. */
async function strangerGet(master: string): Promise<Request> {
  const path = `/v1/masters/${master}/status`, ts = testClock();
  const sig = await newUser().signMessage({ message: `GET\n${path}\n${sha256Hex("")}\n${ts}` });
  return new Request(`http://enclave${path}`, { headers: { "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } });
}

describe("Q3 EV-1 bounded recovery for live masters", () => {
  test("EV-1: a burst of strangers' signatures for one live master runs at most the budget of recoveries", async () => {
    // the slow lane's timer is manual: no pump runs until the test fires one, so "before any pacing" is exact
    const timers: (() => void)[] = [];
    const env = await makeEnv(); const app = appAt(env, "203.0.113.80", { slowLaneIntervalMs: 20, slowLaneMax: 10 }, (fn) => void timers.push(fn));
    const u = await liveMaster(env);
    const reqs: Request[] = [];
    for (let i = 0; i < N; i++) reqs.push(await strangerGet(u.address));
    recoveries = 0;
    let settled = 0;
    const all = Promise.all(reqs.map((r) => Promise.resolve(app.fetch(r)).then((x) => { settled++; return x; })));
    const until = async (ok: () => boolean) => { for (let i = 0; i < 5_000 && !ok(); i++) await Bun.sleep(1); expect(ok()).toBe(true); };
    // every request not waiting in the lane is answered while no pump has run
    await until(() => settled + Math.min(4, 10) >= N);
    const early = recoveries;
    expect(settled).toBe(N - 4); // one source: its share of 4 waits, the rest is refused at once
    expect(timers.length).toBe(1);
    let paced = 0;
    while (timers.length > 0) {
      const before = recoveries, left = N - settled;
      timers.shift()!();
      // a pump serves one waiter (one recovery, then its answer); the last pump finds the lane empty and stops
      if (left > 0) { await until(() => recoveries === before + 1 && settled === N - left + 1); paced++; }
      else expect(recoveries).toBe(before);
    }
    expect(paced).toBe(4);
    const codes = (await all).map((r) => r.status);
    console.log(`EV-1 burst: ${early} recoveries before any pacing, ${recoveries} in total, for ${N} requests`);
    expect(early).toBe(SMALL.preAuthPerIpPerMin);
    expect(recoveries).toBeLessThanOrEqual(SMALL.preAuthPerIpPerMin + 10);
    expect(codes.filter((c) => c === 401).length).toBe(SMALL.preAuthPerIpPerMin);
    expect(codes.filter((c) => c === 429).length).toBe(N - SMALL.preAuthPerIpPerMin);
  }, 20_000);

  test("EV-1 (PoC P1): non-canonical junk naming a live master never reaches recovery", async () => {
    const env = await makeEnv(); const app = appAt(env, "203.0.113.81");
    const u = await liveMaster(env);
    recoveries = 0;
    const codes: number[] = [];
    for (let i = 0; i < N; i++) codes.push((await signed(app, newUser(), "GET", `/v1/masters/${u.address}/status`, undefined, { sig: JUNK })).status);
    expect(recoveries).toBe(0);
    expect(codes.filter((c) => c === 429).length).toBe(N - SMALL.preAuthPerIpPerMin);
  });

  test("EV-1: a master's own valid signatures past its per-master window are refused before recovery", async () => {
    const env = await makeEnv(); const app = appAt(env, "203.0.113.82", { getsPerMasterPerMin: 5 });
    const u = await liveMaster(env);
    recoveries = 0;
    const codes: number[] = [];
    for (let i = 0; i < 50; i++) codes.push((await signed(app, u, "GET", `/v1/masters/${u.address}/status`)).status);
    expect(codes.filter((c) => c === 200).length).toBe(5);
    expect(recoveries).toBe(5);
  });

  test("EV-1: behind the shared gateway address, the owner's signed requests inside a flood still succeed", async () => {
    const env = await makeEnv(); const app = appAt(env, "10.9.9.9", { slowLaneIntervalMs: 1 });
    const u = await liveMaster(env);
    const reqs: Request[] = [];
    for (let i = 0; i < N; i++) reqs.push(await strangerGet(u.address));
    const flood = Promise.all(reqs.map((r) => app.fetch(r)));
    const brake = signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true });
    const status = signed(app, u, "GET", `/v1/masters/${u.address}/status`);
    expect((await brake).status).toBe(200);
    expect((await status).status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    await flood;
    // and after the flood, with every budget spent, the owner is still served
    expect((await signed(app, u, "GET", `/v1/masters/${u.address}/status`)).status).toBe(200);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: false })).status).toBe(200);
  });

  test("EV-1: with the slow lane full, engaging the brake still waits its turn and is never refused", async () => {
    const env = await makeEnv(); const app = appAt(env, "10.9.9.9", { slowLaneIntervalMs: 1, slowLaneMax: 2 });
    const u = await liveMaster(env);
    const reqs: Request[] = [];
    for (let i = 0; i < N; i++) reqs.push(await strangerGet(u.address));
    const flood = Promise.all(reqs.map((r) => app.fetch(r)));
    const brake = await signed(app, u, "POST", `/v1/masters/${u.address}/reduce-only`, { on: true });
    expect(brake.status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    await flood;
  });

  test("EV-1: the owner's successful requests never use up the failure budget", async () => {
    const env = await makeEnv(); const app = appAt(env, "203.0.113.83");
    const u = await liveMaster(env);
    for (let i = 0; i < 3 * SMALL.preAuthPerIpPerMin; i++) expect((await signed(app, u, "GET", `/v1/masters/${u.address}/status`)).status).toBe(200);
    const r = await app.fetch(await strangerGet(u.address));
    expect(r.status).toBe(401);
  });
});

describe("Q3 EV-3 canonical signatures only", () => {
  async function setup() {
    const env = await makeEnv(); const app = appAt(env, "203.0.113.84");
    const u = await liveMaster(env);
    const path = `/v1/masters/${u.address}/reduce-only`;
    const raw = JSON.stringify({ on: false });
    const ts = testClock() + 1;
    const sig = await u.signMessage({ message: `POST\n${path}\n${sha256Hex(raw)}\n${ts}` });
    const send = (s: string) => app.fetch(new Request(`http://enclave${path}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": s } }));
    expect((await send(sig)).status).toBe(200);
    expect((await signed(app, u, "POST", path, { on: true })).status).toBe(200);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
    return { env, u, sig, send };
  }
  test("EV-3: the byte-identical replay is refused", async () => {
    const { env, u, sig, send } = await setup();
    expect((await send(sig)).status).toBe(401);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
  });
  test("EV-3 (PoC P2): the same signature with v rewritten 27/28 -> 0/1 is refused and the brake stays on", async () => {
    const { env, u, sig, send } = await setup();
    const v = parseInt(sig.slice(130), 16);
    const alt = sig.slice(0, 130) + (v - 27).toString(16).padStart(2, "0");
    expect(alt).not.toBe(sig);
    expect((await send(alt)).status).toBe(401);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
  });
  test("EV-3: the high-s twin of a used signature is refused", async () => {
    const { env, u, sig, send } = await setup();
    const s = BigInt(`0x${sig.slice(66, 130)}`), v = parseInt(sig.slice(130), 16);
    const twin = sig.slice(0, 66) + (SECP_N - s).toString(16).padStart(64, "0") + (v === 27 ? "1c" : "1b");
    expect((await send(twin)).status).toBe(401);
    expect(env.runner.master(u.address.toLowerCase())!.userBrake).toBe(true);
  });
});
