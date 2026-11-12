// r2-r2_venues-02: one tick's venue work is ordered so closes for every master go before any master's reads or new
// risk (close-first across masters, round-robin start), so the shared budget's close priority actually engages.
import { describe, expect, test } from "bun:test";
import { parseMandate } from "../../src/mandate/parse";
import { addMaster, makeEnv, venueOf, MockVenue, MIN } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0); // Tuesday 10:00 ET
const DIP = { watchlist: ["TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };

type Ev = { venue: MockVenue; kind: "read" | "place"; reduceOnly?: boolean };

function record(): { evs: Ev[]; undo: () => void } {
  const evs: Ev[] = [];
  const P = MockVenue.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const place = P.place!, positions = P.positions!;
  P.place = function (this: MockVenue, o: unknown) { evs.push({ venue: this, kind: "place", reduceOnly: (o as { reduceOnly: boolean }).reduceOnly }); return place.call(this, o); };
  P.positions = function (this: MockVenue, ...a: unknown[]) { evs.push({ venue: this, kind: "read" }); return positions.apply(this, a); };
  return { evs, undo: () => { P.place = place; P.positions = positions; } };
}

describe("r2-venues-02 close-first across masters", () => {
  test("venues-02: a close owed by the last of 60 mandated masters is sent before any master's venue read", async () => {
    const env = await makeEnv();
    const others: string[] = [];
    for (let i = 0; i < 60; i++) others.push(await addMaster(env, T0 - 1000, "quiet-dip", DIP));
    const x = await addMaster(env, T0 - 1000, "protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] });
    env.feeds.per.set(x, { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } });
    await env.runner.tick(T0);
    env.feeds.per.set(x, { prices: { NVDA: 89 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } });
    for (let i = 1; i <= 30; i++) await env.runner.tick(T0 + i * MIN);
    const hx = venueOf(env, x);
    expect(hx.gross()).toBeGreaterThan(0); // hedged
    // the user replaces the mandate: the old hedge becomes a must-close
    await env.runner.setMandate(x, parseMandate("quiet-dip", DIP, T0 + 31 * MIN, "testnet"));
    const r = record();
    try { await env.runner.tick(T0 + 31 * MIN); } finally { r.undo(); }
    const close = r.evs.findIndex((e) => e.venue === hx && e.kind === "place" && e.reduceOnly);
    const firstRead = r.evs.findIndex((e) => e.kind === "read");
    expect(close).toBeGreaterThanOrEqual(0);
    expect(firstRead).toBeGreaterThanOrEqual(0);
    expect(close).toBeLessThan(firstRead);
    expect(others.length).toBe(60);
  });

  test("venues-02: the pass starts at a different master each tick (round-robin), never the same one first", async () => {
    const env = await makeEnv();
    for (let i = 0; i < 5; i++) await addMaster(env, T0 - 1000, "quiet-dip", DIP);
    await env.runner.tick(T0);
    const firsts: MockVenue[] = [];
    for (let i = 1; i <= 5; i++) {
      const r = record();
      try { await env.runner.tick(T0 + i * MIN); } finally { r.undo(); }
      firsts.push(r.evs.find((e) => e.kind === "read")!.venue);
    }
    expect(new Set(firsts).size).toBe(5);
  });
});
