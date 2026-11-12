// EV-1r tiers (todo 27, rescore 4): the keyed failure budget was per (client, master) and per master only, so one
// attacker who self-registered many keyed masters multiplied it: 500 keyed masters (registered within every limit),
// junk signatures with the correct MAC from two addresses = 120,000 recoveries, zero 429 (unkeyed control: 1,200).
// Now a correct-MAC recovery also reserves one unit of a keyed per-client, per-/48 and global budget (own names, so
// strangers without a key never spend them); past any of them, the same bounded slow lane. And an unrelated honest
// keyed owner's request during that flood still succeeds through its own slow-lane share, within a bounded time.
// Ported from the rescore-4 PoC (zz-rescore4-multi). The API clock and the lane timer are injected (ApiDeps.schedule).
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { AUTH_WINDOW_MS, buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS } from "../../src/enclave/limits";
import { addMaster, makeEnv, newUser, testClock, TEST_REGION, TEST_T0 } from "./helpers";

const KEY = "0x" + "7c".repeat(32);
const OWNER_KEY = "0x" + "3d".repeat(32);
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const mac = (key: string, msg: string) => createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(msg).digest("hex");
const junkSig = (k: number) => `0x${"1".padStart(64, "0")}${k.toString(16).padStart(64, "0")}1b`;
const L = DEFAULT_LIMITS;
const IPS = ["203.0.113.50", "203.0.113.51"]; // two sender addresses only; neither registered anything
const M = 500, PER = 120;

async function setup() {
  let t = testClock();
  const timers: (() => void)[] = [];
  const schedule = (fn: () => void, ms: number) => void timers.push(() => { t += ms; fn(); });
  let recoveries = 0, settled = 0;
  const recover = (a: { message: string; signature: `0x${string}` }) => { recoveries++; return recoverMessageAddress(a); };
  const env: any = await makeEnv();
  // production default limits (no overrides)
  const api = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => t, region: TEST_REGION, schedule, recover } as any);
  const send = (ip: string, r: Request) => Promise.resolve(api.fetch(r, { requestIP: () => ({ address: ip }) })).then((x: Response) => { settled++; return x; });
  const quiet = async () => {
    let same = 0, last = "";
    while (same < 5) { await Bun.sleep(0); const k = `${settled}|${timers.length}|${recoveries}`; same = k === last ? same + 1 : 0; last = k; }
  };
  const signed = async (u: any, path: string, body: unknown, key: string | null) => {
    const raw = JSON.stringify(body), full = `/v1/masters/${u.address.toLowerCase()}/${path}`;
    const sig = await u.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${t}` });
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return new Request(`http://enclave${full}`, { method: "POST", body: raw, headers });
  };
  const register = async (u: any, ip: string, body: unknown) => send(ip, await signed(u, "agents", body, null));
  const junk = (u: any, ip: string, k: number, key: string | null) => {
    const raw = JSON.stringify({ on: true }), full = `/v1/masters/${u.address.toLowerCase()}/reduce-only`, sig = junkSig(k);
    const headers: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig };
    if (key) headers["x-subrosa-mac"] = mac(key, `POST\n${full}\n${sha256Hex(raw)}\n${t}\n${sig}`);
    return send(ip, new Request(`http://enclave${full}`, { method: "POST", body: raw, headers }));
  };
  const drain = async () => { for (let f; (f = timers.shift()); ) { f(); for (let i = 0; i < 5; i++) await Bun.sleep(0); } };
  return { env, send, signed, register, junk, quiet, drain, timers, now: () => t, recoveries: () => recoveries };
}
const count = (st: Response[]) => { const o: Record<string, number> = {}; for (const r of st) o[r.status] = (o[r.status] ?? 0) + 1; return o; };

/** 500 self-registered masters (10 per address, within every registration limit), then PER junk per master per sender. */
async function flood(h: Awaited<ReturnType<typeof setup>>, keyed: boolean, ips = IPS, per = PER) {
  const users = Array.from({ length: M }, () => newUser());
  let ok = 0;
  for (let i = 0; i < M; i++) if ((await h.register(users[i], `198.51.100.${Math.floor(i / 10)}`, keyed ? { venue: "hl-tradexyz", reqKey: KEY } : { venue: "hl-tradexyz" })).status === 200) ok++;
  const b = h.recoveries();
  const all: Promise<Response>[] = [];
  let k = 1;
  for (const ip of ips) for (const u of users) for (let j = 0; j < per; j++) all.push(h.junk(u, ip, k++, keyed ? KEY : null));
  await h.quiet();
  return { ok, all, b, immediate: h.recoveries() - b };
}

