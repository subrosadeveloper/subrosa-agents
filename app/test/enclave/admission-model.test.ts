// The admission model (see admission-model.ts): seeded runs of owners, strangers, funded strangers, the operator and
// the clock against the real API, with properties P1 to P6 checked after every step.
//
// Modes, by the ADMISSION_MODEL environment variable:
//   (unset), enforce the real run: the first violation fails the test and prints the seed and the steps.
//   off              the model runs are skipped (the harness's own cheap self-tests still run).
// Knobs: ADMISSION_MODEL_SEEDS (count, default 20; ci-local runs 200), ADMISSION_MODEL_STEPS (default 2000),
// ADMISSION_MODEL_SEED (one seed, to replay a failure), ADMISSION_MODEL_SEED_FROM (the first seed of the run, default 0:
// fresh seeds for a check outside the usual range), ADMISSION_MODEL_SCALE=full (the audit's own counts in the
// scripted prefixes). What these properties found on the contract before seats is in admission-model.baseline.md;
// that run (ADMISSION_MODEL=main-baseline) exists at commit 69e66f4 only, with the contract it ran against.
import { describe, expect, test } from "bun:test";
import { CountingSealer, generateSteps, GRAMMAR, MUTATIONS, NextContractDriver, p6Exempt, PREFIXES, prefixOf, prng, PROPERTIES, runModel, type Scale } from "./admission-model";

const MODE = process.env.ADMISSION_MODEL ?? "enforce";
const SCALE: Scale = process.env.ADMISSION_MODEL_SCALE === "full" ? "full" : "ci";
const num = (name: string, dflt: number): number => { const v = Number(process.env[name]); return Number.isSafeInteger(v) && v >= 0 ? v : dflt; };

