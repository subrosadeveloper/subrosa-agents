// Row 66 (Backend B:17-19): "mandate -> LLM proposes Intent -> policy.dispose() (deterministic)", on by default in the
// enclave. The model sees only the redacted view; each suggestion takes the template path (price gate, dispose,
// slicer); junk, a throw or a hang proposes nothing and never stops the templates.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MemorySealer } from "../../src/enclave/sealer";
import { start } from "../../src/enclave/main";
import type { Proposer } from "../../src/mandate/proposer";
import { addMaster, makeEnv, testDir, venueOf } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const ROOT = new Uint8Array(32).fill(7);
const MASTER = "0x0000000000000000000000000000000000000016" as const;
const nvda = (usd: number, reduceOnly = false) => ({ venue: "hl-tradexyz", market: "NVDA", side: "long", notionalUsd: usd, leverage: 1, reduceOnly, maintMarginFrac: 0.05 });

async function withModel(answer: () => Promise<unknown>) {
  const seen: unknown[] = [];
  const proposer: Proposer = { name: "fake", async propose(ctx) { seen.push(ctx); return (await answer()) as never; } };
  const env = await makeEnv({ ioTimeoutMs: 50, sealer: new MemorySealer(ROOT), proposer });
  const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 1, stocks: ["NVDA"] }, "hl-tradexyz", MASTER);
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: {} };
  for (let i = 0; i < 6; i++) await env.runner.tick(T0 + i * 60_000);
  const es = await env.log.verified("2026-11-17");
  return { env, m, seen, es };
}

describe("LLM mandate path in the runner", () => {
  test("a suggestion goes through dispose: an oversized one is clipped to the per-order cap and reaches the venue", async () => {
    let first = true;
    const { env, m, seen, es } = await withModel(async () => { const a = first ? [nvda(1_000_000)] : []; first = false; return a; });
    expect(seen.length).toBeGreaterThan(0);
    expect(JSON.stringify(seen[0])).not.toContain(MASTER.slice(2));
    const d = es.filter((e) => e.kind === "decide");
    expect(d.length).toBeGreaterThan(0);
    const sent = venueOf(env, m).orders.reduce((a, o) => a + o.usd, 0);
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThanOrEqual(2_500); // Subrosa per-order cap (Backend §5)
    expect(es.some((e) => e.kind === "event" && (e.venueResults[0] as { llm?: string }).llm === "fake")).toBe(true);
  });
  test("junk, a throw and a hang propose nothing and the tick goes on", async () => {
    for (const answer of [async () => ({ not: "an array" }), async () => [{ venue: "x" }], async () => { throw new Error("model down"); }, () => new Promise(() => {})]) {
      const { env, m, es } = await withModel(answer as () => Promise<unknown>);
      expect(venueOf(env, m).orders.length).toBe(0);
      expect(es.filter((e) => e.kind === "event" && (e.venueResults[0] as { llm?: string }).llm === "fake").length).toBeGreaterThan(0);
    }
  });
});

describe("the enclave turns the path on by default", () => {
  test("start() with no LLM_* env says the provider is unset and runs", async () => {
    const lines: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    const svc = await start({ NET: "testnet", ENCLAVE_PORT: "49231", ENCLAVE_HOST: "127.0.0.1", ENCLAVE_DATA_DIR: testDir("llm-on"), ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz", ENCLAVE_JOBS: "api", REGION_CLOSED: "1" });
    try { expect((svc.runner as unknown as { o: { proposer?: { ready: boolean } } }).o.proposer?.ready).toBe(false); }
    finally { console.log = orig; await (svc as unknown as { stop(): Promise<void> | void }).stop?.(); }
  });
  test("only proposer.ts reads LLM_API_KEY", () => {
    const SRC = join(import.meta.dir, "../../src");
    const hits: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== "test") walk(p); } else if (p.endsWith(".ts") && readFileSync(p, "utf8").includes("LLM_API_KEY")) hits.push(p.slice(SRC.length + 1)); } };
    walk(SRC);
    expect(hits).toEqual(["mandate/proposer.ts"]);
  });
});
