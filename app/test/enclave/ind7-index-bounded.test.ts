// Todo 32 (IND7-1), from the independent check 7 PoC (zz-ind7-windows-evict). Mocks only: nothing here signs for or
// talks to any chain.
// A. Windows: a flood of distinct /64s can no longer evict a live limit. Global counters are never dropped, a full
//    class refuses NEW keys (counted as limited) and other classes are untouched.
// B. Vault: no whole-index write. A new master's /agents costs the same few small sealed writes at any size; pending
//    requests expire with their sealed keys; what strangers can hold pending is bounded by the pre-auth budget.
// C. Replay freshness: an address that was ever approved stays refused, across restarts, expiry sweeps and forget;
//    a never-approved address is dropped only together with its key, which never signed.
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS, PENDING_SWEEP_GRACE_MS, Windows, type ApiLimits } from "../../src/enclave/limits";
import { KeyVault } from "../../src/enclave/vault";
import { MemorySealer, utf8, type Sealer } from "../../src/enclave/sealer";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { makeEnv, newUser, testClock, testDir, TEST_REGION } from "./helpers";

const T0 = 1794000000000; // not-a-key: a clock value
const TTL = DEFAULT_LIMITS.pendingTtlMs + PENDING_SWEEP_GRACE_MS;

function harness(env: any, clock: { t: number }, limits?: Partial<ApiLimits>) {
  const api = buildApi({ logLine: () => {}, vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => clock.t, region: TEST_REGION, schedule: () => {}, allowedVenues: ["hl-tradexyz", "arcus"], limits } as any);
  const fetchAs = (ip: string, r: Request) => api.fetch(r, { requestIP: () => ({ address: ip }) });
  const post = async (u: ReturnType<typeof newUser>, ip: string, path: string, body: unknown) => {
    const raw = JSON.stringify(body), full = `/v1/masters/${u.address.toLowerCase()}${path}`;
    const sig = await u.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${clock.t}` });
    return fetchAs(ip, new Request(`http://enclave${full}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-subrosa-ts": String(clock.t), "x-subrosa-sig": sig } }));
  };
  const agents = async (ip: string, u = newUser()) => (await post(u, ip, "/agents", { venue: "hl-tradexyz" })).status;
  return { api, fetchAs, post, agents };
}

async function flood(n: number) {
  const clock = { t: testClock() };
  const env: any = await makeEnv();
  const h = harness(env, clock);
  let first = 0, refused = 0, after = 0;
  // the hour's whole allowance of brand-new masters (10 per /64)
  for (let i = 0; i < DEFAULT_LIMITS.newMastersPerHour; i++) if ((await h.agents(`2001:db8:1:${Math.floor(i / 10).toString(16)}::1`)) === 200) first++;
  for (let i = 0; i < 20; i++) if ((await h.agents(`2001:db8:2:${i.toString(16)}::1`)) === 429) refused++;
  // the flood: one unsigned request per distinct /64, same minute; each is refused 401/429 before any recovery
  const junkPath = `/v1/masters/0x${"ab".repeat(20)}/status`;
  for (let i = 0; i < n; i++) await h.fetchAs(`2001:db8:${(0x100 + (i >> 16)).toString(16)}:${(i & 0xffff).toString(16)}::1`, new Request(`http://enclave${junkPath}`));
  // same hour, same clock: 500 more brand-new masters
  for (let i = 0; i < DEFAULT_LIMITS.newMastersPerHour; i++) if ((await h.agents(`2001:db8:3:${Math.floor(i / 10).toString(16)}::1`)) === 200) after++;
  return { first, refused, after };
}

