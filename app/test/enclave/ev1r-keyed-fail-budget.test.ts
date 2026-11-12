// EV-1r (todo 26, independent check 4): a master with a request key skipped every pre-recovery budget, and a failed
// recovery cleared its signature from `seen`. Anyone can key a master they own (one signed /agents call), so junk
// signatures with a correct MAC went straight to ecrecover: 5,000 junk from one IP = 5,000 recoveries, no 429.
// Now a correct MAC reserves the key holder's own failure budgets (per (client, master) and per master); past them the
// recovery waits in the same bounded slow lane an unkeyed master gets, and a failed signature stays in `seen`.
// Strangers cannot pass the MAC, so they cannot spend those budgets: the owner's request still goes through first try.
// Ported from the checker's PoC (zz-indep4). The API clock and the lane timer are injected (ApiDeps.schedule).
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS } from "../../src/enclave/limits";
import { addMaster, approve, makeEnv, newUser, testClock, TEST_REGION, TEST_T0 } from "./helpers";

const KEY = "0x" + "7c".repeat(32);
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const mac = (key: string, msg: string) => createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(msg).digest("hex");
const junkSig = (k: number) => `0x${"1".padStart(64, "0")}${k.toString(16).padStart(64, "0")}1b`;
const L = DEFAULT_LIMITS;

async function setup(o: { owner?: boolean } = {}) {
  let t = testClock();
  const timers: (() => void)[] = [];
  const schedule = (fn: () => void, ms: number) => void timers.push(() => { t += ms; fn(); });
  let recoveries = 0;
  const recover = (a: { message: string; signature: `0x${string}` }) => { recoveries++; return recoverMessageAddress(a); };
  const env: any = await makeEnv();
  // production default limits (no overrides)
  const api = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => t, region: TEST_REGION, schedule, recover } as any);
  let settled = 0;
  const send = (ip: string, r: Request) => Promise.resolve(api.fetch(r, { requestIP: () => ({ address: ip }) })).then((x: Response) => { settled++; return x; });
  const user = newUser(); // attacker: a brand-new address (never approved); owner: a live master
  if (o.owner) await addMaster(env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", user.address);
  const base = `/v1/masters/${user.address.toLowerCase()}`;
  const quiet = async () => {
    let same = 0, last = "";
    while (same < 3) { await Bun.sleep(0); const k = `${settled}|${timers.length}`; same = k === last ? same + 1 : 0; last = k; }
  };
  const drain = async () => { for (let f; (f = timers.shift()); ) { f(); await quiet(); } };
  const signedReq = async (path: string, body: unknown, key: string | null) => {
    const raw = JSON.stringify(body), full = `${base}/${path}`;
    const sig = await user.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${t}` });
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return new Request(`http://enclave${full}`, { method: "POST", body: raw, headers });
  };
  const register = async (body: unknown, ip = "203.0.113.50") => {
    const p = send(ip, await signedReq("agents", body, null));
    await quiet(); await drain();
    const r = await p;
    // todo 30: a key is in force only for a master with a live agent
    if ((body as any).reqKey && r.status === 200) await approve(env, user.address, t);
    return r;
  };
  const junk = (k: number, key: string | null, ip = "203.0.113.50") => {
    const raw = JSON.stringify({ on: true }), full = `${base}/reduce-only`, sig = junkSig(k);
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return send(ip, new Request(`http://enclave${full}`, { method: "POST", body: raw, headers }));
  };
  /** The owner's real brake from `ip`: answered without any lane pump? */
  const ownerBrake = async (ip: string) => {
    let status = 0, pumps = 0;
    void send(ip, await signedReq("reduce-only", { on: true }, KEY)).then((x: Response) => { status = x.status; });
    await quiet();
    while (status === 0 && pumps < 20_000) { const f = timers.shift(); if (!f) break; f(); pumps++; await quiet(); }
    return { status, pumps };
  };
  const braked = () => env.runner.master(user.address.toLowerCase())?.userBrake as boolean;
  return { register, junk, ownerBrake, braked, timers, quiet, drain, advance: (ms: number) => { t += ms; }, recoveries: () => recoveries };
}
const N = 5000;
const BOUND1 = L.recoverFailsPerKeyedMasterPerMin + L.slowLanePerSource; // EV-1s: the master's own budget, then its own queue

