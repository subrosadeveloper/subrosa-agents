// Todo 33 (IND8-1, rescore 8 on 2978a25). KeyVault.sweep() dropped every expired replaced address in one loop with no
// `max`, and each drop scanned the whole pending map: 12,000 replaced requests made the next /agents (anyone's) block
// the enclave thread for 21 s, and 24,000 for 156 s. The attack below is the rescore-8 PoC unchanged (production
// limits, free wallets, mocks only, nothing signs for or talks to any chain); the assertions are turned round: the
// request after the backlog is quick, and the work one call does is counted, not only timed, so the result does not
// depend on how busy the machine is. The other paths the todo's complexity audit bounded are covered below it.
import { expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS, PENDING_SWEEP_GRACE_MS, Windows } from "../../src/enclave/limits";
import { KeyVault } from "../../src/enclave/vault";
import { MemorySealer } from "../../src/enclave/sealer";
import { makeEnv, newUser, TEST_REGION, TEST_T0 } from "./helpers";

const HOUR = 3_600_000, MIN = 60_000;
const TTL = DEFAULT_LIMITS.pendingTtlMs + PENDING_SWEEP_GRACE_MS;
const BATCH = 64; // limits.ts PRUNE_BATCH and the vault's drain batch
const addr = (i: number) => "0x" + (i + 1).toString(16).padStart(40, "0");

test("IND8-1: after 12,000 replaced requests the next /agents (anyone's) is quick and removes a bounded number", async () => {
  let t = TEST_T0;
  const env: any = await makeEnv();
  const api = buildApi({ logLine: () => {}, vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => t, region: TEST_REGION, schedule: () => {}, allowedVenues: ["hl-tradexyz", "arcus"] } as any);
  const fetchAs = (ip: string, r: Request) => api.fetch(r, { requestIP: () => ({ address: ip }) });
  const agents = async (u: ReturnType<typeof newUser>, ip: string) => {
    const raw = JSON.stringify({ venue: "hl-tradexyz" }), full = `/v1/masters/${u.address.toLowerCase()}/agents`;
    const sig = await u.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${t}` });
    return (await fetchAs(ip, new Request(`http://enclave${full}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-subrosa-ts": String(t), "x-subrosa-sig": sig } }))).status;
  };
  // one /64 per 10 masters (newMastersPerIpPerDay), one /48 per 1,000 masters (preAuthPerNet48PerMin 2,400)
  const ipOf = (i: number) => `2001:db8:${Math.floor(i / 1000).toString(16)}:${(Math.floor(i / 10) % 100).toString(16)}::1`;
  const users: ReturnType<typeof newUser>[] = [];
  let made = 0;
  for (let h = 0; h < 24; h++) { // 24 hours: 500 brand-new masters an hour, one /agents each
    for (let j = 0; j < DEFAULT_LIMITS.newMastersPerHour; j++) { const u = newUser(); users.push(u); if ((await agents(u, ipOf(users.length - 1))) === 200) made++; }
    t += h === 23 ? 25 * MIN : HOUR;
  }
  const round = async () => { let ok = 0; for (let i = 0; i < users.length; i++) { if (i > 0 && i % 5000 === 0) t += MIN; if ((await agents(users[i], ipOf(i))) === 200) ok++; } return ok; };
  const r1 = await round(); // each asks again: a pending request each
  t += MIN;
  const T = t;
  const h = users[0]; // one master asks twice at T: its replaced address heads the list and holds the rest back
  t += 1; await agents(h, ipOf(0)); t += 1; await agents(h, ipOf(0));
  t += 1;
  const r2 = await round(); // every round-1 request is replaced
  expect(made).toBe(12_000); expect(r1).toBe(12_000); expect(r2).toBe(12_000);
  const before = env.vault.stats();
  expect(before.pending).toBe(12_000);
  expect(before.usedSoft).toBeGreaterThanOrEqual(3 * 12_000); // 12,000 masters, 12,000 live addresses, 12,000 replaced ones
  t = T + TTL + 1000; // 20 minutes after T everything replaced is due at once
  const t0 = performance.now();
  const status = await agents(users[1], ipOf(1)); // a master the vault knows: the hour's new-master budget is spent
  const firstMs = performance.now() - t0;
  const after = env.vault.stats();
  const t1 = performance.now();
  await agents(users[2], ipOf(2));
  const nextMs = performance.now() - t1;
  console.log(`IND8-1: 12,000 replaced; the first /agents after T+20min (status ${status}) took ${firstMs.toFixed(1)} ms and removed ${before.usedSoft - after.usedSoft + 2} used entries; the next ${nextMs.toFixed(1)} ms`);
  expect(status).toBe(200);
  // counted: one call drops at most 32 replaced addresses and 32 expired requests (this request itself adds 2 entries)
  expect(before.usedSoft - after.usedSoft + 2).toBeLessThanOrEqual(4 * 32);
  expect(before.usedSoft - after.usedSoft + 2).toBeGreaterThan(0);
  // timed: 21,062 ms before the fix. The bound is loose on purpose (a shared, loaded machine); the count above is exact.
  expect(firstMs).toBeLessThan(1_000);
  expect(nextMs).toBeLessThan(1_000);
}, 900_000);

