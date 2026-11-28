// P-H-03 for RC5 closes: a close owed by a replaced mandate on a deployer-halted HIP-3 market is owed with status
// "halted" (not re-sent every tick) and goes out the first tick the market trades again. Never blocked otherwise.
import { describe, expect, test } from "bun:test";
import { parseMandate } from "../../src/mandate/parse";
import { addMaster, makeEnv, venueOf, MIN } from "./helpers";

const NVDA_T0 = Date.UTC(2026, 10, 17, 15, 0); // Tuesday 10:00 ET
const PROTECT = { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] };

async function hedgedThenReplaced() {
  const env = await makeEnv();
  const m = await addMaster(env, NVDA_T0 - 1000, "protect", PROTECT);
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } };
  await env.runner.tick(NVDA_T0);
  env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
  for (let i = 1; i <= 30; i++) await env.runner.tick(NVDA_T0 + i * MIN);
  const hl = venueOf(env, m);
  expect(hl.gross()).toBeGreaterThan(0);
  await env.runner.setMandate(m, parseMandate("quiet-dip", { watchlist: ["TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, NVDA_T0 + 31 * MIN, "testnet"));
  return { env, m, hl };
}
const nvda = (hl: { pos: Map<string, number> }) => hl.pos.get([...hl.pos.keys()].find((k) => k.includes("NVDA"))!) ?? 0;
const buys = (hl: { placed: { side: string; reduceOnly: boolean }[] }) => hl.placed.filter((o) => o.side === "buy" && o.reduceOnly).length;
type Env = Awaited<ReturnType<typeof makeEnv>>;
/** Close decisions on NVDA made at or after `from` (each one is a re-send of the close). */
const closeDecisions = async (env: Env, from: number) => (await env.log.verified("2026-11-17"))
  .filter((e) => e.kind === "decide" && e.nowMs >= from && e.inputs?.intent?.market === "NVDA" && e.inputs?.intent?.reduceOnly === true).length;

describe("P-H-03 must-close on a halted market", () => {
  test("halted: the close is owed with status halted and nothing is sent; the first tick it trades, the close goes out", async () => {
    const { env, m, hl } = await hedgedThenReplaced();
    env.feeds.snap = { ...env.feeds.snap, halted: ["NVDA"] };
    // the first tick reads the halt (its no-read close pass runs before the feed); from the next tick nothing is re-sent
    hl.mode = "reject"; // the halted market takes no order
    await env.runner.tick(NVDA_T0 + 31 * MIN);
    for (let i = 32; i <= 45; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(await closeDecisions(env, NVDA_T0 + 32 * MIN)).toBe(0);
    expect(nvda(hl)).toBeLessThan(0);
    hl.mode = "ok";
    const before = buys(hl);
    expect(env.runner.master(m)!.mustClose).toEqual([{ venue: "hl-tradexyz", market: "NVDA", status: "halted" }]);
    const { halted: _h, ...trading } = env.feeds.snap;
    env.feeds.snap = trading;
    await env.runner.tick(NVDA_T0 + 46 * MIN);
    expect(buys(hl)).toBeGreaterThan(before);
    for (let i = 47; i <= 60; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(nvda(hl)).toBe(0);
    expect(env.runner.master(m)!.mustClose ?? []).toEqual([]);
  });

  test("another market halted does not hold the close", async () => {
    const { env, hl } = await hedgedThenReplaced();
    env.feeds.snap = { ...env.feeds.snap, halted: ["TSLA"] };
    for (let i = 31; i <= 60; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(nvda(hl)).toBe(0);
  });

  test("a status halted left from the last tick does not hold the close when the feed cannot be read", async () => {
    const { env, m, hl } = await hedgedThenReplaced();
    env.feeds.snap = { ...env.feeds.snap, halted: ["NVDA"] };
    hl.mode = "reject";
    await env.runner.tick(NVDA_T0 + 31 * MIN);
    expect(env.runner.master(m)!.mustClose?.[0]?.status).toBe("halted");
    hl.mode = "ok";
    env.feeds.snapshot = async () => { throw new Error("feed down"); };
    for (let i = 32; i <= 60; i++) await env.runner.tick(NVDA_T0 + i * MIN);
    expect(nvda(hl)).toBe(0);
  });
});