describe("EV-1r: a request key does not lift the failure budget", () => {
  test("5000 junk with the key holder's own MAC, one IP, one instant: recoveries bounded by the budget, the rest 429", async () => {
    const h = await setup();
    expect((await h.register({ venue: "hl-tradexyz", reqKey: KEY })).status).toBe(200);
    const b = h.recoveries();
    const all = Array.from({ length: N }, (_, k) => h.junk(k + 1, KEY));
    await h.quiet();
    const immediate = h.recoveries() - b;
    await h.drain();
    const st = await Promise.all(all);
    const n429 = st.filter((r) => r.status === 429).length;
    console.log(`EV-1r: ${immediate} immediate, ${h.recoveries() - b} recoveries in all for ${N} junk, 429s ${n429}`);
    expect(immediate).toBeLessThanOrEqual(L.recoverFailsPerKeyedMasterPerMin);
    expect(h.recoveries() - b).toBeLessThanOrEqual(BOUND1);
    expect(st.every((r) => r.status === 401 || r.status === 429)).toBe(true);
    expect(n429).toBeGreaterThanOrEqual(N - BOUND1);
  }, 120_000);

  test("the same junk from many IPs is bounded per master", async () => {
    const h = await setup();
    expect((await h.register({ venue: "hl-tradexyz", reqKey: KEY })).status).toBe(200);
    const b = h.recoveries(), IPS = 50;
    const all = Array.from({ length: N }, (_, k) => h.junk(k + 1, KEY, `198.51.100.${k % IPS}`));
    await h.quiet();
    const immediate = h.recoveries() - b;
    await h.drain();
    const st = await Promise.all(all);
    expect(immediate).toBeLessThanOrEqual(L.recoverFailsPerKeyedMasterPerMin);
    expect(h.recoveries() - b).toBeLessThanOrEqual(BOUND1); // EV-1s: one queue per master, whatever the addresses
    expect(st.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(N - BOUND1);
  }, 120_000);

  test("a repeat of one junk request costs one recovery (a failed signature stays in seen)", async () => {
    const h = await setup();
    expect((await h.register({ venue: "hl-tradexyz", reqKey: KEY })).status).toBe(200);
    const b = h.recoveries();
    for (let i = 0; i < 1000; i++) expect([401, 429]).toContain((await h.junk(1, KEY)).status);
    expect(h.recoveries() - b).toBe(1);
  }, 120_000);

  test("the keyed owner's brake goes through first try after a stranger flood on the same master", async () => {
    const h = await setup({ owner: true });
    expect((await h.register({ venue: "hl-tradexyz", reqKey: KEY }, "192.0.2.9")).status).toBe(200);
    const b = h.recoveries();
    // strangers: no MAC and a wrong MAC, from the owner's own address and from others
    const flood = [
      ...Array.from({ length: 2000 }, (_, k) => h.junk(k + 1, null, k % 2 ? "192.0.2.9" : `198.51.100.${k % 200}`)),
      ...Array.from({ length: 2000 }, (_, k) => h.junk(k + 5001, "0x" + "11".repeat(32), k % 2 ? "192.0.2.9" : `198.51.100.${k % 200}`)),
    ];
    await h.quiet();
    expect(await h.ownerBrake("192.0.2.9")).toEqual({ status: 200, pumps: 0 });
    expect(h.braked()).toBe(true);
    expect(h.recoveries() - b).toBe(1);
    expect((await Promise.all(flood)).every((r) => r.status === 401 || r.status === 429)).toBe(true);
  }, 120_000);

  test("strangers' failures counted before the master was keyed do not carry over into its keyed budget", async () => {
    const h = await setup({ owner: true });
    // the owner's master is live without a key; strangers on the owner's own address spend its (client, master) budget
    const before = Array.from({ length: 1000 }, (_, k) => h.junk(k + 1, null, "192.0.2.9"));
    await h.quiet(); await h.drain(); await Promise.all(before);
    expect((await h.register({ venue: "hl-tradexyz", reqKey: KEY }, "192.0.2.9")).status).toBe(200);
    expect(await h.ownerBrake("192.0.2.9")).toEqual({ status: 200, pumps: 0 });
    expect(h.braked()).toBe(true);
  }, 120_000);

  test("past the key holder's own failure budget the owner's brake waits in its own queue, never refused", async () => {
    const h = await setup({ owner: true });
    expect((await h.register({ venue: "hl-tradexyz", reqKey: KEY }, "192.0.2.9")).status).toBe(200);
    const flood = Array.from({ length: L.recoverFailsPerKeyedMasterPerMin + 50 }, (_, k) => h.junk(k + 1, KEY, `198.51.100.${k % 10}`));
    await h.quiet();
    const r = await h.ownerBrake("192.0.2.9");
    expect(r.status).toBe(200);
    expect(r.pumps).toBeGreaterThan(0);
    expect(r.pumps).toBeLessThanOrEqual(L.slowLanePerSource); // its own queue only: the newest of at most slowLanePerSource
    expect(h.braked()).toBe(true);
    await h.drain(); await Promise.all(flood);
  }, 120_000);

  test("control: the same attacker master WITHOUT a request key is bounded (budget, then the slow lane and 429)", async () => {
    const h = await setup();
    expect((await h.register({ venue: "hl-tradexyz" })).status).toBe(200);
    const b = h.recoveries();
    const all = Array.from({ length: N }, (_, k) => h.junk(k + 1, null));
    for (let i = 0; i < 20; i++) await Bun.sleep(0);
    const immediate = h.recoveries() - b;
    await h.drain();
    const st = await Promise.all(all);
    expect(immediate).toBeLessThanOrEqual(600);
    expect(h.recoveries() - b).toBeLessThanOrEqual(600);
    expect(st.filter((r) => r.status === 429).length).toBe(N - 599);
  }, 120_000);

  test("control: junk with a wrong MAC on the keyed master costs zero recoveries", async () => {
    const h = await setup();
    expect((await h.register({ venue: "hl-tradexyz", reqKey: KEY })).status).toBe(200);
    const b = h.recoveries();
    const st = await Promise.all(Array.from({ length: N }, (_, k) => h.junk(k + 1, "0x" + "11".repeat(32))));
    expect(h.recoveries() - b).toBe(0);
    expect(st.filter((r) => r.status === 429).length).toBeGreaterThan(0);
  }, 120_000);
});
