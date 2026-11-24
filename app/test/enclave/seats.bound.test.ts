// The bound test at full capacity (not per step, so not part of the admission model): N_MAX seats on the file
// sealer. It measures what the design states as budgets: how long open() takes, how large the sealed seats are, and
// how long an owner's brake takes while strangers hold the event loop with the whole newcomer burst, the heap the
// seats take, and how many recoveries and derivations strangers can cause in a minute.
// The numbers are printed; the assertions are the stated budgets (open() 2 s, the brake 100 ms) with headroom for a
// loaded machine noted where it is used.
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { N_MAX_DEFAULT, SeatStore } from "../../src/enclave/seats";
import { DEFAULT_LIMITS, RECOVER_MS } from "../../src/enclave/limits";
import { api, DAY, makeEnv, MIN, newUser, owned, signed, TEST_T0, testDir } from "./helpers";

const dir = testDir("seat-bound");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const addr = (i: number): string => `0x${(i + 1).toString(16).padStart(40, "0")}`;
const KEY = Buffer.alloc(32, 5);

describe("at N_MAX seats on the file sealer", () => {
  test("open() reads 10,000 seat records inside its budget, and the sealed seats stay under 10 MB", async () => {
    const sealer = new DevSealer(dir);
    Bun.gc(true);
    const heap0 = process.memoryUsage().heapUsed;
    const st = await SeatStore.open(sealer, { nowMs: TEST_T0, logLine: () => {} });
    const id = st.agentId(addr(0), "hl-tradexyz", TEST_T0); // one derivation: the record's size does not depend on which address it holds
    for (let i = 0; i < N_MAX_DEFAULT; i++) {
      const key = Buffer.alloc(32, i & 255); // a request key of its own per seat, as in life
      st.admit(addr(i), "hl-tradexyz", { t: TEST_T0, id, validUntilMs: TEST_T0 + 30 * DAY }, key, TEST_T0);
      st.admit(addr(i), "arcus", { t: TEST_T0, id: "ab".repeat(32), validUntilMs: TEST_T0 + 30 * DAY, accountIndex: 9 }, key, TEST_T0);
    }
    // every seat with its limits and a full replay ring (64 pairs), as after a busy minute
    for (let i = 0; i < N_MAX_DEFAULT; i++) { const x = st.get(addr(i))!; for (let k = 0; k < 64; k++) expect(x.once(TEST_T0 + k, i * 64 + k)).toBe(true); }
    expect(st.get(addr(3))!.ringN).toBe(64);
    for (let i = 0; i < N_MAX_DEFAULT; i += 500) await Promise.all(Array.from({ length: 500 }, (_, k) => st.save(addr(i + k))));
    // steady state: every record written, nothing waiting
    Bun.gc(true);
    const heapMb = (process.memoryUsage().heapUsed - heap0) / 1024 / 1024;
    console.log(`measured: heap for ${N_MAX_DEFAULT} seats, two agents each and a full replay ring ${heapMb.toFixed(1)} MB (${Math.round((heapMb * 1024 * 1024) / N_MAX_DEFAULT)} bytes a seat; bound 2 KB a seat, 20 MB)`);
    expect(heapMb).toBeLessThanOrEqual(20);
    const files = readdirSync(join(dir, "sealed")).filter((f) => f.startsWith("seat__"));
    expect(files.length).toBe(N_MAX_DEFAULT);
    const bytes = files.reduce((a, f) => a + statSync(join(dir, "sealed", f)).size, 0);
    expect(bytes).toBeLessThanOrEqual(10 * 1024 * 1024);
    const t0 = performance.now();
    const again = await SeatStore.open(new DevSealer(dir), { nowMs: TEST_T0 + 1, logLine: () => {} });
    const ms = performance.now() - t0;
    expect(again.size).toBe(N_MAX_DEFAULT);
    console.log(`measured: open() of ${N_MAX_DEFAULT} seats on the file sealer ${ms.toFixed(0)} ms; sealed seats ${(bytes / 1024 / 1024).toFixed(2)} MB (${Math.round(bytes / N_MAX_DEFAULT)} bytes each)`);
    expect(ms).toBeLessThan(2_000 * 3); // budget 2 s; three times that only so a loaded CI host does not flake
    // a full enclave refuses a newcomer's reservation and an existing seat still renews
    expect(again.reserve(TEST_T0 + 2)).toBe(false);
    again.admit(addr(7), "hl-tradexyz", { t: TEST_T0 + 5, id, validUntilMs: TEST_T0 + 30 * DAY }, KEY, TEST_T0 + 5);
  }, 300_000);

  test("an owner's brake and status answer inside 100 ms of enclave time while strangers spend the whole newcomer burst", async () => {
    const env = await makeEnv();
    let t = TEST_T0 + 1_000;
    const app = api(env, () => t);
    const owner = newUser();
    const { seat } = await import("./helpers");
    await seat(env, owner.address, TEST_T0);
    const base = `/v1/masters/${owner.address}`;
    expect((await owned(app, owner.address, "GET", `${base}/status`, undefined, { ts: ++t })).status).toBe(200); // learns the epoch
    let worst = 0;
    for (let round = 0; round < 5; round++) {
      t += 1_000; // the bucket is full again: 100 units, 50 valid signatures by strangers
      const strangers = Array.from({ length: 50 }, () => newUser());
      const flood = Promise.all(strangers.map((s) => signed(app, s, "POST", `/v1/masters/${s.address}/agents`, { venue: "hl-tradexyz" }, { ts: t })));
      const a = performance.now();
      const brake = await owned(app, owner.address, "POST", `${base}/reduce-only`, { on: true }, { ts: ++t });
      const status = await owned(app, owner.address, "GET", `${base}/status`, undefined, { ts: ++t });
      worst = Math.max(worst, performance.now() - a);
      expect([brake.status, status.status]).toEqual([200, 200]);
      expect((await flood).filter((r) => r.status === 200).length).toBe(50);
    }
    console.log(`measured: owner brake + status under a 100-unit newcomer burst, worst of 5 rounds ${worst.toFixed(1)} ms (budget 100 ms each)`);
    expect(worst).toBeLessThan(200 * 3); // two requests at the 100 ms budget; three times that for a loaded host
  }, 120_000);

  test("recoveries and derivations a minute: strangers sending valid signatures as fast as the bucket lets them stay inside burst + 6,000", async () => {
    const env = await makeEnv();
    let t = TEST_T0 + 10 * MIN, rec = 0, der = 0, ok = 0, refused = 0;
    const { recoverMessageAddress } = await import("viem");
    const app = api(env, () => t, undefined, { recover: (a) => { rec++; return recoverMessageAddress(a); }, work: (k, n) => { if (k === "derive") der += n; }, logLine: () => {} });
    const strangers = Array.from({ length: 40 }, () => newUser());
    let k = 0;
    // one minute of enclave time in 100 ms steps; each step asks for more than the refill (10 units) allows
    for (let step = 0; step < 600; step++, t += 100) {
      const rs = await Promise.all(Array.from({ length: 7 }, () => { const s = strangers[k++ % strangers.length]!; return signed(app, s, "POST", `/v1/masters/${s.address}/agents`, { venue: "hl-tradexyz" }, { ts: t }); }));
      for (const r of rs) if (r.status === 200) ok++; else { expect(r.status).toBe(429); refused++; }
    }
    console.log(`measured: one minute of valid newcomer calls at the bucket's rate: ${rec} recoveries + ${der} derivations = ${rec + der} (bound 100 + 6,000), ${ok} answered, ${refused} refused 429; ${(((rec + der) * RECOVER_MS) / 600).toFixed(1)}% of one core at ${RECOVER_MS} ms each`);
    expect(rec + der).toBeLessThanOrEqual(DEFAULT_LIMITS.newcomerBurst + DEFAULT_LIMITS.newcomerUnitsPerMin);
    expect(rec + der).toBeGreaterThan(5_000); // the flood really did spend the bucket
    expect(refused).toBeGreaterThan(0);
  }, 300_000);
});