test("IND8-1 at the vault: one sweep costs the same at 6,000 and 24,000 replaced requests; the timer drains in batches", async () => {
  for (const P of [6_000, 24_000]) {
    const v = await KeyVault.open(new MemorySealer());
    const ms = Array.from({ length: P }, (_, i) => addr(i));
    for (const m of ms) await v.newEvmAgent(m, "hl-tradexyz", TEST_T0);
    await v.newEvmAgent(ms[0], "hl-tradexyz", TEST_T0 + 1);
    await v.newEvmAgent(ms[0], "hl-tradexyz", TEST_T0 + 2);
    const replaced = v.record(ms[1], "hl-tradexyz")!.address!;
    for (const m of ms) await v.newEvmAgent(m, "hl-tradexyz", TEST_T0 + 3);
    expect(v.isUsed(replaced)).toBe(true); // a replaced address stays refused until its own TTL passes
    const before = v.stats();
    const t0 = performance.now();
    await v.sweep(TEST_T0 + TTL + 2, TTL, 32);
    const ms1 = performance.now() - t0;
    const after = v.stats();
    console.log(`vault: P ${P} pending and replaced, one sweep(max 32) ${ms1.toFixed(1)} ms, removed ${before.usedSoft - after.usedSoft} used entries`);
    expect(before.usedSoft - after.usedSoft).toBeGreaterThan(0);
    expect(before.usedSoft - after.usedSoft).toBeLessThanOrEqual(2 * 32); // 32 addresses, counted in two sets; was all P + 1, each with a scan
    expect(ms1).toBeLessThan(1_000); // was 2.5 s at 6,000 and 156 s at 24,000
    // the timer's path: everything due goes, a batch at a time, with the event loop given back between batches
    let pauses = 0;
    const tEnd = TEST_T0 + 3 + TTL;
    await (v as any).drain(tEnd, TTL, BATCH, async () => { pauses++; });
    const end = v.stats();
    expect(pauses).toBeGreaterThanOrEqual(Math.floor(P / BATCH));
    expect(end.pending).toBe(0);
    expect(end.usedSoft).toBe(P); // only the masters are left (known for a day); no never-approved address is kept
    expect(v.isUsed(replaced)).toBe(false);
  }
}, 900_000);

test("todos 30 and 32 hold: approved and forgotten addresses stay refused through sweeps, drains and a restart", async () => {
  const sealer = new MemorySealer();
  const v = await KeyVault.open(sealer);
  const a = addr(1), b = addr(2), c = addr(3);
  const approved = (await v.newEvmAgent(a, "hl-tradexyz", TEST_T0)).address;
  await v.activate(a, "hl-tradexyz", TEST_T0 + 30 * 86_400_000);
  const forgotten = (await v.newEvmAgent(b, "hl-tradexyz", TEST_T0)).address;
  await v.forget(b, "hl-tradexyz");
  const first = (await v.newEvmAgent(c, "hl-tradexyz", TEST_T0)).address;
  const second = (await v.newEvmAgent(c, "hl-tradexyz", TEST_T0 + 1)).address; // replaces `first`
  const renewal = (await v.newEvmAgent(a, "hl-tradexyz", TEST_T0 + 2)).address; // a live master's pending renewal
  for (const x of [approved, forgotten, first, second, renewal, a, b, c]) expect(v.isUsed(x)).toBe(true);
  await (v as any).drain(TEST_T0 + TTL + 10, TTL, BATCH, async () => {});
  for (const x of [approved, forgotten, a, b]) expect(v.isUsed(x)).toBe(true);
  for (const x of [first, second, renewal]) expect(v.isUsed(x)).toBe(false); // never approved: the key is deleted
  expect(v.liveUntil(a, ["hl-tradexyz"], TEST_T0 + TTL + 10)).toBe(TEST_T0 + 30 * 86_400_000); // the live agent is untouched
  const v2 = await KeyVault.open(sealer, { nowMs: TEST_T0 + 2 * 86_400_000, pendingTtlMs: TTL });
  for (const x of [approved, forgotten, a, b]) expect(v2.isUsed(x)).toBe(true);
  expect(v2.liveUntil(a, ["hl-tradexyz"], TEST_T0 + 2 * 86_400_000)).toBe(TEST_T0 + 30 * 86_400_000);
});

