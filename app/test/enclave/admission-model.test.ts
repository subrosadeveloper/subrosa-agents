// The admission model (see admission-model.ts): seeded runs of owners, strangers, funded strangers, the operator and
// the clock against the real API, with properties P1 to P6 checked after every step.
//
// Modes, by the ADMISSION_MODEL environment variable:
//   (unset)          the model runs are SKIPPED, with the reason in the test name. Only the harness's own cheap
//                    self-tests run (no request is sent). This is what `bun test` and ci-local see until the next
//                    wire contract lands; then the default becomes "enforce".
//   main-baseline    the expected-fail run on the current contract: every seed runs in collect mode and the test
//                    passes only if the failures recorded in admission-model.baseline.md are found again. A recorded
//                    failure that no longer shows fails this mode: the baseline is then out of date.
//   enforce          the real run: the first violation fails the test and prints the seed and the steps. On the
//                    current contract this fails, as it must.
// Knobs: ADMISSION_MODEL_SEEDS (count, default 20), ADMISSION_MODEL_STEPS (default 2000), ADMISSION_MODEL_SEED (one
// seed, to replay a failure), ADMISSION_MODEL_SCALE=full (the audit's own counts in the scripted prefixes),
// ADMISSION_MODEL_DRIVER=next (the next contract's driver; a stub for now).
import { describe, expect, test } from "bun:test";
import { CountingSealer, CurrentContractDriver, generateSteps, GRAMMAR, MUTATIONS, NextContractDriver, PREFIXES, prefixOf, prng, PROPERTIES, runModel, type Scale } from "./admission-model";

const MODE = process.env.ADMISSION_MODEL ?? "";
const SCALE: Scale = process.env.ADMISSION_MODEL_SCALE === "full" ? "full" : "ci";
const num = (name: string, dflt: number): number => { const v = Number(process.env[name]); return Number.isSafeInteger(v) && v >= 0 ? v : dflt; };
const driver = () => (process.env.ADMISSION_MODEL_DRIVER === "next" ? new NextContractDriver() : new CurrentContractDriver());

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
  test("the next contract's driver is a stub that cannot pass by accident", () => {
    const d = new NextContractDriver();
    expect(() => d.agentsBody()).toThrow(/phase B/);
    expect(() => d.wire()).toThrow(/phase B/);
  });
});

// What the current contract is known to fail, per seed (seed % 10 picks the scripted prefix). Each entry is a
// property and a short code; admission-model.baseline.md says what each one means. Other violations may show too.
const BASELINE_STEPS = 200;
const EVERY_SEED = ["P2:recoveries:owner", "P2:sealed:new-agents", "P3:stranger-grew-state", "P3:blob-over-cap", "P4:malformed-accepted"];
const BASELINE: Record<number, string[]> = {
  0: ["P4:malformed-stored", "P5:replay-accepted-after-restart", "P1:probe-awaited-timer"],
  1: ["P4:malformed-stored"],
  2: ["P4:malformed-stored"],
  3: ["P3:blob-count", "P3:heap-items", "P5:replay-accepted-after-restart"],
  4: ["P6:newcomer-displaced"], //                                  the EV-1u shape
  5: ["P3:blob-count", "P3:heap-items"],
  6: ["P4:malformed-stored"],
  7: ["P3:live-without-venue", "P2:live-master-unbounded"], //      the EV-5r shape
  8: ["P5:activated-twice", "P2:venue-calls:new-active"],
  9: ["P5:replay-accepted-after-restart"],
};

if (MODE === "main-baseline") {
  describe("admission model, expected-fail baseline on the current contract", () => {
    for (const seed of Object.keys(BASELINE).map(Number)) {
      test(`seed ${seed} (${prefixOf(seed)}) breaks the recorded properties`, async () => {
        const r = await runModel({ seed, steps: BASELINE_STEPS, collect: true, scale: SCALE });
        console.log(`seed ${seed} ${r.prefix}: ${r.steps} steps, ${r.requests} requests, ${r.codes.length} distinct violations`);
        for (const v of r.violations) console.log(`  ${v.prop} ${v.code} at step ${v.step} (${v.op}): ${v.detail}`);
        for (const code of [...EVERY_SEED, ...BASELINE[seed]!]) expect(r.codes.includes(code) ? code : `missing ${code}`).toBe(code);
      }, 600_000);
    }
    test("a seed replays: two runs give the same violations at the same steps", async () => {
      const a = await runModel({ seed: 8, steps: 120, collect: true }), b = await runModel({ seed: 8, steps: 120, collect: true });
      expect(a.violations.length).toBeGreaterThan(0);
      expect(JSON.stringify(a.violations)).toBe(JSON.stringify(b.violations));
      expect(a.requests).toBe(b.requests);
    }, 600_000);
    test("without collect mode the first violation throws, naming the seed and the steps", async () => {
      await expect(runModel({ seed: 0, steps: 20 })).rejects.toThrow(/seed 0, prefix none[\s\S]*ADMISSION_MODEL_SEED=0/);
    }, 600_000);
  });
} else if (MODE === "enforce") {
  describe("admission model", () => {
    const one = process.env.ADMISSION_MODEL_SEED;
    const seeds = one !== undefined ? [Number(one)] : Array.from({ length: num("ADMISSION_MODEL_SEEDS", 20) }, (_, i) => i);
    const steps = num("ADMISSION_MODEL_STEPS", 2_000);
    for (const seed of seeds) test(`seed ${seed} (${prefixOf(seed)}): P1 to P6 hold after each of ${steps} steps`, async () => {
      const r = await runModel({ seed, steps, scale: SCALE, driver: driver() });
      expect(r.violations).toEqual([]);
    }, 3_600_000);
  });
} else {
  test.skip("admission model: SKIPPED by default until the next wire contract and its driver land (phase B); the current contract fails it by design. ADMISSION_MODEL=main-baseline runs the expected-fail baseline, ADMISSION_MODEL=enforce the real run", () => {});
}
