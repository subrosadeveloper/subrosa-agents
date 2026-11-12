// R5: the replay log is a hash chain; editing, deleting, reordering or truncating any entry is detected, both by an
// outsider (AEAD fails) and by an insider holding the log key (chain or sealed day head fails).
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { entryHash, replayDay, type ReplayEntry } from "../../src/enclave/replay";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { addMaster, makeEnv, testDir, type Env } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const DAYS = "2026-11-17";

async function filled(): Promise<{ env: Env; dir: string; lines: string[]; es: ReplayEntry[] }> {
  const dir = testDir("tamper");
  const env = await makeEnv({ sealer: new DevSealer(dir), dir });
  await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA", "TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
  env.feeds.snap = { prices: { NVDA: 90, TSLA: 90 }, highs20d: { NVDA: 100, TSLA: 100 }, stockExposureUsd: {} };
  for (let i = 0; i < 60; i++) await env.runner.tick(T0 + i * 60_000);
  const lines = await env.log.lines(DAYS);
  const es = await Promise.all(lines.map((l) => env.log.decodeLine(DAYS, l)));
  return { env, dir, lines, es };
}
const rechain = (es: ReplayEntry[]) => { let prev = es[0]?.prevHash; es.forEach((e, i) => { e.seq = i; e.prevHash = prev!; const { hash: _h, ...b } = e; e.hash = entryHash(b); prev = e.hash; }); };
const check = (env: Env) => replayDay(env.log, env.runner.seedKeyForReplay, DAYS);

describe("R5 replay tamper", () => {
  test("untouched log verifies", async () => {
    const { env, es } = await filled();
    expect(es.length).toBeGreaterThan(5);
    const r = await check(env);
    expect(r.tampered).toBeNull();
    expect(r.mismatches).toBe(0);
  });

  test("outsider: a flipped byte in the file fails authentication", async () => {
    const { env, dir } = await filled();
    const f = join(dir, "replay", `${DAYS}.jsonl`);
    const raw = readFileSync(f, "utf8").split("\n");
    raw[2] = raw[2].slice(0, 20) + (raw[2][20] === "A" ? "B" : "A") + raw[2].slice(21);
    writeFileSync(f, raw.join("\n"));
    expect((await check(env)).tampered).toMatch(/line 2: failed authentication/);
  });

  test("insider edit without rechaining: hash mismatch", async () => {
    const { env, es } = await filled();
    es[3].nowMs += 1;
    await env.log.writeLines(DAYS, await Promise.all(es.map((e) => env.log.encodeLine(DAYS, e))));
    expect((await check(env)).tampered).toMatch(/line 3: hash mismatch/);
  });

  test("insider delete: the chain breaks", async () => {
    const { env, lines } = await filled();
    await env.log.writeLines(DAYS, [...lines.slice(0, 4), ...lines.slice(5)]);
    expect((await check(env)).tampered).toMatch(/line 4/);
  });

  test("insider reorder: the chain breaks", async () => {
    const { env, lines } = await filled();
    const l = [...lines]; [l[2], l[3]] = [l[3], l[2]];
    await env.log.writeLines(DAYS, l);
    expect((await check(env)).tampered).toMatch(/line 2/);
  });

  test("insider truncation of the tail: the sealed day head catches it", async () => {
    const { env, lines } = await filled();
    await env.log.writeLines(DAYS, lines.slice(0, lines.length - 2));
    expect((await check(env)).tampered).toMatch(/head/);
  });

  test("insider edit + full rechain without the sealed head: caught by the head", async () => {
    const { env, es } = await filled();
    const d = es.find((e) => e.kind === "decide" && e.decision)!;
    d.decision!.notionalUsd = 1;
    rechain(es);
    await env.log.writeLines(DAYS, await Promise.all(es.map((e) => env.log.encodeLine(DAYS, e))));
    expect((await check(env)).tampered).toMatch(/head/);
  });
});
