// R2: same mandate + same view sequence -> identical intents and state, 1,000 times; no clock or random source in
// src/mandate (static scan; the patterns are built at runtime so this file does not match itself).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { rng } from "../../../../sdk/src/rng";
import { parseMandate } from "../parse";
import { compile, propose, type MarketView, type RuleState } from "../rules";
import { MIN, et, view } from "./helpers";

const t0 = et("2026-11-09", 0);
const views: MarketView[] = (() => {
  const r = rng("determinism-views");
  const px: Record<string, number> = { NVDA: 100, TSLA: 100, AAPL: 100 };
  const out: MarketView[] = [];
  for (let k = 0; k < 600; k++) {
    for (const s of Object.keys(px)) px[s] = px[s] * (1 + (r() - 0.5) * 0.05);
    out.push(view(t0 + k * 20 * MIN, { prices: { ...px }, highs20d: { NVDA: 105, TSLA: 105, AAPL: 105 }, stockExposureUsd: { NVDA: 4000, TSLA: 2500 }, weekSpentUsd: 0 }));
  }
  return out;
})();

function replay() {
  const ms = [
    parseMandate("weekend-hedge", { hedgeRatio: 0.6, index: "NDX", venue: "hl-tradexyz" }, t0),
    parseMandate("protect", { dropPct: 4, stocks: ["NVDA", "TSLA"] }, t0),
    parseMandate("quiet-dip", { watchlist: ["AAPL", "NVDA"], dipPct: 3, weeklyLimitUsd: 2000, venue: "hl-tradexyz" }, t0),
  ];
  const rules = ms.flatMap(compile);
  let s: Record<string, RuleState> = {};
  const log: unknown[] = [];
  for (const v of views) {
    const before = JSON.stringify(s);
    const r = propose(rules, v, s);
    expect(JSON.stringify(s)).toBe(before); // input state never mutated
    s = r.state;
    log.push(r.intents);
  }
  return JSON.stringify({ hashes: ms.map((m) => m.hash), log, s });
}

describe("R2 deterministic", () => {
  test("1,000 replays give byte-identical intents and state", () => {
    const first = replay();
    expect(first.length).toBeGreaterThan(1000);
    expect(JSON.parse(first).log.flat().length).toBeGreaterThan(3); // the replay actually trades
    for (let i = 1; i < 1000; i++) expect(replay()).toBe(first);
  }, 60_000); // ~5 s of real work: the 5 s default flakes on a loaded machine

  test("no clock or random source anywhere in src/mandate", () => {
    const banned = [new RegExp(["Date", "now"].join("\\.")), new RegExp(["Math", "random"].join("\\.")), new RegExp(["performance", "now"].join("\\."))];
    const root = join(import.meta.dir, "..");
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts")) files.push(p); } };
    walk(root);
    expect(files.length).toBeGreaterThan(5);
    const hits = files.flatMap((f) => readFileSync(f, "utf8").split("\n").map((l, n) => [f, n + 1, l] as const)).filter(([, , l]) => banned.some((b) => b.test(l)));
    expect(hits).toEqual([]);
  });
});