describe("IND7-1 A: rate windows are never evicted", () => {
  test("200,001 junk requests from distinct /64s do NOT reset the global new-master limit inside its hour", async () => {
    const r = await flood(200_001);
    expect(r.first).toBe(500); expect(r.refused).toBe(20);
    expect(r.after).toBe(0); // the PoC got 500 here
  }, 600_000);
  test("control: without the flood the limit holds the same way", async () => {
    const r = await flood(0);
    expect(r.first).toBe(500); expect(r.refused).toBe(20);
    expect(r.after).toBe(0);
  }, 600_000);

  test("a full class refuses new keys, keeps every live limit, and leaves globals and other classes alone", () => {
    const w = new Windows(1_000);
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) expect(w.take("new-all", 5, 3_600_000, now)).toBe(true);
    for (let i = 0; i < 3; i++) expect(w.take("pa-ip|victim", 3, 60_000, now)).toBe(true);
    expect(w.take("kf|owner", 1, 60_000, now)).toBe(true);
    for (let i = 0; i < 5_000; i++) w.take(`pa-ip|flood${i}`, 600, 60_000, now + 1);
    // nothing live was forgotten
    expect(w.full("new-all", 5, now + 2)).toBe(true);
    expect(w.take("new-all", 5, 3_600_000, now + 2)).toBe(false);
    expect(w.full("pa-ip|victim", 3, now + 2)).toBe(true);
    expect(w.full("kf|owner", 1, now + 2)).toBe(true);
    // the class is full of live windows: a NEW per-client key is limited, not tracked and not evicting anyone
    expect(w.full("pa-ip|newcomer", 600, now + 2)).toBe(true);
    expect(w.take("pa-ip|newcomer", 600, 60_000, now + 2)).toBe(false);
    expect(w.refusedNew).toBeGreaterThan(4_000);
    expect(w.size).toBeLessThanOrEqual(1_000 + 2);
    // an existing key of the full class still counts normally
    expect(w.take("pa-ip|flood1", 600, 60_000, now + 2)).toBe(true);
    // other classes and new global names are not affected by the full one
    expect(w.take("kf|other", 1, 60_000, now + 2)).toBe(true);
    expect(w.full("agents-m|anyone", 12, now + 2)).toBe(false);
    expect(w.take("relay", 30, 60_000, now + 2)).toBe(true);
    // when the flood's windows expire the class has room again, and the hour-long global is still held
    expect(w.take("pa-ip|newcomer", 600, 60_000, now + 60_002)).toBe(true);
    expect(w.full("new-all", 5, now + 60_002)).toBe(true);
    expect(w.full("new-all", 5, now + 3_600_001)).toBe(false);
  });

  test("a full class costs one scan per expiry, not one per request", () => {
    const w = new Windows(50_000);
    for (let i = 0; i < 50_000; i++) w.take(`pa-ip|${i}`, 600, 60_000, 1_000);
    const t0 = performance.now();
    for (let i = 0; i < 200_000; i++) w.take(`pa-ip|x${i}`, 600, 60_000, 2_000);
    const ms = performance.now() - t0;
    expect(w.refusedNew).toBe(200_000);
    expect(ms).toBeLessThan(2_000); // a scan per call would be 200,000 x 50,000 steps
  });
});

/** Counts sealed writes and their bytes. */
function counting(inner: MemorySealer) {
  const c = { seals: 0, bytes: 0, max: 0, names: [] as string[] };
  const s: Sealer = {
    kind: "memory", deriveKey: (p) => inner.deriveKey(p), unseal: (n) => inner.unseal(n), has: (n) => inner.has(n), remove: (n) => inner.remove(n), list: (p) => inner.list(p),
    seal: (n, b) => { c.seals++; c.bytes += b.length; if (b.length > c.max) c.max = b.length; c.names.push(n); return inner.seal(n, b); },
  };
  return { s, c };
}
const hex40 = (i: number, hi = 0) => "0x" + (i + hi * 2 ** 40).toString(16).padStart(40, "0");
/** The old whole index, as the PoC seeded it: n masters with one pending request each. */
async function legacyIndex(n: number, o: { active?: boolean; createdMs?: number } = {}) {
  const sealer = new MemorySealer();
  const idx: any = { agents: {}, pending: {}, used: [], seq: n };
  for (let i = 0; i < n; i++) {
    const m = hex40(i), a = hex40(i, 1);
    (o.active ? idx.agents : idx.pending)[`${m}|hl-tradexyz`] = { masterId: m, venue: "hl-tradexyz", seq: i, address: a, createdMs: o.createdMs ?? T0, validUntilMs: T0 + 30 * 86_400_000, active: !!o.active };
    idx.used.push(m, a);
  }
  const bytes = utf8(JSON.stringify(idx));
  await sealer.seal("vault/index", bytes);
  return { sealer, indexBytes: bytes.length };
}
/** What one brand-new master's /agents does in the vault (the PoC's measured unit). */
async function oneNewMaster(v: KeyVault, nowMs: number) {
  const u = newUser().address.toLowerCase();
  const t0 = performance.now();
  await v.newEvmAgent(u, "hl-tradexyz", nowMs);
  await v.setPendingExpiry(u, "hl-tradexyz", nowMs + 30 * 86_400_000);
  return performance.now() - t0;
}

