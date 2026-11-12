// EV-1s (todo 28), ported from the rescore-5 PoC (zz-rescore5-displace): under 090cf03 a key-holding stranger with 500
// self-registered keyed masters spent the shared keyed global tier, pushed an unrelated keyed owner's brake into the slow
// lane and displaced it there (429 on 5 of 5 tries). Now a keyed master draws only on its own budget and waits only in
// its own queue. Production default limits unless stated; nothing here reads wall time (injected clock and schedule).
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS, keyedBudgetWorstCase, RECOVER_MS } from "../../src/enclave/limits";
import { addMaster, approve, makeEnv, newUser, testClock, TEST_REGION, TEST_T0 } from "./helpers";

const KEY = "0x" + "7c".repeat(32), OWNER_KEY = "0x" + "3d".repeat(32);
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const mac = (key: string, msg: string) => createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(msg).digest("hex");
const junkSig = (k: number) => `0x${"1".padStart(64, "0")}${k.toString(16).padStart(64, "0")}1b`;
const L = DEFAULT_LIMITS, M = 500;

async function setup(limits?: any) {
  let t = testClock();
  const timers: (() => void)[] = [];
  const schedule = (fn: () => void, ms: number) => void timers.push(() => { t += ms; fn(); });
  let recoveries = 0, settled = 0;
  const recover = (a: { message: string; signature: `0x${string}` }) => { recoveries++; return recoverMessageAddress(a); };
  const env: any = await makeEnv();
  const api = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => t, region: TEST_REGION, schedule, recover, limits } as any);
  const send = (ip: string, r: Request) => Promise.resolve(api.fetch(r, { requestIP: () => ({ address: ip }) })).then((x: Response) => { settled++; return x; });
  const quiet = async () => { let same = 0, last = ""; while (same < 5) { await Bun.sleep(0); const k = `${settled}|${timers.length}|${recoveries}`; same = k === last ? same + 1 : 0; last = k; } };
  const signed = async (u: any, path: string, body: unknown, key: string | null) => {
    const raw = JSON.stringify(body), full = `/v1/masters/${u.address.toLowerCase()}/${path}`;
    const sig = await u.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${t}` });
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return new Request(`http://enclave${full}`, { method: "POST", body: raw, headers });
  };
  const junk = (u: any, ip: string, k: number, key: string | null = KEY) => {
    const raw = JSON.stringify({ on: true }), full = `/v1/masters/${u.address.toLowerCase()}/reduce-only`, sig = junkSig(k);
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return send(ip, new Request(`http://enclave${full}`, { method: "POST", body: raw, headers }));
  };
  const pumpN = async (n: number) => { let i = 0; for (; i < n; i++) { const f = timers.shift(); if (!f) break; f(); for (let j = 0; j < 5; j++) await Bun.sleep(0); } return i; };
  const drain = async () => { for (let i = 0; i < 100_000 && timers.length; i++) await pumpN(1); };
  return { env, send, signed, junk, quiet, pumpN, drain, timers, now: () => t, advance: (ms: number) => { t += ms; }, recoveries: () => recoveries };
}

const OWNER_IP = "192.0.2.9";
const SENDERS = Array.from({ length: 12 }, (_, i) => `203.0.113.${100 + i}`);
const B = L.recoverFailsPerKeyedMasterPerMin, SHARE = L.slowLanePerSource;

