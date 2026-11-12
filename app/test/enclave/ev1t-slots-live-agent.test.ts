// Todo 30 regression (EV-1t, EV-5), from the rescore-6 PoC (audit/rescore-1 .audit-grade/pocs/zz-rescore6-capfill).
// EV-1t: a stranger registers keyedMastersMax masters with request keys and keeps re-sending them. None of them has a
// live agent, so none holds a key slot, and an honest newcomer with a live agent is keyed and brakes first try.
// EV-5: validly signed requests from a slot holder are held to its own per-minute window; the excess queues.
// Production default limits unless stated. Injected clock and schedule; mock venues only; nothing here signs for or
// talks to any chain.
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS, keyedWindowWorstCase } from "../../src/enclave/limits";
import { addMaster, makeEnv, newUser, testClock, TEST_REGION } from "./helpers";

const KEY = "0x" + "7c".repeat(32), OWNER_KEY = "0x" + "3d".repeat(32);
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const mac = (key: string, msg: string) => createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(msg).digest("hex");
const junkSig = (k: number) => `0x${"1".padStart(64, "0")}${k.toString(16).padStart(64, "0")}1b`;
const L = DEFAULT_LIMITS, HOUR = 3_600_000, MIN = 60_000;
const OWNER_IP = "192.0.2.9";

async function setup(limits?: any) {
  let t = testClock();
  const timers: (() => void)[] = [];
  const schedule = (fn: () => void, ms: number) => void timers.push(() => { t += ms; fn(); });
  let recoveries = 0, settled = 0;
  const recover = (a: { message: string; signature: `0x${string}` }) => { recoveries++; return recoverMessageAddress(a); };
  const env: any = await makeEnv();
  const alerts: string[] = [];
  const api = buildApi({ logLine: (x: string) => alerts.push(x), vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => t, region: TEST_REGION, schedule, recover, limits, allowedVenues: ["hl-tradexyz", "arcus"] } as any);
  const send = (ip: string, r: Request) => Promise.resolve(api.fetch(r, { requestIP: () => ({ address: ip }) })).then((x: Response) => { settled++; return x; });
  const quiet = async () => { let same = 0, last = ""; while (same < 40) { await Bun.sleep(0); const k = `${settled}|${timers.length}|${recoveries}`; same = k === last ? same + 1 : 0; last = k; } };
  const signed = async (u: any, path: string, body: unknown, key: string | null) => {
    const raw = JSON.stringify(body), full = `/v1/masters/${u.address.toLowerCase()}/${path}`;
    const sig = await u.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${t}` });
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return new Request(`http://enclave${full}`, { method: "POST", body: raw, headers });
  };
  // a junk signature naming `u`, with no MAC unless a key is given (a stranger has no key)
  const junk = (u: any, ip: string, k: number, key: string | null = null) => {
    const raw = JSON.stringify({ on: true }), full = `/v1/masters/${u.address.toLowerCase()}/reduce-only`, sig = junkSig(k);
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return send(ip, new Request(`http://enclave${full}`, { method: "POST", body: raw, headers }));
  };
  const pumpN = async (n: number) => { let i = 0; for (; i < n; i++) { const f = timers.shift(); if (!f) break; f(); for (let j = 0; j < 5; j++) await Bun.sleep(0); } return i; };
  const quiet1 = async () => { for (let j = 0; j < 8; j++) await Bun.sleep(0); };
  return { env, alerts, send, signed, quiet1, junk, quiet, pumpN, timers, now: () => t, advance: (ms: number) => { t += ms; }, recoveries: () => recoveries };
}
type H = Awaited<ReturnType<typeof setup>>;

