// Todo 25 (independent check 3, R1 variant): a flood from the owner's OWN source (the owner's IPv4 address, or other
// /64s of the owner's /48, e.g. a shared gateway) filled the owner's share of the slow lane, so the owner's signed
// brake was dropped (429). Now a master with a request key (sent once inside the owner's signed /agents call) is
// checked by an HMAC before any queueing or signature recovery: a missing or wrong MAC is refused at once with no
// recovery, and a correct one goes straight to recovery, so the junk costs nothing and the brake goes through first
// try. The owner signature is still required; the MAC only decides cost and order.
// Ported from the checker's PoC (zz-indep3, 4 junk per 5 ms pump = 800/s). Nothing reads wall time: the API clock and
// the lane timer are manual, and every step waits for the event loop to go quiet (turn counts, not milliseconds).
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { requestKey } from "../../../sdk/src/derive";
import { addMaster, makeEnv, newUser, testClock, TEST_REGION, TEST_T0 } from "./helpers";

const SMALL = { preAuthPerIpPerMin: 40, preAuthPerNet48PerMin: 160, preAuthGlobalPerMin: 400, recoverFailsPerIpMasterPerMin: 20 };
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const INTERVAL = 5;
const PER_PUMP = 4; // 800/s at a 5 ms pump
const ROOT = ("0x" + "5a".repeat(32)) as `0x${string}`; // not-a-key: a fixed test root

const mac = (key: string, method: string, path: string, body: string, ts: number, sig: string) =>
  createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(`${method}\n${path}\n${sha256Hex(body)}\n${ts}\n${sig.toLowerCase()}`).digest("hex");
const junkSig = (k: number) => `0x${"1".padStart(64, "0")}${k.toString(16).padStart(64, "0")}1b`;

async function harness(limits: Record<string, number> = {}) {
  let t = testClock();
  const clock = () => t;
  const timers: (() => void)[] = [];
  const schedule = (fn: () => void, ms: number) => void timers.push(() => { t += ms; fn(); });
  let recoveries = 0;
  const recover = (a: { message: string; signature: `0x${string}` }) => { recoveries++; return recoverMessageAddress(a); };
  const env: any = await makeEnv();
  const build = () => buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: clock, region: TEST_REGION, limits: { ...SMALL, slowLaneMax: 16, slowLaneIntervalMs: INTERVAL, ...limits }, schedule, recover } as any);
  let inner = build();
  const u = newUser(); await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", u.address);
  const key = requestKey(ROOT, 0);
  let settled = 0;
  const flood: Promise<Response>[] = [];
  const send = (ip: string, r: Request): Promise<Response> =>
    Promise.resolve(inner.fetch(r, { requestIP: () => ({ address: ip }) })).then((x) => { settled++; return x; });
  const quiet = async () => {
    let same = 0, last = "";
    while (same < 3) { await Bun.sleep(0); const k = `${settled}|${timers.length}`; same = k === last ? same + 1 : 0; last = k; }
  };
  const pump = async (): Promise<boolean> => { const f = timers.shift(); if (!f) return false; f(); await quiet(); return true; };
  const path = (p: string) => `/v1/masters/${u.address.toLowerCase()}/${p}`;
  /** The owner's request: signed by the master, with the MAC under `withKey` (null: no MAC header). */
  const ownerReq = async (method: string, p: string, body: unknown, o: { ts?: number; withKey?: string | null; sig?: string } = {}) => {
    const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
    const ts = o.ts ?? clock(), full = path(p);
    const sig = o.sig ?? (await u.signMessage({ message: `${method}\n${full}\n${sha256Hex(raw)}\n${ts}` }));
    const k = o.withKey === undefined ? key : o.withKey;
    const headers: Record<string, string> = { "x-subrosa-ts": String(ts), "x-subrosa-sig": sig, ...(method === "POST" ? { "content-type": "application/json" } : {}) };
    if (k) headers["x-subrosa-mac"] = mac(k, method, full, raw, ts, sig);
    return { req: () => new Request(`http://enclave${full}`, { method, headers, ...(method === "POST" ? { body: raw } : {}) }), ts, sig, raw, full };
  };
  const brakeJunk = (ip: string, k: number, withMac?: string) => {
    const ts = clock(), sig = junkSig(k), raw = JSON.stringify({ on: true }), full = path("reduce-only");
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig };
    if (withMac) headers["x-subrosa-mac"] = mac(withMac, "POST", full, raw, ts, sig);
    flood.push(send(ip, new Request(`http://enclave${full}`, { method: "POST", body: raw, headers })));
  };
  /** Sends the owner's request from `ip`, then pumps (calling `between` after each) until it is answered. */
  const ownerSend = async (ip: string, r: Request, between: () => void = () => {}) => {
    let status = 0;
    void send(ip, r).then((x) => { status = x.status; });
    await quiet();
    let n = 0;
    while (status === 0 && n < 20_000 && (await pump())) { n++; between(); await quiet(); }
    return { status, pumps: n };
  };
  /** The owner's signed /agents (renewal) carrying the request key, as the web does at approval. */
  const register = async (ip: string, k: string = key, macKey: string | null = null) => {
    const o = await ownerReq("POST", "agents", { venue: "hl-tradexyz", reqKey: k }, { withKey: macKey });
    return ownerSend(ip, o.req());
  };
  const drain = async () => { while (await pump()); return (await Promise.all(flood)).map((x) => x.status); };
  return { env, u, key, clock, advance: (ms: number) => { t += ms; }, quiet, pump, timers, ownerReq, ownerSend, brakeJunk, register, drain,
    recoveries: () => recoveries, restart: () => { inner = build(); }, send, braked: () => env.runner.master(u.address.toLowerCase())!.userBrake as boolean };
}