test("the hourly forget leaves a key that was renewed, or asked for again, after it was read", async () => {
  const DAY = 86_400_000, late = TEST_T0 + 400 * DAY;
  const v = await KeyVault.open(new MemorySealer());
  const a = addr(1), b = addr(2), c = addr(3);
  for (const m of [a, b, c]) { await v.newEvmAgent(m, "hl-tradexyz", TEST_T0); await v.activate(m, "hl-tradexyz", TEST_T0 + DAY); }
  let step = 0, renewed = "";
  // batch 1: the timer gives the event loop back before every record; a renews and b asks for a new key in that gap
  const n = await (v as any).forgetExpired(late, 7 * DAY, () => false, 1, async () => {
    if (step++ > 0) return;
    renewed = (await v.newEvmAgent(a, "hl-tradexyz", late)).address;
    await v.activate(a, "hl-tradexyz", late + 30 * DAY);
    await v.newEvmAgent(b, "hl-tradexyz", late);
  });
  expect(n).toBe(1); // only c
  expect(v.liveUntil(a, ["hl-tradexyz"], late)).toBe(late + 30 * DAY);
  expect(((await v.signer(a, "hl-tradexyz", late)) as any).address).toBe(renewed); // the renewed key still signs
  expect(v.pendingRecord(b, "hl-tradexyz")).toBeDefined(); // b's request can still be approved
  expect(v.record(c, "hl-tradexyz")).toBeUndefined();
  expect(v.isUsed(c)).toBe(true);
  // an explicit forget still removes everything it found
  await v.forget(b, "hl-tradexyz");
  expect(v.record(b, "hl-tradexyz")).toBeUndefined();
});

test("rate windows: a full class is pruned from the front in bounded steps and never drops a live limit", () => {
  const N = 1_000, w = new Windows(N);
  for (let i = 0; i < N; i++) expect(w.take(`pa-ip|${i}`, 5, 60_000, TEST_T0 + i)).toBe(true);
  expect(w.take("pa-ip|new", 5, 60_000, TEST_T0 + N)).toBe(false); // full of live windows: a new key is refused
  expect(w.full("pa-ip|new", 5, TEST_T0 + N)).toBe(true);
  expect(w.size).toBe(N);
  // every window has expired: one call drops at most BATCH of them (it used to walk all N), and is served
  const later = TEST_T0 + N + 60_000;
  expect(w.take("pa-ip|a", 5, 60_000, later)).toBe(true);
  expect(w.size).toBeGreaterThanOrEqual(N - BATCH + 1);
  for (let i = 0; i < 3 * N; i++) expect(w.take(`pa-ip|n${i}`, 5, 60_000, later)).toBe(i < N - 1); // then full of live ones again
  expect(w.size).toBe(N);
  // a renewed window moves to the back: it is live, and the expired ones behind its old place still leave
  const x = new Windows(4);
  x.take("m|keep", 1, 60_000, TEST_T0);
  for (let i = 0; i < 3; i++) x.take(`m|${i}`, 1, 60_000, TEST_T0 + 30_000);
  expect(x.take("m|keep", 1, 60_000, TEST_T0 + 60_000)).toBe(true); // renewed: live until T0 + 120 s, limit spent
  expect(x.take("m|new", 1, 60_000, TEST_T0 + 95_000)).toBe(true); // the three expired ones in front of it make room
  expect(x.take("m|keep", 1, 60_000, TEST_T0 + 95_000)).toBe(false); // its live limit was not dropped
  // global counters are in their own table: never pruned, never refused for a full class
  const g = new Windows(1);
  g.take("pa-ip|1", 1, 60_000, TEST_T0);
  for (let i = 0; i < 3; i++) expect(g.take("pa-all", 3, 60_000, TEST_T0)).toBe(true);
  expect(g.take("pa-all", 3, 60_000, TEST_T0)).toBe(false);
  expect(g.full("pa-all", 3, TEST_T0)).toBe(true);
});