// The stranger: `n` brand-new masters, each registered with a request key by one signed POST /agents (venue
// hl-tradexyz, in the default venue list). Ten per /64 a day (newMastersPerIpPerDay), 500 an hour overall
// (newMastersPerHour), so 1,536 take three hours and a few minutes from 154 /64s of one /48. No funds, no venue
// account and no approval are needed: the agent is never activated.
async function fill(h: H, n: number) {
  const users = Array.from({ length: n }, () => newUser());
  let ok = 0, signup = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && i % L.newMastersPerHour === 0) h.advance(HOUR + 1);
    const r = await h.send(`2001:db8:a:${Math.floor(i / 10).toString(16)}::1`, await h.signed(users[i], "agents", { venue: "hl-tradexyz", reqKey: KEY }, null));
    if (r.status === 200) ok++;
    // side effect while filling: the stranger has used the hour's newMastersPerHour, so an honest brand-new user's
    // first signed POST /agents (from an unrelated address) is refused until the hour turns
    if (i === L.newMastersPerHour - 1) signup = (await h.send("192.0.2.77", await h.signed(newUser(), "agents", { venue: "hl-tradexyz", reqKey: OWNER_KEY }, null))).status;
  }
  return { users, ok, signup };
}
// Holding the cap: every key is re-sent by its master's own signed POST /agents before it is pendingTtlMs old, which
// resets keyedAt (api.ts setReqKey) so the reclaim never finds a spare. 50 masters per /64 (agentsPerIpPerHour is 60).
async function refresh(h: H, users: any[], round: number) {
  let ok = 0;
  for (let i = 0; i < users.length; i++) {
    const r = await h.send(`2001:db8:b:${(round * 256 + Math.floor(i / 50)).toString(16)}::1`, await h.signed(users[i], "agents", { venue: "hl-tradexyz", reqKey: KEY }, KEY));
    if (r.status === 200) ok++;
  }
  return ok;
}

// The honest newcomer: first signed POST /agents with a request key (what the web client sends), then the approval
// (treated as posted, as addMaster does), so the master is live with an agent and a mandate.
async function newcomer(h: H) {
  const owner = newUser();
  const reg = (await h.send(OWNER_IP, await h.signed(owner, "agents", { venue: "hl-tradexyz", reqKey: OWNER_KEY }, null))).status;
  await addMaster(h.env, h.now(), "quiet-dip", QD, "hl-tradexyz", owner.address);
  // keyed or not: a junk signature with no MAC is recovered only for a master WITHOUT a key
  const b = h.recoveries();
  h.advance(1);
  await h.junk(owner, "192.0.2.200", 999_999_999);
  const keyed = h.recoveries() - b === 0;
  return { owner, reg, keyed };
}

type Attack = "same-address" | "many-addresses";
// same-address: the R1v flood (junk naming the owner from the address the owner shares with strangers, e.g. the
//   gateway's), 3,000 at once then 4 per lane interval (800 a second).
// many-addresses: junk naming the owner from 6,000 separate IPv4 addresses, one each per second.
async function attack(h: H, owner: any, kind: Attack, tries = 5) {
  let k = 1, sent = 0;
  const all: Promise<Response>[] = [];
  const b = h.recoveries();
  const out: { status: number; pumps: number }[] = [];
  const ip = (i: number) => `10.${1 + Math.floor(i / 65536)}.${Math.floor(i / 256) % 256}.${i % 256}`;
  const wave = () => { for (let i = 0; i < 6000; i++) { all.push(h.junk(owner, ip(i), k++)); sent++; } };
  const drip = () => { for (let i = 0; i < 4; i++) { all.push(h.junk(owner, OWNER_IP, k++)); sent++; } };
  if (kind === "same-address") { for (let i = 0; i < 3000; i++) { all.push(h.junk(owner, OWNER_IP, k++)); sent++; } }
  else { wave(); wave(); }
  await h.quiet();
  for (let i = 0; i < tries; i++) {
    h.advance(1);
    let status = 0, pumps = 0;
    void h.send(OWNER_IP, await h.signed(owner, "reduce-only", { on: true }, OWNER_KEY)).then((x: Response) => { status = x.status; });
    await h.quiet();
    if (kind === "same-address") {
      while (status === 0 && pumps < 20_000 && (await h.pumpN(1)) === 1) { pumps++; drip(); await h.quiet(); }
    } else {
      for (let w = 0; w < 30 && status === 0; w++) { wave(); await h.quiet(); for (let p = 0; p < 200 && status === 0; p++) { if ((await h.pumpN(1)) !== 1) break; pumps++; } }
      for (let p = 0; status === 0 && p < 3 * L.slowLaneMax; p++) { await h.pumpN(1); pumps++; }
    }
    out.push({ status, pumps });
  }
  return { out, sent, recoveries: h.recoveries() - b - out.filter((x) => x.status === 200).length, braked: h.env.runner.master(owner.address.toLowerCase())?.userBrake };
}