// the keyed tiers for two IPv4 senders (each its own /48): min(per client, per /48) each, capped by the global tier
const KEYED_TIERS = Math.min(IPS.length * Math.min(L.keyedFailsPerIpPerMin, L.keyedFailsPerNet48PerMin), L.keyedFailsGlobalPerMin);

describe("EV-1r tiers: the keyed failure budget is bounded per client, per /48 and in total, whatever the masters", () => {
  test("rescore 4 PoC: 500 keyed masters, correct-MAC junk from two addresses: recoveries bounded by the tiers + slow lane", async () => {
    const h = await setup();
    const r = await flood(h, true);
    await h.drain();
    const st = await Promise.all(r.all);
    const total = h.recoveries() - r.b, c = count(st);
    console.log(`EV-1r tiers KEYED: registered ${r.ok}/${M}, sent ${r.all.length}, immediate ${r.immediate}, total ${total}, statuses ${JSON.stringify(c)}`);
    expect(r.ok).toBe(M);
    expect(r.immediate).toBeLessThanOrEqual(KEYED_TIERS);
    // past the tiers: one slow-lane recovery per waiter at most, and the lane never holds more than slowLaneMax
    expect(total).toBeLessThanOrEqual(KEYED_TIERS + L.slowLaneMax);
    expect(st.every((x) => x.status === 401 || x.status === 429)).toBe(true);
    expect(c[429] ?? 0).toBeGreaterThanOrEqual(r.all.length - KEYED_TIERS - L.slowLaneMax);
  }, 600_000);

  test("control: the same masters without a request key are bounded the same way (pre-auth tiers + slow lane)", async () => {
    const h = await setup();
    const r = await flood(h, false);
    await h.drain();
    const st = await Promise.all(r.all);
    const total = h.recoveries() - r.b;
    console.log(`EV-1r tiers UNKEYED: registered ${r.ok}/${M}, sent ${r.all.length}, immediate ${r.immediate}, total ${total}, statuses ${JSON.stringify(count(st))}`);
    expect(r.ok).toBe(M);
    expect(r.immediate).toBeLessThanOrEqual(IPS.length * L.preAuthPerIpPerMin);
    expect(total).toBeLessThanOrEqual(IPS.length * L.preAuthPerIpPerMin + L.slowLaneMax);
  }, 600_000);

  test("an unrelated honest keyed owner's brake during that flood succeeds through its own lane share, in bounded time", async () => {
    const h = await setup();
    const owner = newUser(), OWNER_IP = "192.0.2.9";
    await addMaster(h.env, TEST_T0, "quiet-dip", QD, "hl-tradexyz", owner.address);
    expect((await h.register(owner, OWNER_IP, { venue: "hl-tradexyz", reqKey: OWNER_KEY })).status).toBe(200);
    // enough sender addresses to spend the keyed global tier too, so the owner's correct request cannot reserve a unit
    const SENDERS = Array.from({ length: Math.ceil(L.keyedFailsGlobalPerMin / L.keyedFailsPerIpPerMin) + 2 }, (_, i) => `203.0.113.${100 + i}`);
    const r = await flood(h, true, SENDERS, 10);
    expect(r.immediate).toBeLessThanOrEqual(L.keyedFailsGlobalPerMin);
    expect(h.timers.length).toBeGreaterThan(0); // the lane is busy with attacker waiters
    const t0 = h.now();
    let status = 0, pumps = 0;
    void h.send(OWNER_IP, await h.signed(owner, "reduce-only", { on: true }, OWNER_KEY)).then((x: Response) => { status = x.status; });
    await h.quiet();
    while (status === 0 && pumps < 2 * L.slowLaneMax) { const f = h.timers.shift(); if (!f) break; f(); pumps++; for (let i = 0; i < 5; i++) await Bun.sleep(0); }
    const waited = h.now() - t0;
    console.log(`EV-1r tiers OWNER: status ${status} after ${pumps} lane pumps, ${waited} ms of lane time`);
    expect(status).toBe(200);
    expect(pumps).toBeGreaterThan(0); // it really waited in the lane (the global tier was spent), and was still served
    expect(h.env.runner.master(owner.address.toLowerCase())?.userBrake).toBe(true);
    // served in turn: at most one pump per source ahead of it (every source holds a waiter), plus its own
    const sources = SENDERS.length * M;
    expect(pumps).toBeLessThanOrEqual(Math.min(sources, L.slowLaneMax) + 1);
    expect(waited).toBeLessThanOrEqual((Math.min(sources, L.slowLaneMax) + 1) * L.slowLaneIntervalMs);
    expect(waited).toBeLessThan(AUTH_WINDOW_MS);
    await h.drain(); await Promise.all(r.all);
  }, 600_000);
});
