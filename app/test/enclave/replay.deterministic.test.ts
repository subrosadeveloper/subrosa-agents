// R4: replaying a day's log re-runs dispose and plan from the logged inputs and gets byte-identical decisions and
// children: 0 mismatches over a 2,000-tick simulated day.
import { describe, expect, test } from "bun:test";
import { rng } from "../../../sdk/src/rng";
import { replayDay } from "../../src/enclave/replay";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { canon } from "../../src/enclave/canon";
import { addMaster, makeEnv, testDir, type Env } from "./helpers";

const DAY_START = Date.UTC(2026, 10, 17, 0, 0); // Tuesday
const TICKS = 2000;
const STEP = Math.floor(86_400_000 / TICKS);
const STOCKS = ["NVDA", "TSLA", "AAPL", "MSFT"];

async function simulate(env: Env) {
  const r = rng("replay-sim");
  const masters: string[] = [];
  for (let i = 0; i < 4; i++) masters.push(await addMaster(env, DAY_START - 1000, "quiet-dip", { watchlist: STOCKS, dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }));
  for (let i = 0; i < 2; i++) masters.push(await addMaster(env, DAY_START - 1000, "protect", { dropPct: 3, coverRatio: 0.5, stocks: ["NVDA", "TSLA"] }));
  const px: Record<string, number> = { NVDA: 100, TSLA: 200, AAPL: 150, MSFT: 300 };
  for (let t = 0; t < TICKS; t++) {
    for (const s of STOCKS) px[s] = Math.max(1, px[s] * (1 + (r() - 0.52) * 0.01));
    env.feeds.snap = { prices: { ...px }, highs20d: { NVDA: 110, TSLA: 220, AAPL: 160, MSFT: 320 }, stockExposureUsd: { NVDA: 4000, TSLA: 3000 } };
    await env.runner.tick(DAY_START + t * STEP);
  }
  return masters;
}

describe("R4 replay determinism", () => {
  test("2,000-tick day replays with 0 mismatches", async () => {
    const dir = testDir("replay");
    const sealer = new DevSealer(dir);
    const env = await makeEnv({ sealer, dir });
    await simulate(env);
    const day = new Date(DAY_START).toISOString().slice(0, 10);
    const res = await replayDay(env.log, env.runner.seedKeyForReplay, day);
    console.log(`replay ${day}: entries=${res.entries} decisions=${res.decisions} mismatches=${res.mismatches}`);
    expect(res.tampered).toBeNull();
    expect(res.decisions).toBeGreaterThan(20);
    expect(res.mismatches).toBe(0);
    // children were actually produced and sent
    const entries = await env.log.verified(day);
    expect(entries.some((e) => e.kind === "decide" && e.children.length > 1)).toBe(true);
    expect(entries.some((e) => e.kind === "send")).toBe(true);
  }, 120_000);

  test("a changed decision or a wrong seed is a mismatch", async () => {
    const env = await makeEnv();
    const t0 = Date.UTC(2026, 10, 17, 15, 0);
    await addMaster(env, t0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    await env.runner.tick(t0);
    const day = "2026-11-17";
    expect((await replayDay(env.log, env.runner.seedKeyForReplay, day)).mismatches).toBe(0);
    // an insider holding the log key re-chains an entry with a bigger child: replay catches the mismatch
    const lines = await env.log.lines(day);
    const es = await Promise.all(lines.map((l) => env.log.decodeLine(day, l)));
    const i = es.findIndex((e) => e.kind === "decide" && e.children.length > 0);
    expect(i).toBeGreaterThanOrEqual(0);
    es[i].children[0].usd += 1;
    const { entryHash } = await import("../../src/enclave/replay");
    let prev = es[0].prevHash;
    for (const e of es) { e.prevHash = prev; const { hash: _h, ...b } = e; e.hash = entryHash(b); prev = e.hash; }
    const recoded = await Promise.all(es.map((e) => env.log.encodeLine(day, e)));
    await env.log.writeLines(day, recoded);
    // without the sealed head the rewrite is caught as tampering
    expect((await replayDay(env.log, env.runner.seedKeyForReplay, day)).tampered).not.toBeNull();
    // with the head resealed too (full insider), the chain is consistent but replay finds the changed children
    await env.log.writeLines(day, recoded, { resealHead: true });
    const r = await replayDay(env.log, env.runner.seedKeyForReplay, day);
    expect(r.tampered).toBeNull();
    expect(r.mismatches).toBe(1);
    // a different seed key does not match the logged seed commitment: every decision mismatches
    const other = new Uint8Array(32).fill(7);
    const r2 = await replayDay(env.log, other, day);
    expect(r2.mismatches).toBe(r2.decisions);
    expect(canon(other)).not.toBe(canon(env.runner.seedKeyForReplay));
  });
});