describe("IND7-1 B: no write is O(total state)", () => {
  test("a new master's vault work is the same few small writes at 0, 2,000 and 20,000 LIVE masters", async () => {
    const seen: { seals: number; bytes: number; max: number }[] = [];
    for (const n of [0, 2_000, 20_000]) {
      const { sealer } = await legacyIndex(n, { active: true });
      const { s, c } = counting(sealer);
      const v = await KeyVault.open(s);
      expect(await sealer.has("vault/index")).toBe(false); // split once, then gone
      expect(v.stats().agents).toBe(n);
      c.seals = 0; c.bytes = 0; c.max = 0; c.names = [];
      await oneNewMaster(v, T0);
      seen.push({ seals: c.seals, bytes: c.bytes, max: c.max });
      expect(c.names.every((x) => x.startsWith("key/") || x.startsWith("vault/m/"))).toBe(true);
    }
    expect(seen[0].seals).toBe(3); // the key, the record, the record's expiry
    for (const x of seen) { expect(x.seals).toBe(3); expect(x.max).toBeLessThan(512); }
    // the same bytes at every size, give or take the digits of the record's sequence number
    expect(Math.abs(seen[1].bytes - seen[0].bytes)).toBeLessThanOrEqual(16);
    expect(Math.abs(seen[2].bytes - seen[0].bytes)).toBeLessThanOrEqual(16);
  }, 120_000);

  test("100,000 stale masters in the old index: opened once, swept, and a new master's work is small and quick", async () => {
    const n = 100_000;
    const { sealer, indexBytes } = await legacyIndex(n);
    expect(indexBytes).toBeGreaterThan(30_000_000); // the PoC's 36 MB index
    const { s, c } = counting(sealer);
    const v = await KeyVault.open(s, { nowMs: T0 + TTL + 1, pendingTtlMs: TTL });
    expect(v.stats()).toEqual({ agents: 0, pending: 0, usedPermanent: 1, usedSoft: 0, masters: 0 }); // only the reporter is left
    expect(await sealer.list("vault/m/")).toEqual([]);
    expect(await sealer.has("vault/index")).toBe(false);
    c.seals = 0; c.bytes = 0; c.max = 0;
    const ms = await oneNewMaster(v, T0 + TTL + 1);
    expect(c.seals).toBe(3);
    expect(c.bytes).toBeLessThan(2_048); // the PoC sealed 3 x 36 MB here
    // generous on a loaded machine (measured under 1 ms); the PoC measured 348 ms at this size
    expect(ms).toBeLessThan(50);
  }, 300_000);

  test("requested keys expire: after the TTL the records, the sealed keys and the masters are all gone", async () => {
    const clock = { t: T0 };
    const env: any = await makeEnv();
    const h = harness(env, clock);
    const base = (await env.sealer.list("")).length;
    for (let i = 0; i < 120; i++) expect(await h.agents(`2001:db8:9:${i.toString(16)}::1`)).toBe(200);
    expect(env.vault.stats().pending).toBe(120);
    expect((await env.sealer.list("key/")).length).toBe(120);
    expect((await env.sealer.list("vault/m/")).length).toBe(120);
    // inside the TTL nothing is swept
    clock.t = T0 + TTL - 1;
    expect(await env.vault.sweep(clock.t, TTL, 1_000)).toBe(0);
    // past it, each /agents call sweeps a bounded batch before adding its own
    clock.t = T0 + 3_600_000 + 1;
    expect(await h.agents("2001:db8:a:0::1")).toBe(200);
    expect(env.vault.stats().pending).toBe(120 - 32 + 1); // a bounded batch a call, oldest first
    for (let i = 1; i < 4; i++) expect(await h.agents(`2001:db8:a:${i}::1`)).toBe(200);
    expect(env.vault.stats().pending).toBe(4); // only the four just made
    while ((await env.vault.sweep(clock.t + TTL + 1, TTL, 1_000)) > 0);
    // every request and every sealed key is gone; the masters are still known for a day from their first request
    expect(env.vault.stats()).toMatchObject({ agents: 0, pending: 0, masters: 124 });
    expect((await env.sealer.list("key/")).length).toBe(0);
    expect((await env.sealer.list("vault/m/")).length).toBe(124);
    expect((await KeyVault.open(env.sealer)).stats().masters).toBe(124);
    // asking again inside the day does not make a master new again, and does not extend its day
    const back = newUser();
    clock.t += 1;
    expect(await h.agents("2001:db8:d:1::1", back)).toBe(200);
    clock.t += 23 * 3_600_000;
    expect(env.vault.knows(back.address)).toBe(true);
    expect(await h.agents("2001:db8:d:2::1", back)).toBe(200);
    clock.t += 3_600_000 + TTL + 2;
    while ((await env.vault.sweep(clock.t, TTL, 1_000)) > 0);
    expect(env.vault.knows(back.address)).toBe(false);
    expect(env.vault.stats()).toMatchObject({ agents: 0, pending: 0, usedSoft: 0, masters: 0 });
    expect((await env.sealer.list("key/")).length).toBe(0);
    expect((await env.sealer.list("vault/m/")).length).toBe(0);
    expect((await env.sealer.list("")).length).toBe(base);
    // and a restart sees the same empty state
    const again = await KeyVault.open(env.sealer);
    expect(again.stats()).toMatchObject({ agents: 0, pending: 0, usedSoft: 0 });
  }, 120_000);

  test("what masters with no live agent can make pending is bounded by the global pre-auth budget they already draw on", async () => {
    const clock = { t: T0 };
    const env: any = await makeEnv();
    const h = harness(env, clock, { preAuthGlobalPerMin: 6 });
    let ok = 0, limited = 0;
    for (let i = 0; i < 30; i++) { const s = await h.agents(`2001:db8:b:${i.toString(16)}::1`); if (s === 200) ok++; else if (s === 429) limited++; }
    expect(ok).toBe(6);
    expect(limited).toBe(24);
    expect(env.vault.stats().pending).toBe(6);
    expect((await env.sealer.list("key/")).length).toBe(6);
    // the next minute's budget brings six more, and never more than the budget of the minutes inside one TTL stays
    for (let min = 1; min <= 40; min++) {
      clock.t = T0 + min * 60_000;
      for (let i = 0; i < 10; i++) await h.agents(`2001:db8:${(0xc00 + min).toString(16)}:${i.toString(16)}::1`);
      expect(env.vault.stats().pending).toBeLessThanOrEqual(6 * 21);
    }
    expect((await env.sealer.list("key/")).length).toBeLessThanOrEqual(6 * 21);
    // every master that got through is known for a day (a ~30 byte blob once its request is gone), then forgotten
    expect((await env.sealer.list("vault/m/")).length).toBe(6 * 41);
    clock.t += 86_400_000 + TTL;
    while ((await env.vault.sweep(clock.t, TTL, 1_000)) > 0);
    expect((await env.sealer.list("vault/m/")).length).toBe(0);
    expect((await env.sealer.list("key/")).length).toBe(0);
  }, 120_000);
});