// the attacker: M self-registered keyed masters (10 per address a day), 12 sender addresses; the owner: one keyed master
async function scene(limits?: any) {
  const h = await setup(limits);
  const owner = newUser();
  await addMaster(h.env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", owner.address);
  expect((await h.send(OWNER_IP, await h.signed(owner, "agents", { venue: "hl-tradexyz", reqKey: OWNER_KEY }, null))).status).toBe(200);
  const users = Array.from({ length: M }, () => newUser());
  for (let i = 0; i < M; i++) { expect((await h.send(`198.51.100.${Math.floor(i / 10)}`, await h.signed(users[i], "agents", { venue: "hl-tradexyz", reqKey: KEY }, null))).status).toBe(200); await approve(h.env, users[i].address, h.now()); }
  let k = 1, sent = 0;
  const all: Promise<Response>[] = [];
  const wave = () => { for (const ip of SENDERS) for (const u of users) { all.push(h.junk(u, ip, k++)); sent++; } };
  // one brake try at a fresh timestamp; `first` is true when it was answered with no lane time at all
  const brake = async (maxPumps: number) => {
    h.advance(1);
    let status = 0, pumps = 0;
    void h.send(OWNER_IP, await h.signed(owner, "reduce-only", { on: true }, OWNER_KEY)).then((x: Response) => { status = x.status; });
    await h.quiet();
    const first = status !== 0;
    while (status === 0 && pumps < maxPumps && (await h.pumpN(1)) === 1) pumps++;
    return { status, first, pumps };
  };
  const braked = () => h.env.runner.master(owner.address.toLowerCase())?.userBrake as boolean;
  return { h, owner, users, wave, brake, braked, all, sent: () => sent };
}

describe("EV-1s: a keyed master is isolated from every other master's failures", () => {
  test("the worst-case arithmetic in limits.ts holds for the defaults: under 10% of one core", () => {
    const w = keyedBudgetWorstCase(L);
    expect(w.recoveriesPerMin).toBe(L.keyedMastersMax * B);
    expect(w.recoveriesPerMin * RECOVER_MS).toBeLessThan(6_000); // ms of one core in a minute
    expect(w.coreShare).toBeLessThan(0.1);
    expect(B).toBeGreaterThanOrEqual(1);
  });

  test("rescore 5 PoC: 500 keyed attacker masters flood from 12 addresses; the owner's brake is 200 on the first try, 5 of 5", async () => {
    const s = await scene();
    const b = s.h.recoveries();
    s.wave(); s.wave(); await s.h.quiet(); // spends every attacker master's own budget and fills their queues
    const immediate = s.h.recoveries() - b;
    expect(immediate).toBeLessThanOrEqual(M * B); // the arithmetic: masters x per-master budget, nothing more
    expect(s.h.timers.length).toBeGreaterThan(0); // the ring is busy with attacker waiters
    const tries: { status: number; first: boolean; pumps: number }[] = [];
    for (let i = 0; i < 5; i++) {
      s.wave(); await s.h.quiet(); // the flood continues: one more junk per source and master
      tries.push(await s.brake(0));
      if (i === 0) expect(s.braked()).toBe(true);
      await s.h.pumpN(200); // a second of lane time between tries
    }
    await s.h.drain();
    const st = await Promise.all(s.all);
    const total = s.h.recoveries() - b - 5;
    console.log(`EV-1s DISPLACE: owner ${JSON.stringify(tries.map((x) => x.status))} first-try ${tries.every((x) => x.first)}, attacker sent ${s.sent()}, immediate ${immediate}, attacker recoveries ${total}`);
    expect(tries.map((x) => x.status)).toEqual([200, 200, 200, 200, 200]);
    expect(tries.every((x) => x.first && x.pumps === 0)).toBe(true);
    expect(s.braked()).toBe(true);
    expect(st.every((x) => x.status === 401 || x.status === 429)).toBe(true);
    // every attacker recovery past the budgets was paced by the lane: one per pump, so never more than the budgets + the pumps run
    expect(total).toBeLessThanOrEqual(M * B + 5 * 200 + M * SHARE);
  }, 900_000);

  test("an owner who spent its OWN budget waits in its own queue: served in turn, never displaced by the others' flood", async () => {
    const s = await scene();
    s.wave(); s.wave(); await s.h.quiet();
    // the owner's key holder spends the owner's budget itself (correct MAC, junk signatures)
    const own = Array.from({ length: B }, (_, i) => s.h.junk(s.owner, OWNER_IP, 900_000 + i, OWNER_KEY));
    expect((await Promise.all(own)).every((x) => x.status === 401)).toBe(true);
    s.h.advance(1);
    let status = 0, pumps = 0;
    void s.h.send(OWNER_IP, await s.h.signed(s.owner, "reduce-only", { on: true }, OWNER_KEY)).then((x: Response) => { status = x.status; });
    await s.h.quiet();
    expect(status).toBe(0); // waiting: its own budget is spent
    const t0 = s.h.now();
    // the attackers keep arriving while it waits: every one of their masters refills its own queue each round
    while (status === 0 && pumps < 4 * (M + 1)) { if (pumps % 100 === 0) { s.wave(); await s.h.quiet(); } if ((await s.h.pumpN(1)) !== 1) break; pumps++; }
    const waited = s.h.now() - t0;
    console.log(`EV-1s OWN QUEUE: status ${status} after ${pumps} pumps, ${waited} ms of lane time`);
    expect(status).toBe(200);
    expect(s.braked()).toBe(true);
    expect(pumps).toBeLessThanOrEqual(M + 1); // one turn per waiting keyed master, then its own (no unkeyed waiters here)
    expect(waited).toBeLessThanOrEqual((M + 1) * L.slowLaneIntervalMs);
    await s.h.drain(); await Promise.all(s.all);
  }, 900_000);

  test("a full queue drops that master's own oldest waiter, and no one else's", async () => {
    const h = await setup();
    const a = newUser(), b = newUser();
    for (const [u, ip] of [[a, "198.51.100.1"], [b, "198.51.100.2"]] as const) { expect((await h.send(ip, await h.signed(u, "agents", { venue: "hl-tradexyz", reqKey: KEY }, null))).status).toBe(200); await approve(h.env, u.address, h.now()); }
    let k = 1;
    for (const u of [a, b]) await Promise.all(Array.from({ length: B }, () => h.junk(u, "203.0.113.1", k++))); // both budgets spent
    const bWait = h.junk(b, "203.0.113.2", k++); // b: one waiter
    let bDone = 0; void bWait.then((x) => { bDone = x.status; });
    const aAll = Array.from({ length: 50 * SHARE }, () => h.junk(a, "203.0.113.1", k++)); // a floods its own queue
    await h.quiet();
    expect(bDone).toBe(0); // still waiting: a's flood displaced only a's own waiters
    const before = h.recoveries();
    await h.drain();
    expect((await bWait).status).toBe(401); // served (a junk signature: recovered, refused)
    const sa = await Promise.all(aAll);
    expect(sa.filter((x) => x.status === 429).length).toBe(aAll.length - SHARE);
    expect(h.recoveries() - before).toBe(SHARE + 1);
  }, 120_000);

  test("the keyed ring and the unkeyed lane are served alternately: neither can starve the other", async () => {
    const h = await setup({ preAuthPerIpPerMin: 4, recoverFailsPerIpMasterPerMin: 4 });
    const keyed = Array.from({ length: 6 }, () => newUser()), plain = newUser();
    await addMaster(h.env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", plain.address); // live, no request key
    for (let i = 0; i < keyed.length; i++) { expect((await h.send(`198.51.100.${i}`, await h.signed(keyed[i], "agents", { venue: "hl-tradexyz", reqKey: KEY }, null))).status).toBe(200); await approve(h.env, keyed[i].address, h.now()); }
    let k = 1;
    for (const u of keyed) await Promise.all(Array.from({ length: B }, () => h.junk(u, "203.0.113.1", k++)));
    await Promise.all(Array.from({ length: 4 }, () => h.junk(plain, "203.0.113.7", k++, null))); // the unkeyed budget, spent by a stranger
    const order: string[] = [];
    const ks = keyed.map((u) => h.junk(u, "203.0.113.1", k++).then(() => void order.push("k")));
    const us = Array.from({ length: 3 }, () => h.junk(plain, "203.0.113.7", k++, null).then(() => void order.push("u")));
    await h.quiet();
    expect(order.length).toBe(0);
    await h.drain(); await Promise.all([...ks, ...us]);
    expect(order.join("")).toBe("ukukukkkk");
  }, 120_000);

  // todo 30 replaced the idle-key reclaim of todo 28 (a stranger could hold the cap by re-sending keys): a slot is
  // held only by a live agent. The full set of slot rules is in ev1t-slots-live-agent.test.ts.
  test("the cap on keyed masters: agentless keys hold no slot; a live keyed master keeps its key; a live newcomer past the cap is unkeyed", async () => {
    const h = await setup({ keyedMastersMax: 3 });
    const owner = newUser(), idle = [newUser(), newUser()], l1 = newUser(), l2 = newUser(), late = newUser();
    await addMaster(h.env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", owner.address);
    expect((await h.send(OWNER_IP, await h.signed(owner, "agents", { venue: "hl-tradexyz", reqKey: OWNER_KEY }, null))).status).toBe(200);
    for (const u of idle) expect((await h.send("198.51.100.1", await h.signed(u, "agents", { venue: "hl-tradexyz", reqKey: KEY }, null))).status).toBe(200);
    // the idle keys (no agent) are not in force: a request with no MAC is recovered
    let b = h.recoveries();
    for (const u of idle) await h.junk(u, "203.0.113.1", 1, null);
    expect(h.recoveries() - b).toBe(2);
    // two more live masters take the remaining slots, whatever the idle ones re-send
    for (const u of [l1, l2]) { expect((await h.send("198.51.100.2", await h.signed(u, "agents", { venue: "hl-tradexyz", reqKey: KEY }, null))).status).toBe(200); await approve(h.env, u.address, h.now()); }
    b = h.recoveries();
    for (const u of [owner, l1, l2]) await h.junk(u, "203.0.113.1", 2, null);
    expect(h.recoveries() - b).toBe(0); // judged by their MAC: no MAC, no recovery
    // the cap is full of live agents: a live newcomer's call still succeeds, says so, and stays unkeyed
    const r = await h.send("198.51.100.3", await h.signed(late, "agents", { venue: "hl-tradexyz", reqKey: KEY }, null));
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).requestKey).toBe("not-armed");
    await approve(h.env, late.address, h.now());
    h.advance(L.pendingTtlMs + 1);
    b = h.recoveries();
    await h.junk(late, "203.0.113.1", 3, null);
    expect(h.recoveries() - b).toBe(1);
    for (const u of [owner, l1, l2]) await h.junk(u, "203.0.113.1", 4, null);
    expect(h.recoveries() - b).toBe(1); // nobody lost a slot to the wait
    h.advance(1);
    expect((await h.send(OWNER_IP, await h.signed(owner, "reduce-only", { on: true }, OWNER_KEY))).status).toBe(200);
  }, 120_000);
});