async function scenario(mode: "fill-and-hold" | "fill-then-idle" | "no-stranger", kind: Attack) {
  const h = await setup();
  let filled = 0, signup = 0, refreshed: number[] = [];
  if (mode !== "no-stranger") {
    const f = await fill(h, L.keyedMastersMax);
    filled = f.ok; signup = f.signup;
    if (mode === "fill-and-hold") {
      // two hold rounds, 9 minutes apart; the newcomer arrives 9 minutes after the second
      refreshed.push(await refresh(h, f.users, 0)); h.advance(9 * MIN);
      refreshed.push(await refresh(h, f.users, 1)); h.advance(9 * MIN);
    } else h.advance(18 * MIN);
  }
  const n = await newcomer(h);
  const a = await attack(h, n.owner, kind);
  return { filled, signup, refreshed, reg: n.reg, keyed: n.keyed, ...a };
}
const line = (tag: string, r: Awaited<ReturnType<typeof scenario>>) =>
  console.log(`${tag}: stranger /agents calls answered 200 ${r.filled}, hold rounds ok ${JSON.stringify(r.refreshed)}, honest sign-up in a filled hour ${r.signup}, newcomer /agents ${r.reg}, newcomer keyed ${r.keyed}, owner brake ${JSON.stringify(r.out.map((x) => x.status))} pumps ${JSON.stringify(r.out.map((x) => x.pumps))}, brake set ${r.braked}, junk sent ${r.sent}, junk recoveries ${r.recoveries}`);

describe("rescore 6: the keyed-master cap, filled and held by a stranger", () => {
  test("PoC 1: cap-fill attempt, held by re-sending; the newcomer is keyed; junk from the newcomer's shared address (R1v flood)", async () => {
    const r = await scenario("fill-and-hold", "same-address");
    line("CAPFILL same-address", r);
    expect(r.filled).toBe(L.keyedMastersMax); // every stranger call still answers 200
    expect(r.refreshed[1]).toBe(L.keyedMastersMax);
    expect(r.reg).toBe(200);
    expect(r.keyed).toBe(true);
    expect(r.out).toEqual(Array(5).fill({ status: 200, pumps: 0 }));
    expect(r.braked).toBe(true);
    expect(r.recoveries).toBe(0); // no junk naming the newcomer reached a recovery
  }, 900_000);
  test("PoC 2: cap-fill attempt, held by re-sending; the newcomer is keyed; junk from 6,000 separate addresses", async () => {
    const r = await scenario("fill-and-hold", "many-addresses");
    line("CAPFILL many-addresses", r);
    expect(r.keyed).toBe(true);
    expect(r.out).toEqual(Array(5).fill({ status: 200, pumps: 0 }));
    expect(r.braked).toBe(true);
    expect(r.recoveries).toBe(0);
  }, 900_000);
  test("control A: no stranger at the cap; the same two floods", async () => {
    for (const kind of ["same-address", "many-addresses"] as const) {
      const r = await scenario("no-stranger", kind);
      line(`CONTROL-A ${kind}`, r);
      expect(r.keyed).toBe(true);
      expect(r.out.map((x) => x.status)).toEqual([200, 200, 200, 200, 200]);
      expect(r.out.every((x) => x.pumps === 0)).toBe(true);
    }
  }, 900_000);
  test("control B: the stranger registers and goes idle: the newcomer is keyed all the same", async () => {
    const r = await scenario("fill-then-idle", "same-address");
    line("CONTROL-B fill-then-idle", r);
    expect(r.keyed).toBe(true);
    expect(r.out.map((x) => x.status)).toEqual([200, 200, 200, 200, 200]);
  }, 900_000);
});

