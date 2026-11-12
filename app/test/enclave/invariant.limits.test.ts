// Invariant (simulated, 50 masters, random mandates and prices, 10,000 ticks): for every master, total new-risk USD
// sent in a UTC day <= dayCapUsd, every order <= maxOrderUsd x sizeMult, gross <= maxGrossUsd.
// Fully deterministic: master ids and the sealer root come from the seed, and time only from T0 + t x 60 s, so the
// same run must give the same digest whatever the process clock says (checked below at three wall times).
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { rng } from "../../../sdk/src/rng";
import { brand } from "../../../sdk/src/brands/active";
import { canon, sha256Hex, utcDay } from "../../src/enclave/canon";
import { MemorySealer } from "../../src/enclave/sealer";
import { addMaster, makeEnv, type MockVenue } from "./helpers";

const MASTERS = 50, TICKS = 10_000;
const T0 = Date.UTC(2026, 10, 19, 14, 0); // Thursday 09:00 ET: the run crosses a Friday close and a weekend
const STOCKS = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];
const P = brand.policy;
const EPS = 0.005;

/** One full simulated run; asserts the invariants and returns a digest of everything sent and logged. */
async function runInvariant(): Promise<string> {
    const r = rng("invariant-limits-1");
    const pick = <T>(a: readonly T[]) => a[Math.floor(r() * a.length)];
    const sub = () => STOCKS.filter(() => r() < 0.4).concat(pick(STOCKS)).filter((s, i, a) => a.indexOf(s) === i);
    const env = await makeEnv({ equity: 60_000, sealer: new MemorySealer(new Uint8Array(32).fill(7)) });
    const masters: string[] = [];
    const exposure = new Map<string, Record<string, number>>();
    for (let i = 0; i < MASTERS; i++) {
      const venue = pick(["hl-tradexyz", "arcus"] as const);
      const kind = pick(["quiet-dip", "protect", "weekend-hedge"] as const);
      const params = kind === "quiet-dip" ? { watchlist: sub(), dipPct: 2 + Math.floor(r() * 8), weeklyLimitUsd: pick([500, 5000, 20_000, 50_000]), venue }
        : kind === "protect" ? { dropPct: 3 + Math.floor(r() * 10), coverRatio: 0.1 + Math.round(r() * 9) / 10, stocks: sub() }
        : { hedgeRatio: 0.25 + Math.round(r() * 3) / 4, index: venue === "arcus" ? pick(["SPX", "NDX"] as const) : "NDX", venue };
      // protect routes to the first venue listing the stock (hl-tradexyz on testnet)
      const v = kind === "protect" ? "hl-tradexyz" : venue;
      const id = `0x${sha256Hex(`invariant-master|${i}`).slice(26)}` as `0x${string}`;
      const m = await addMaster(env, T0 - 1000, kind, params, v, id);
      masters.push(m);
      exposure.set(m, Object.fromEntries(STOCKS.map((s) => [s, Math.round(r() * 40_000)])));
    }
    const px: Record<string, number> = Object.fromEntries(STOCKS.map((s) => [s, 50 + r() * 400]));
    const hi: Record<string, number> = { ...px };
    const masterVenues = (m: string): MockVenue[] => [...env.venues].filter(([k]) => k.startsWith(m + "|")).map(([, v]) => v);
    const sentByDay = new Map<string, number>(); // master|day -> new-risk USD
    const seen = new Map<MockVenue, number>();
    let maxGross = 0, newRiskOrders = 0, roOrders = 0;
    for (let t = 0; t < TICKS; t++) {
      const now = T0 + t * 60_000;
      for (const s of STOCKS) { px[s] = Math.max(1, px[s] * (1 + (r() - 0.5) * 0.02)); hi[s] = Math.max(hi[s] * 0.9999, px[s]); }
      for (const m of masters) env.feeds.per.set(m, { prices: { ...px }, highs20d: { ...hi }, stockExposureUsd: exposure.get(m)! });
      await env.runner.tick(now);
      for (const m of masters) {
        let gross = 0;
        for (const v of masterVenues(m)) {
          const from = seen.get(v) ?? 0;
          for (const o of v.orders.slice(from)) {
            if (o.reduceOnly) { roOrders++; continue; }
            newRiskOrders++;
            expect(o.usd).toBeLessThanOrEqual(P.maxOrderUsd + EPS);
            const k = `${m}|${utcDay(now)}`;
            sentByDay.set(k, (sentByDay.get(k) ?? 0) + o.usd);
          }
          seen.set(v, v.orders.length);
          gross += v.gross();
        }
        maxGross = Math.max(maxGross, gross);
        if (gross > P.maxGrossUsd + EPS) throw new Error(`gross ${gross} over cap for ${m} at tick ${t}`);
      }
    }
    for (const [k, usd] of sentByDay) if (usd > P.dayCapUsd + EPS) throw new Error(`day cap broken ${k}: ${usd}`);
    // every decision within maxOrderUsd x sizeMult of its regime; every child within its parent
    let decisions = 0;
    const logged: string[] = [];
    const days = [...new Set(Array.from({ length: 8 }, (_, d) => utcDay(T0 + d * 86_400_000)))];
    for (const day of days) {
      for (const e of await env.log.verified(day)) {
        logged.push(sha256Hex(canon(e)));
        if (e.kind !== "decide" || !e.decision || e.inputs!.intent.reduceOnly) continue;
        decisions++;
        const cap = P.maxOrderUsd * P.regimes[e.decision.regime].sizeMult;
        expect(e.decision.notionalUsd).toBeLessThanOrEqual(cap + EPS);
        for (const c of e.children) expect(c.usd).toBeLessThanOrEqual(e.decision.notionalUsd + EPS);
        const sum = e.children.reduce((a, c) => a + c.usd, 0);
        expect(Math.abs(sum - e.decision.notionalUsd)).toBeLessThan(0.011);
      }
    }
    const maxDay = Math.max(...sentByDay.values());
    console.log(`invariant: decisions=${decisions} newRiskOrders=${newRiskOrders} reduceOnly=${roOrders} maxDayUsd=${maxDay.toFixed(2)} maxGross=${maxGross.toFixed(2)}`);
    expect(newRiskOrders).toBeGreaterThan(500);
    expect(roOrders).toBeGreaterThan(0);
    expect(maxDay).toBeGreaterThan(P.dayCapUsd * 0.5); // the caps were actually exercised
    return sha256Hex(canon({ sent: [...sentByDay].sort(), logged, decisions, newRiskOrders, roOrders }));
}

describe("invariant: day cap, order size, gross", () => {
  afterEach(() => setSystemTime());
  let digest = "";

  test(`(a) ${MASTERS} masters x ${TICKS} ticks`, async () => {
    digest = await runInvariant();
  }, 300_000);

  // (b) the process clock must not matter: the day the 2026-11-12 failure started, the day before, and a wall time
  // across the US DST change. Each run must pass and give the byte-identical digest of run (a).
  for (const wall of ["2026-11-11T23:30:00Z", "2026-11-12T00:30:00Z", "2027-03-14T07:30:00Z"]) {
    test(`(b) same invariant and same digest with the process clock at ${wall}`, async () => {
      setSystemTime(new Date(wall));
      expect(new Date().toISOString()).toBe(new Date(wall).toISOString());
      const d = await runInvariant();
      setSystemTime();
      expect(d).toBe(digest || (await runInvariant()));
    }, 300_000);
  }
});