describe("the harness itself (always runs; sends nothing)", () => {
  test("a run is a pure function of its seed: the same seed gives the same steps, another seed gives others", () => {
    expect(JSON.stringify(generateSteps(7, 500))).toBe(JSON.stringify(generateSteps(7, 500)));
    expect(JSON.stringify(generateSteps(7, 500))).not.toBe(JSON.stringify(generateSteps(17, 500)));
    expect(generateSteps(7, 500).slice(0, 300)).toEqual(generateSteps(7, 300 + 0).slice(0, 300)); // a shorter run is a prefix of a longer one
    const a = prng(1), b = prng(1);
    for (let i = 0; i < 100; i++) expect(a()).toBe(b());
  });
  test("every op of the grammar is reachable: the weighted ones at random, the scripted ones through a prefix", () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < PREFIXES.length; seed++) for (const s of generateSteps(seed, 3_000)) seen.add(`${s.who}.${s.op}`);
    for (const g of GRAMMAR) expect(seen.has(`${g.who}.${g.op}`) ? "" : `${g.who}.${g.op}`).toBe("");
    expect(new Set(Array.from({ length: PREFIXES.length }, (_, s) => prefixOf(s))).size).toBe(PREFIXES.length);
    expect(GRAMMAR.length).toBe(36);
    expect(PROPERTIES.length).toBe(6);
    for (const what of ["wrong type", "huge array", "nested objects", "out-of-range integer", "unknown field"]) expect(MUTATIONS.some((m) => m.what === what)).toBe(true);
  });
  test("steps carry what the model's bounds need: clock ticks of 1 ms to 1 hour, forward up to 40 days, back up to 2 minutes", () => {
    const steps = Array.from({ length: 20 }, (_, s) => generateSteps(s, 2_000)).flat();
    const ms = (op: string) => steps.filter((s) => s.op === op && s.r !== 0).map((s) => s.ms!);
    expect(Math.min(...ms("tick"))).toBeGreaterThanOrEqual(1);
    expect(Math.max(...ms("tick"))).toBeLessThanOrEqual(3_600_000);
    expect(Math.max(...ms("clockForward"))).toBeLessThanOrEqual(40 * 86_400_000);
    expect(Math.max(...ms("clockForward"))).toBeGreaterThan(30 * 86_400_000);
    expect(Math.max(...ms("clockBack"))).toBeLessThanOrEqual(120_000);
  });
  test("the counting sealer counts writes, bytes and blobs, and fails once on demand", async () => {
    const s = new CountingSealer(new Uint8Array(32).fill(7));
    await s.seal("a/1", new Uint8Array(100));
    await s.seal("a/1", new Uint8Array(50));
    await s.seal("b/1", new Uint8Array(10));
    expect([s.writes, s.bytesWritten, s.blobCount, s.totalBytes, s.largestEver]).toEqual([3, 128 + 78 + 38, 2, 78 + 38, 128]);
    s.failNext = true;
    await expect(s.seal("c/1", new Uint8Array(1))).rejects.toThrow();
    await s.seal("c/1", new Uint8Array(1));
    await s.remove("a/1");
    expect([s.blobCount, s.totalBytes]).toEqual([2, 38 + 29]);
  });
  test("the driver: an owner's call carries the MAC and no signature; the two agents calls are also signed", async () => {
    const { privateKeyToAccount } = await import("viem/accounts");
    const d = new NextContractDriver(), acct = privateKeyToAccount(`0x${"07".repeat(32)}`);
    const a = { name: "a", kind: "owner" as const, acct, master: acct.address.toLowerCase(), ip: "192.0.2.1", root: `0x${"09".repeat(32)}` as const, keyIndex: 0, lastTs: 0, junk: 0, handles: new Map(),
      key: `0x${"0a".repeat(32)}` as `0x${string}`, epoch: "00ff.00000001.0" };
    const st = await d.wire(a, a.master, "GET", "status", "", 1_700_000_000_000, "ok");
    expect(Object.keys(st.headers).sort()).toEqual(["content-type", "x-subrosa-epoch", "x-subrosa-mac", "x-subrosa-ts"]);
    const ag = await d.wire(a, a.master, "POST", "agents", "{}", 1_700_000_000_001, "ok");
    expect(Object.keys(ag.headers).sort()).toEqual(["content-type", "x-subrosa-epoch", "x-subrosa-mac", "x-subrosa-sig", "x-subrosa-ts"]);
    expect(Object.keys((await d.wire(a, a.master, "GET", "status", "", 1, "no-mac")).headers)).toEqual(["content-type"]);
    expect(d.forgedActivateBody(a).ticket as string).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });
  test("the model's client clock (seed 1019): timestamps start again from the enclave's time only under a new epoch, so no authentic request is ever a copy of an accepted one", async () => {
    const { privateKeyToAccount } = await import("viem/accounts");
    const d = new NextContractDriver(), acct = privateKeyToAccount(`0x${"07".repeat(32)}`);
    const a = { name: "a", kind: "owner" as const, acct, master: acct.address.toLowerCase(), ip: "192.0.2.1", root: `0x${"09".repeat(32)}` as const, keyIndex: 0, lastTs: 500, junk: 0, handles: new Map(),
      key: `0x${"0a".repeat(32)}` as `0x${string}`, epoch: "00ff.00000001.0", minTs: undefined as number | undefined };
    d.onStale(a, { error: "stale_ts", epoch: "00ff.00000001.0", after: 100 }); // the same epoch: the clock may not go back
    expect([a.lastTs, a.minTs]).toEqual([500, 100]);
    d.onStale(a, { error: "stale_ts", epoch: "00ff.00000001.1", after: 120 }); // a new epoch: it may
    expect([a.lastTs, a.minTs, a.epoch]).toEqual([0, 120, "00ff.00000001.1"]);
    // seed 1019 at step 1362 was the model's own client sending the bytes of its accepted step-1327 brake again
    // (it had stepped its clock back under one epoch); the run now also fails itself if that ever happens
    const r = await runModel({ seed: 1019, steps: 1_400, scale: "ci" });
    expect(r.violations).toEqual([]);
  }, 600_000);
  test("P6 exemption: a master with a seat is never exempt, whatever it was refused as a newcomer", async () => {
    const marked = new Set(["nora"]);
    expect(p6Exempt(marked, "nora", false)).toBe(true); // refused by a spent bucket, still no seat
    expect(p6Exempt(marked, "nora", true)).toBe(false); // the same name with a seat is an owner: compared
    expect(p6Exempt(marked, "alice", false)).toBe(false);
    expect(p6Exempt(new Set(), "nora", false)).toBe(false);
    // and in real runs: the mark is gone once the master is seated, so no seated actor is ever in the exempt set
    for (const seed of [0, 1, 2, 3, 4, 5, 6, 7]) {
      const r = await runModel({ seed, steps: 300, scale: "ci" });
      expect(r.pressured.filter((n) => r.seated.includes(n))).toEqual([]);
    }
  }, 600_000);
});

if (MODE === "enforce") {
  describe("admission model", () => {
    const one = process.env.ADMISSION_MODEL_SEED;
    const seeds = one !== undefined ? [Number(one)] : Array.from({ length: num("ADMISSION_MODEL_SEEDS", 20) }, (_, i) => num("ADMISSION_MODEL_SEED_FROM", 0) + i);
    const steps = num("ADMISSION_MODEL_STEPS", 2_000);
    for (const seed of seeds) test(`seed ${seed} (${prefixOf(seed)}): P1 to P6 hold after each of ${steps} steps`, async () => {
      const r = await runModel({ seed, steps, scale: SCALE });
      if (process.env.ADMISSION_MODEL_VERBOSE) console.log(`seed ${seed} ${r.prefix}: ${r.steps} steps, ${r.requests} requests, ${r.staleRetries} stale retries, pressured: ${r.pressured.join(",") || "none"}`);
      expect(r.violations).toEqual([]);
    }, 3_600_000);
  });
} else {
  test.skip("admission model: SKIPPED because ADMISSION_MODEL=off", () => {});
}