describe("IND7-1 C: replay freshness holds", () => {
  test("an approved address stays refused after a restart, after its record expires and is forgotten, and after a sweep", async () => {
    const sealer = new MemorySealer();
    const v1 = await KeyVault.open(sealer);
    const master = newUser().address.toLowerCase();
    const { address } = await v1.newEvmAgent(master, "hl-tradexyz", T0);
    await v1.activate(master, "hl-tradexyz", T0 + 86_400_000);
    await ((await v1.signer(master, "hl-tradexyz", T0 + 1)) as any).signTypedData({ domain: { name: "t" }, types: { A: [{ name: "x", type: "uint256" }] }, primaryType: "A", message: { x: 1n } });
    const arc = await v1.newEd25519Agent(master, "arcus", T0);
    await v1.activate(master, "arcus", T0 + 86_400_000);
    // a renewal replaces the approved key: the old address is still refused
    const second = await v1.newEvmAgent(master, "hl-tradexyz", T0 + 10);
    await v1.activate(master, "hl-tradexyz", T0 + 2 * 86_400_000);
    for (const a of [address, second.address, arc.publicKeyHex, master]) expect(v1.isUsed(a)).toBe(true);

    const v2 = await KeyVault.open(sealer, { nowMs: T0 + 400 * 86_400_000, pendingTtlMs: TTL });
    for (const a of [address, second.address, arc.publicKeyHex, master, address.toUpperCase().replace("0X", "0x")]) expect(v2.isUsed(a)).toBe(true);
    // long after expiry: swept, then forgotten for good
    while ((await v2.sweep(T0 + 400 * 86_400_000, TTL, 1_000)) > 0);
    expect(await v2.forgetExpired(T0 + 400 * 86_400_000, 7 * 86_400_000, () => false)).toBe(2);
    expect(v2.record(master, "hl-tradexyz")).toBeUndefined();
    expect(v2.stats().agents).toBe(0);
    expect((await sealer.list("key/")).length).toBe(0);
    expect((await sealer.list("vault/m/")).length).toBe(0);
    for (const a of [address, second.address, arc.publicKeyHex, master]) expect(v2.isUsed(a)).toBe(true);

    const v3 = await KeyVault.open(sealer, { nowMs: T0 + 800 * 86_400_000, pendingTtlMs: TTL });
    for (const a of [address, second.address, arc.publicKeyHex, master]) expect(v3.isUsed(a)).toBe(true);
    expect(v3.isUsed((await v3.reporter()).address)).toBe(true);
  });

  test("a master the runner still holds is never forgotten", async () => {
    const v = await KeyVault.open(new MemorySealer());
    const master = newUser().address.toLowerCase();
    await v.newEvmAgent(master, "hl-tradexyz", T0);
    await v.activate(master, "hl-tradexyz", T0 + 1);
    expect(await v.forgetExpired(T0 + 400 * 86_400_000, 7 * 86_400_000, (m) => m === master)).toBe(0);
    expect(v.hasActive(master)).toBe(true);
    // and not before the grace has passed
    expect(await v.forgetExpired(T0 + 86_400_000, 7 * 86_400_000, () => false)).toBe(0);
  });

  test("the permanent set is sealed in shards: thousands of approvals survive a restart and each costs one bounded write", async () => {
    const inner = new MemorySealer();
    const { s, c } = counting(inner);
    const v1 = await KeyVault.open(s);
    const all: string[] = [];
    for (let i = 0; i < 2_500; i++) all.push(hex40(i, 3));
    for (const a of all) await v1.markUsed(a);
    expect(c.max).toBeLessThan(64 * 1_024); // never more than one shard
    expect((await inner.list("vault/used/")).length).toBe(3);
    const v2 = await KeyVault.open(inner);
    for (const a of all) expect(v2.isUsed(a)).toBe(true);
    expect(v2.stats().usedPermanent).toBe(2_501);
    // appends continue in the right shard after a restart
    await v2.markUsed(hex40(9_999, 3));
    const v3 = await KeyVault.open(inner);
    expect(v3.isUsed(hex40(9_999, 3))).toBe(true);
    expect(v3.stats().usedPermanent).toBe(2_502);
  });

  test("everything the old index listed as used is still refused after the split, and the records survive", async () => {
    const { sealer } = await legacyIndex(50, { active: true });
    const { sealer: pend } = await legacyIndex(50, { createdMs: T0 });
    const v = await KeyVault.open(sealer, { nowMs: T0 + 5 * 365 * 86_400_000, pendingTtlMs: TTL });
    for (let i = 0; i < 50; i++) { expect(v.isUsed(hex40(i))).toBe(true); expect(v.isUsed(hex40(i, 1))).toBe(true); expect(v.record(hex40(i), "hl-tradexyz")!.active).toBe(true); }
    const v2 = await KeyVault.open(sealer);
    for (let i = 0; i < 50; i++) { expect(v2.isUsed(hex40(i, 1))).toBe(true); expect(v2.hasActive(hex40(i))).toBe(true); }
    // opened with no clock, an old index's pending requests are all kept (and all still refused)
    const p = await KeyVault.open(pend);
    expect(p.stats().pending).toBe(50);
    for (let i = 0; i < 50; i++) { expect(p.isUsed(hex40(i))).toBe(true); expect(p.isUsed(hex40(i, 1))).toBe(true); }
    const p2 = await KeyVault.open(pend);
    expect(p2.stats().pending).toBe(50);
    expect(p2.isUsed(hex40(7, 1))).toBe(true);
  });

  test("a never-approved address is dropped only with its key: it never signed, cannot sign, and cannot be approved late", async () => {
    const clock = { t: T0 };
    const env: any = await makeEnv();
    const h = harness(env, clock);
    const u = newUser(), m = u.address.toLowerCase();
    const r = await (await h.post(u, "198.51.100.7", "/agents", { venue: "hl-tradexyz" })).json() as any;
    const addr = r.agentAddress as string;
    const rec = env.vault.pendingRecord(m, "hl-tradexyz")!;
    const keyBlob = `key/${m}/hl-tradexyz/${rec.seq}`;
    expect(await env.sealer.has(keyBlob)).toBe(true);
    // while it is pending: refused for re-issue (also after a restart), and it cannot sign
    expect(env.vault.isUsed(addr)).toBe(true);
    expect((await KeyVault.open(env.sealer)).isUsed(addr)).toBe(true);
    await expect(env.vault.signer(m, "hl-tradexyz", clock.t)).rejects.toThrow(/no active agent/);
    // a replaced request's address stays refused while its own TTL runs
    clock.t += 1_000;
    const r2 = await (await h.post(u, "198.51.100.7", "/agents", { venue: "hl-tradexyz" })).json() as any;
    expect(r2.agentAddress).not.toBe(addr);
    expect(await env.sealer.has(keyBlob)).toBe(false);
    expect(env.vault.isUsed(addr)).toBe(true);
    // past the TTL and the grace: the request, its key and its address are gone together
    clock.t = T0 + 1_000 + TTL + 1;
    expect(await env.vault.sweep(clock.t, TTL)).toBe(1);
    expect(env.vault.record(m, "hl-tradexyz")).toBeUndefined();
    expect((await env.sealer.list(`key/${m}/`)).length).toBe(0);
    await expect(env.vault.signer(m, "hl-tradexyz", clock.t)).rejects.toThrow(/no active agent/);
    await expect(env.vault.activate(m, "hl-tradexyz", clock.t + 1)).rejects.toThrow(/no agent/);
    expect(env.vault.isUsed(r2.agentAddress)).toBe(false);
    expect(env.vault.isUsed(addr)).toBe(false);
    // the API refuses a late approval for it, and nothing reached a venue
    const late = await h.post(u, "198.51.100.7", "/agents/active", { venue: "hl-tradexyz", signature: "0x" + "11".repeat(65) });
    expect(late.status).toBe(400);
    expect(((await late.json()) as any).error).toBe("no_pending_agent");
    expect(env.poster.calls).toBe(0);
  });

  test("on disk (file sealer): records, first sights and the used lists come back after a restart", async () => {
    const dir = testDir("ind7");
    const v1 = await KeyVault.open(new DevSealer(dir));
    const a = newUser().address.toLowerCase(), b = newUser().address.toLowerCase();
    const live = await v1.newEvmAgent(a, "hl-tradexyz", T0);
    await v1.activate(a, "hl-tradexyz", T0 + 86_400_000);
    const pend = await v1.newEvmAgent(b, "rhc-spot", T0);
    const arc = await v1.newEd25519Agent(b, "arcus", T0);
    const v2 = await KeyVault.open(new DevSealer(dir));
    expect(v2.stats()).toMatchObject({ agents: 1, pending: 2, usedPermanent: 3, masters: 2 });
    expect(v2.record(a, "hl-tradexyz")).toEqual(v1.record(a, "hl-tradexyz"));
    expect(v2.pendingRecord(b, "arcus")!.publicKeyHex).toBe(arc.publicKeyHex);
    for (const x of [live.address, pend.address, arc.publicKeyHex, a, b]) expect(v2.isUsed(x)).toBe(true);
    expect((await v2.signer(a, "hl-tradexyz", T0 + 1)).role).toBe("venue");
    while ((await v2.sweep(T0 + 2 * 86_400_000, TTL, 1_000)) > 0);
    const v3 = await KeyVault.open(new DevSealer(dir));
    expect(v3.stats()).toMatchObject({ agents: 1, pending: 0, usedPermanent: 3, masters: 0 });
    expect(v3.isUsed(live.address)).toBe(true);
    expect(v3.knows(b)).toBe(false);
  });

  test("a request still inside its TTL survives the sweep and a restart, and can be approved", async () => {
    const sealer = new MemorySealer();
    const v1 = await KeyVault.open(sealer);
    const m = newUser().address.toLowerCase();
    const { address } = await v1.newEvmAgent(m, "hl-tradexyz", T0);
    const v2 = await KeyVault.open(sealer, { nowMs: T0 + TTL - 1, pendingTtlMs: TTL });
    expect(await v2.sweep(T0 + TTL - 1, TTL)).toBe(0);
    expect(v2.pendingRecord(m, "hl-tradexyz")!.address).toBe(address);
    await v2.activate(m, "hl-tradexyz", T0 + 86_400_000);
    expect((await v2.signer(m, "hl-tradexyz", T0 + TTL)).role).toBe("venue");
    while ((await v2.sweep(T0 + 10 * TTL, TTL)) > 0);
    expect(v2.hasActive(m)).toBe(true);
    expect((await KeyVault.open(sealer, { nowMs: T0 + 10 * TTL, pendingTtlMs: TTL })).isUsed(address)).toBe(true);
  });
});