// EV-1t, the rules themselves, with a small cap so every slot can be held by a live agent.
describe("todo 30: a key slot needs a live agent", () => {
  const reg = async (h: H, u: any, ip: string, key = KEY, mk: string | null = null) => {
    const r = await h.send(ip, await h.signed(u, "agents", { venue: "hl-tradexyz", reqKey: key }, mk));
    return { status: r.status, body: (await r.json()) as any };
  };
  const live = (h: H, u: any, venue: any = "hl-tradexyz") => addMaster(h.env, h.now(), "quiet-dip", QD, venue, u.address);
  // keyed = a junk signature with no MAC naming this master is refused without a recovery
  const keyed = async (h: H, u: any) => { const b = h.recoveries(); h.advance(1); await h.junk(u, "192.0.2.200", 7_000_000 + h.recoveries()); return h.recoveries() === b; };
  const statusOf = async (h: H, u: any, key: string | null) => {
    const full = `/v1/masters/${u.address.toLowerCase()}/status`;
    h.advance(1);
    const sig = await u.signMessage({ message: `GET\n${full}\n${sha256Hex("")}\n${h.now()}` });
    const headers: Record<string, string> = { "x-subrosa-ts": String(h.now()), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `GET\n${full}\n${sha256Hex("")}\n${h.now()}\n${sig}`);
    const r = await h.send("192.0.2.50", new Request(`http://enclave${full}`, { headers }));
    return (await r.json()) as any;
  };

  test("a key with no live agent holds no slot and gets no keyed treatment, however often it is re-sent", async () => {
    const h = await setup({ keyedMastersMax: 2 });
    const strangers = [newUser(), newUser(), newUser()];
    for (const [i, u] of strangers.entries()) expect((await reg(h, u, `198.51.100.${i}`)).body.requestKey).toBe("pending");
    for (const u of strangers) expect(await keyed(h, u)).toBe(false);
    for (let round = 0; round < 3; round++) { h.advance(9 * MIN); for (const [i, u] of strangers.entries()) expect((await reg(h, u, `198.51.100.${i}`)).status).toBe(200); }
    const a = newUser(), b = newUser();
    for (const [i, u] of [a, b].entries()) { expect((await reg(h, u, `192.0.2.${i + 1}`, OWNER_KEY)).body.requestKey).toBe("pending"); await live(h, u); expect(await keyed(h, u)).toBe(true); }
    expect((await statusOf(h, a, OWNER_KEY)).requestKey).toBe("armed");
    expect(h.alerts).toEqual([]);
  });

  test("an agent on rhc-spot (its approval is posted to no venue) earns no slot", async () => {
    const h = await setup({ keyedMastersMax: 2 });
    const u = newUser();
    await reg(h, u, "198.51.100.1");
    await h.env.vault.newEvmAgent(u.address.toLowerCase(), "rhc-spot", h.now());
    await h.env.vault.activate(u.address.toLowerCase(), "rhc-spot", h.now() + 30 * 86_400_000);
    expect(await keyed(h, u)).toBe(false);
  });

  test("every slot held by a live agent: the next live master is told not-armed, one alert is logged, and it gets the first freed slot", async () => {
    const h = await setup({ keyedMastersMax: 2 });
    const [a, b, c, d2] = [newUser(), newUser(), newUser(), newUser()];
    for (const [i, u] of [a, b].entries()) { await reg(h, u, `192.0.2.${i + 1}`, OWNER_KEY); await live(h, u); expect(await keyed(h, u)).toBe(true); }
    // c: agent first, then the key (a renewal-style call): told at once
    await live(h, c);
    const rc = await reg(h, c, "192.0.2.3");
    expect(rc.status).toBe(200);
    expect(rc.body.requestKey).toBe("not-armed");
    expect(rc.body.agentAddress).toMatch(/^0x/); // the call itself still did its work
    expect(h.alerts.length).toBe(1);
    expect(h.alerts[0]).toContain("request_key_not_armed");
    expect(h.alerts[0]).not.toContain(KEY.slice(2));
    expect(h.alerts[0]).not.toContain(c.address.toLowerCase().slice(2));
    expect(await keyed(h, c)).toBe(false);
    expect((await statusOf(h, c, null)).requestKey).toBe("not-armed");
    // d: key first with the table full: the reply already says so; it is in line once its agent is live
    const rd = await reg(h, d2, "192.0.2.4");
    expect(rd.body.requestKey).toBe("not-armed");
    await live(h, d2);
    expect(await keyed(h, d2)).toBe(false);
    expect(h.alerts.length).toBe(2);
    // re-sending changes nothing: no new alert, no slot, and the holders keep theirs
    h.advance(11 * MIN);
    expect((await reg(h, c, "192.0.2.3")).body.requestKey).toBe("not-armed");
    expect(h.alerts.length).toBe(2);
    for (const u of [a, b]) expect(await keyed(h, u)).toBe(true);
    // a revokes: its slot is free and goes to c (first in line), not d; a is unkeyed again
    await h.env.vault.forget(a.address.toLowerCase(), "hl-tradexyz");
    expect(await keyed(h, c)).toBe(true);
    expect(await keyed(h, d2)).toBe(false);
    expect(await keyed(h, a)).toBe(false);
    expect((await statusOf(h, c, KEY)).requestKey).toBe("armed");
    // b's agent expires: d gets that slot
    h.advance(31 * 86_400_000);
    await live(h, d2); await live(h, c); // c and d renewed in time; b did not
    expect(await keyed(h, d2)).toBe(true);
    expect(await keyed(h, b)).toBe(false);
    expect(await keyed(h, c)).toBe(true);
  });

  test("a slot holder rotating its key keeps its slot; the old key stops working", async () => {
    const h = await setup({ keyedMastersMax: 1 });
    const a = newUser();
    await reg(h, a, "192.0.2.1", OWNER_KEY); await live(h, a);
    expect(await keyed(h, a)).toBe(true);
    h.advance(1);
    expect((await reg(h, a, "192.0.2.1", KEY, OWNER_KEY)).body.requestKey).toBe("armed");
    h.advance(1);
    expect((await h.send("192.0.2.1", await h.signed(a, "reduce-only", { on: true }, OWNER_KEY))).status).toBe(401);
    h.advance(1);
    expect((await h.send("192.0.2.1", await h.signed(a, "reduce-only", { on: true }, KEY))).status).toBe(200);
  });

  test("through the real routes: /agents says pending, the venue's approval at /agents/active arms the key and says so", async () => {
    const h = await setup({ keyedMastersMax: 1 });
    const [a, b] = [newUser(), newUser()];
    const outcome: string[] = [];
    for (const [i, u] of [a, b].entries()) {
      const r = await reg(h, u, `192.0.2.${i + 1}`, OWNER_KEY);
      outcome.push(r.body.requestKey);
      expect(await keyed(h, u)).toBe(false); // requested, not approved: the key is not in force
      h.advance(1);
      const signature = await u.signTypedData(r.body.typedData);
      const act = await h.send(`192.0.2.${i + 1}`, await h.signed(u, "agents/active", { venue: "hl-tradexyz", signature }, null));
      expect(act.status).toBe(200);
      outcome.push(((await act.json()) as any).requestKey);
    }
    // a took the only slot; b was told so before and after its approval, and one alert was logged for it
    expect(outcome).toEqual(["pending", "armed", "not-armed", "not-armed"]);
    expect(await keyed(h, a)).toBe(true);
    expect(await keyed(h, b)).toBe(false);
    expect(h.alerts.length).toBe(1);
    // a's agent is revoked: a's own next request frees the slot at once and b, first in line, has it
    await h.env.vault.forget(a.address.toLowerCase(), "hl-tradexyz");
    expect(await keyed(h, a)).toBe(false);
    expect(await keyed(h, b)).toBe(true);
    // an approval with no key staged says nothing about a request key
    const c = newUser();
    const rc = await h.send("192.0.2.7", await h.signed(c, "agents", { venue: "hl-tradexyz" }, null));
    h.advance(1);
    const act = await h.send("192.0.2.7", await h.signed(c, "agents/active", { venue: "hl-tradexyz", signature: await c.signTypedData(((await rc.json()) as any).typedData) }, null));
    expect(await act.json()).toEqual({ ok: true });
  });

  test("a failed save of the slot table is logged and never fails or delays a request", async () => {
    const h = await setup({ keyedMastersMax: 2 });
    const a = newUser();
    const seal = h.env.sealer.seal.bind(h.env.sealer);
    h.env.sealer.seal = async (name: string, data: Uint8Array) => { if (name === "reqkeys/index") throw new Error("disk full"); return seal(name, data); };
    await reg(h, a, "192.0.2.1", OWNER_KEY); await live(h, a);
    expect(await keyed(h, a)).toBe(true);
    await h.quiet();
    expect(h.alerts.filter((x) => x.includes("request_key_seal_failed")).length).toBe(1);
    h.advance(1);
    expect((await h.send("192.0.2.1", await h.signed(a, "reduce-only", { on: true }, OWNER_KEY))).status).toBe(200);
  });

  test("limits.ts worst case, restated: every slot held by a live agent, every holder sending its whole window", () => {
    const w = keyedWindowWorstCase(L);
    expect(w.recoveriesPerMin).toBe(L.keyedMastersMax * L.recoveriesPerKeyedMasterPerMin);
    expect(w.recoveriesPerMin).toBe(46_080);
    expect(w.coreShare).toBeCloseTo(0.338, 3);
    expect(L.recoverFailsPerKeyedMasterPerMin).toBeLessThan(L.recoveriesPerKeyedMasterPerMin); // the failure budget sits inside the window
  });

  test("the slot table survives a restart; a staged key does not need to", async () => {
    const h = await setup({ keyedMastersMax: 2 });
    const a = newUser();
    await reg(h, a, "192.0.2.1", OWNER_KEY); await live(h, a);
    expect(await keyed(h, a)).toBe(true);
    await h.quiet(); // the table is sealed in the background
    let n2 = 0;
    const api2 = buildApi({ recover: (x: any) => { n2++; return recoverMessageAddress(x); }, vault: h.env.vault, runner: h.env.runner, sealer: h.env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: h.env.poster, now: h.now, region: TEST_REGION, limits: { keyedMastersMax: 2 } } as any);
    const raw = JSON.stringify({ on: true }), full = `/v1/masters/${a.address.toLowerCase()}/reduce-only`;
    const r = await api2.fetch(new Request(`http://enclave${full}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-subrosa-ts": String(h.now()), "x-subrosa-sig": junkSig(5) } }), { requestIP: () => ({ address: "192.0.2.77" }) } as any);
    expect(r.status).toBe(401);
    expect(n2).toBe(0); // still keyed after the restart: junk with no MAC never reaches a recovery
  });
});

// EV-5: correctly signed requests. The window counts every fast recovery for a slot holder.
describe("todo 30 (EV-5): recoveries for validly signed requests are bounded per master", () => {
  const N = 3000, W = L.recoveriesPerKeyedMasterPerMin;
  const run = async (mode: "keyed-live" | "unkeyed-live" | "keyed-no-agent" | "unkeyed-no-agent") => {
    const h = await setup();
    const u = newUser(), withKey = mode.startsWith("keyed");
    expect((await h.send("203.0.113.5", await h.signed(u, "agents", withKey ? { venue: "hl-tradexyz", reqKey: KEY } : { venue: "hl-tradexyz" }, null))).status).toBe(200);
    if (mode.endsWith("live")) await addMaster(h.env, h.now(), "quiet-dip", QD, "hl-tradexyz", u.address);
    const b = h.recoveries();
    const st: Record<number, number> = {};
    const all: Promise<void>[] = [];
    for (let i = 0; i < N; i++) {
      h.advance(1); // 3 seconds of clock in all: one minute window, inside the auth window
      // one at a time (each success is counted before the next arrives), but never awaited: the excess is queued
      all.push(h.send("203.0.113.5", await h.signed(u, "reduce-only", { on: true }, withKey ? KEY : null)).then((r: Response) => { st[r.status] = (st[r.status] ?? 0) + 1; }));
      await h.quiet1();
    }
    await h.quiet();
    const fast = h.recoveries() - b;
    const queued = N - Object.values(st).reduce((x, y) => x + y, 0), stFast = { ...st };
    // the queue is paced: each timer tick is one more recovery, never more
    const pumped = await h.pumpN(3);
    await h.quiet();
    return { fast, st: stFast, queued, pumped, afterPump: h.recoveries() - b, braked: h.env.runner.master(u.address.toLowerCase())?.userBrake };
  };
  test("keyed, live agent: the window, then its own queue", async () => {
    const r = await run("keyed-live");
    console.log(`VALID-SIG keyed live: sent ${N} in 3 s, fast recoveries ${r.fast}, statuses ${JSON.stringify(r.st)}, queued ${r.queued}, after ${r.pumped} ticks ${r.afterPump}`);
    expect(r.fast).toBe(W);
    expect(r.st[200]).toBe(W);
    expect(r.queued).toBe(L.slowLanePerSource); // its own queue holds its newest few; its own older excess gave way
    expect(r.st[429]).toBe(N - W - L.slowLanePerSource);
    expect(r.afterPump).toBe(W + r.pumped);
    expect(r.braked).toBe(true);
  }, 900_000);
  test("a key with no agent buys nothing: held to the pre-auth budget like any unknown master", async () => {
    for (const mode of ["keyed-no-agent", "unkeyed-no-agent"] as const) {
      const r = await run(mode);
      console.log(`VALID-SIG ${mode}: sent ${N}, recoveries ${r.fast}, statuses ${JSON.stringify(r.st)}`);
      expect(r.fast).toBeLessThanOrEqual(L.preAuthPerIpPerMin);
      expect(r.queued).toBe(0);
    }
  }, 900_000);
  test("one master past its window delays no other keyed master", async () => {
    const h = await setup();
    const [a, o] = [newUser(), newUser()];
    for (const [u, k, ip] of [[a, KEY, "203.0.113.5"], [o, OWNER_KEY, OWNER_IP]] as const) {
      expect((await h.send(ip, await h.signed(u, "agents", { venue: "hl-tradexyz", reqKey: k }, null))).status).toBe(200);
      await addMaster(h.env, h.now(), "quiet-dip", QD, "hl-tradexyz", u.address);
    }
    for (let i = 0; i < 200; i++) { h.advance(1); void h.send("203.0.113.5", await h.signed(a, "reduce-only", { on: true }, KEY)); await h.quiet1(); }
    await h.quiet();
    h.advance(1);
    const r = await h.send(OWNER_IP, await h.signed(o, "reduce-only", { on: true }, OWNER_KEY)); // no timer tick needed
    expect(r.status).toBe(200);
    expect(h.env.runner.master(o.address.toLowerCase())?.userBrake).toBe(true);
  }, 900_000);
});