describe("todo 25: owner request MAC", () => {
  for (const [name, ownerIp, junkIp] of [
    ["the owner's own IPv4 address", "198.51.100.7", (_k: number) => "198.51.100.7"],
    ["other /64s of the owner's /48", "2001:db8:7:1::5", (k: number) => `2001:db8:7:${(k % 60_000).toString(16)}::9`],
  ] as const) {
    test(`checker PoC, junk from ${name} at 800/s during and after the brake: the owner's brake goes through first try`, async () => {
      const h = await harness({ preAuthPerIpPerMin: 120, preAuthPerNet48PerMin: 480, preAuthGlobalPerMin: 2400, recoverFailsPerIpMasterPerMin: 120, slowLaneMax: 4096 });
      expect((await h.register(ownerIp, h.key, null)).status).toBe(200);
      const base = h.recoveries();
      let k = 1;
      for (; k <= 3000; k++) h.brakeJunk(junkIp(k), k);
      await h.quiet();
      const flood = () => { for (let i = 0; i < PER_PUMP; i++, k++) h.brakeJunk(junkIp(k), k); };
      const on = await h.ownerReq("POST", "reduce-only", { on: true });
      const r1 = await h.ownerSend(ownerIp, on.req(), flood);
      expect(r1).toEqual({ status: 200, pumps: 0 });
      expect(h.braked()).toBe(true);
      // after the brake: lift and engage again under the same flood
      for (; k <= 6000; k++) h.brakeJunk(junkIp(k), k);
      h.advance(1000);
      const off = await h.ownerReq("POST", "reduce-only", { on: false });
      expect(await h.ownerSend(ownerIp, off.req(), flood)).toEqual({ status: 200, pumps: 0 });
      h.advance(1000);
      const on2 = await h.ownerReq("POST", "reduce-only", { on: true });
      expect(await h.ownerSend(ownerIp, on2.req(), flood)).toEqual({ status: 200, pumps: 0 });
      expect(h.braked()).toBe(true);
      const statuses = await h.drain();
      expect(statuses.length).toBe(6000);
      expect(statuses.every((s) => s === 401 || s === 429)).toBe(true);
      // junk never reached a recovery and never took a lane place: only the owner's three brakes were recovered
      expect(h.recoveries() - base).toBe(3);
      expect(h.timers.length).toBe(0);
    }, 120_000);
  }

  test("junk with a MAC under a wrong key is refused without a recovery", async () => {
    const h = await harness();
    expect((await h.register("192.0.2.9", h.key, null)).status).toBe(200);
    const base = h.recoveries();
    const wrong = requestKey(ROOT, 1);
    for (let k = 1; k <= 500; k++) h.brakeJunk("192.0.2.66", k, wrong);
    const st = await h.drain();
    expect(st.every((s) => s === 401 || s === 429)).toBe(true);
    expect(h.recoveries() - base).toBe(0);
  });

  test("a missing MAC is refused once the master has a request key, even with the owner's own signature", async () => {
    const h = await harness();
    expect((await h.register("192.0.2.9", h.key, null)).status).toBe(200);
    const base = h.recoveries();
    const r = await h.ownerReq("POST", "reduce-only", { on: true }, { withKey: null });
    expect((await h.ownerSend("192.0.2.9", r.req())).status).toBe(401);
    expect(h.recoveries() - base).toBe(0);
    expect(h.braked()).toBe(false);
  });

  test("a stolen request key without the owner signature still fails (the signature is always verified)", async () => {
    const h = await harness();
    expect((await h.register("192.0.2.9", h.key, null)).status).toBe(200);
    const base = h.recoveries();
    const thief = newUser();
    const ts = h.clock(), full = `/v1/masters/${h.u.address.toLowerCase()}/reduce-only`, raw = JSON.stringify({ on: true });
    const sig = await thief.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${ts}` });
    const r = await h.ownerReq("POST", "reduce-only", { on: true }, { ts, sig });
    expect((await h.ownerSend("203.0.113.5", r.req())).status).toBe(401);
    expect(h.recoveries() - base).toBe(1);
    expect(h.braked()).toBe(false);
  });

  test("an observed MAC moved onto another signature is refused without a recovery (the MAC binds the signature)", async () => {
    const h = await harness();
    expect((await h.register("192.0.2.9", h.key, null)).status).toBe(200);
    const good = await h.ownerReq("POST", "reduce-only", { on: true });
    const seenMac = good.req().headers.get("x-subrosa-mac")!;
    const base = h.recoveries();
    for (let k = 1; k <= 50; k++) {
      const r = new Request(`http://enclave${good.full}`, { method: "POST", body: good.raw, headers: { "content-type": "application/json", "x-subrosa-ts": String(good.ts), "x-subrosa-sig": junkSig(k), "x-subrosa-mac": seenMac } });
      expect([401, 429]).toContain((await h.send("203.0.113.5", r)).status);
    }
    expect(h.recoveries() - base).toBe(0);
    expect((await h.ownerSend("192.0.2.9", good.req())).status).toBe(200);
  });

  test("a replayed MAC and signature fail: once inside the window (seen), and outside it without a recovery", async () => {
    const h = await harness();
    expect((await h.register("192.0.2.9", h.key, null)).status).toBe(200);
    const good = await h.ownerReq("POST", "reduce-only", { on: true });
    expect((await h.ownerSend("192.0.2.9", good.req())).status).toBe(200);
    const base = h.recoveries();
    expect((await h.ownerSend("192.0.2.9", good.req())).status).toBe(401);
    h.advance(61_000);
    expect((await h.ownerSend("192.0.2.9", good.req())).status).toBe(401);
    // an old MAC re-made for a fresh ts does not verify either
    const r = new Request(`http://enclave${good.full}`, { method: "POST", body: good.raw, headers: { "content-type": "application/json", "x-subrosa-ts": String(h.clock()), "x-subrosa-sig": good.sig, "x-subrosa-mac": good.req().headers.get("x-subrosa-mac")! } });
    expect((await h.send("192.0.2.9", r)).status).toBe(401);
    expect(h.recoveries() - base).toBe(0);
  });

  test("the request key is never returned, survives a restart sealed, and a renewal rotates it", async () => {
    const h = await harness();
    const logs: string[] = [];
    const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
    for (const n of ["log", "error", "warn", "info"] as const) (console as any)[n] = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
    try {
      const o = await h.ownerReq("POST", "agents", { venue: "hl-tradexyz", reqKey: h.key }, { withKey: null });
      const res = await h.send("192.0.2.9", o.req());
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text.toLowerCase()).not.toContain(h.key.slice(2).toLowerCase());
      const st = await h.ownerReq("GET", "status", undefined);
      const sres = await h.send("192.0.2.9", st.req());
      expect(sres.status).toBe(200);
      expect((await sres.text()).toLowerCase()).not.toContain(h.key.slice(2).toLowerCase());
      // kept only inside the sealer (one sealed index), never in a sealed name
      expect(await h.env.sealer.has("reqkeys/index")).toBe(true);
      h.restart();
      const noMac = await h.ownerReq("POST", "reduce-only", { on: true }, { withKey: null });
      expect((await h.ownerSend("192.0.2.9", noMac.req())).status).toBe(401);
      // rotation: a renewal MACed under the old key installs the new one
      const next = requestKey(ROOT, 7);
      h.advance(1000);
      expect((await h.register("192.0.2.9", next, h.key)).status).toBe(200);
      h.advance(1000);
      const old = await h.ownerReq("POST", "reduce-only", { on: true }, { withKey: h.key });
      expect((await h.ownerSend("192.0.2.9", old.req())).status).toBe(401);
      const fresh = await h.ownerReq("POST", "reduce-only", { on: true }, { withKey: next });
      expect((await h.ownerSend("192.0.2.9", fresh.req())).status).toBe(200);
    } finally { Object.assign(console, orig); }
    for (const l of logs) { expect(l.toLowerCase()).not.toContain(h.key.slice(2)); }
  });

  test("a malformed request key is refused and nothing is stored", async () => {
    const h = await harness();
    const o = await h.ownerReq("POST", "agents", { venue: "hl-tradexyz", reqKey: "0x1234" }, { withKey: null });
    expect((await h.send("192.0.2.9", o.req())).status).toBe(400);
    h.advance(1000);
    const noMac = await h.ownerReq("POST", "reduce-only", { on: true }, { withKey: null });
    expect((await h.ownerSend("192.0.2.9", noMac.req())).status).toBe(200);
  });

  test("a master with no request key keeps the bounded slow lane (junk still queues, owner signature still checked)", async () => {
    const h = await harness();
    for (let k = 1; k <= 200; k++) h.brakeJunk("192.0.2.66", k);
    await h.quiet();
    expect(h.timers.length).toBeGreaterThan(0);
    const st = await h.drain();
    expect(st.every((s) => s === 401 || s === 429)).toBe(true);
    expect(h.recoveries()).toBeGreaterThan(0);
  });
});
