// R6 + R8 end to end: the runner with the price feed attached. 50 masters, random mandates, quotes that go stale,
// disagree and jump. Day cap and gross caps still hold, every opening decision had a fresh venue-matched quote at
// that tick, closes still run, and replay rebuilds the same book from the log with no fetch (0 mismatches).
import { describe, expect, test } from "bun:test";
import { brand } from "../../../sdk/src/brands/active";
import { rng } from "../../../sdk/src/rng";
import { sha256Hex, utcDay } from "../../src/enclave/canon";
import { replayDay } from "../../src/enclave/replay";
import { MemorySealer } from "../../src/enclave/sealer";
import { QuoteBook } from "../../src/prices/book";
import { bookFromLog, createPriceFeed, priceFeeds, replaySink } from "../../src/prices/feed";
import type { OrderVenue, Quote } from "../../src/prices/types";
import { addMaster, makeEnv, type MockVenue } from "../enclave/helpers";
import { fixtureFetch, REC_MS, SYMBOLS } from "./fixtures";

const P = brand.policy, EPS = 0.005;
const STOCKS = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];
const ALL = [...STOCKS, "SPX", "NDX"];
const INSTR: Record<string, Record<"hl" | "arcus", string>> = { SPX: { hl: "SP500", arcus: "SPY" }, NDX: { hl: "XYZ100", arcus: "QQQ" } };
const MASTERS = 50, TICKS = 2_500;
const T0 = Date.UTC(2026, 10, 19, 14, 0); // Thursday 09:00 ET; the run crosses the Friday close

describe("R8 end to end with the feed attached", () => {
  test("R8 50 masters: caps hold, opens only on fresh quotes, closes run; R6 replay uses the logged quotes", async () => {
    const r = rng("prices-e2e-1");
    const pick = <T>(a: readonly T[]) => a[Math.floor(r() * a.length)];
    const sub = () => STOCKS.filter(() => r() < 0.4).concat(pick(STOCKS)).filter((s, i, a) => a.indexOf(s) === i);
    const env = await makeEnv({ equity: 60_000, sealer: new MemorySealer(new Uint8Array(32).fill(9)) });
    const book = new QuoteBook();
    const sink = replaySink(env.log);
    const base = { snapshot: env.feeds.snapshot.bind(env.feeds) };
    const attached = priceFeeds(book, "testnet", ALL, base);
    env.feeds.snapshot = attached.snapshot as typeof env.feeds.snapshot; // the runner now reads prices only from the book

    const masters: string[] = [];
    for (let i = 0; i < MASTERS; i++) {
      const venue = pick(["hl-tradexyz", "arcus"] as const);
      const kind = pick(["quiet-dip", "protect", "weekend-hedge"] as const);
      const params = kind === "quiet-dip" ? { watchlist: sub(), dipPct: 2 + Math.floor(r() * 4), weeklyLimitUsd: pick([5000, 20_000, 50_000]), venue }
        : kind === "protect" ? { dropPct: 3 + Math.floor(r() * 5), coverRatio: 0.1 + Math.round(r() * 9) / 10, stocks: sub() }
        : { hedgeRatio: 0.25 + Math.round(r() * 3) / 4, index: venue === "arcus" ? pick(["SPX", "NDX"] as const) : "NDX", venue };
      const id = `0x${sha256Hex(`prices-master|${i}`).slice(26)}` as `0x${string}`;
      const m = await addMaster(env, T0 - 1000, kind, params, kind === "protect" ? "hl-tradexyz" : venue, id);
      masters.push(m);
      env.feeds.per.set(m, { prices: {}, highs20d: {}, stockExposureUsd: Object.fromEntries(STOCKS.map((s) => [s, Math.round(r() * 40_000)])) });
    }

    const px: Record<string, number> = Object.fromEntries(ALL.map((s) => [s, s === "SPX" ? 6800 : s === "NDX" ? 25_000 : 50 + r() * 400]));
    const hi: Record<string, number> = { ...px };
    const down = new Map<string, number>(); // source|symbol -> silent until tick
    const okAt = new Map<number, Set<string>>(); // tick time -> venue|symbol allowed for new risk
    const masterVenues = (m: string): MockVenue[] => [...env.venues].filter(([k]) => k.startsWith(m + "|")).map(([, v]) => v);
    const seen = new Map<MockVenue, number>();
    const sentByDay = new Map<string, number>();
    let roOrders = 0, newOrders = 0;
    for (let t = 0; t < TICKS; t++) {
      const now = T0 + t * 60_000;
      const batch: Quote[] = [];
      for (const s of ALL) {
        px[s] = Math.max(1, px[s] * (1 + (r() - 0.5) * 0.03));
        hi[s] = Math.max(hi[s] * 0.9999, px[s]);
        for (const src of ["hl", "arcus"] as const) {
          const k = `${src}|${s}`;
          if ((down.get(k) ?? 0) > t) continue;
          if (r() < 0.01) { down.set(k, t + 1 + Math.floor(r() * 30)); continue; } // goes silent: stale after 60 s
          const scale = INSTR[s] && src === "arcus" ? 0.1 : 1;
          const skew = r() < 0.02 ? 1.03 : r() < 0.003 ? 1.5 : 1; // occasional disagreement, rare bad jump
          batch.push({ symbol: s, px: px[s] * scale * skew, tsMs: now - Math.floor(r() * 2000), source: src, instrument: INSTR[s]?.[src] ?? s, open: true });
        }
      }
      const accepted = batch.filter((q) => book.ingest(q, now).accepted);
      if (accepted.length) await sink(accepted, now);
      const ok = new Set<string>();
      for (const s of ALL) for (const v of ["hl-tradexyz", "arcus"] as OrderVenue[]) if (book.check(s, now, v).ok) ok.add(`${v}|${s}`);
      okAt.set(now, ok);
      for (const m of masters) env.feeds.per.get(m)!.highs20d = { ...hi };
      await env.runner.tick(now);
      for (const m of masters) {
        let gross = 0;
        for (const v of masterVenues(m)) {
          for (const o of v.orders.slice(seen.get(v) ?? 0)) {
            if (o.reduceOnly) { roOrders++; continue; }
            newOrders++;
            expect(o.usd).toBeLessThanOrEqual(P.maxOrderUsd + EPS);
            const k = `${m}|${utcDay(now)}`;
            sentByDay.set(k, (sentByDay.get(k) ?? 0) + o.usd);
          }
          seen.set(v, v.orders.length);
          gross += v.gross();
        }
        if (gross > P.maxGrossUsd + EPS) throw new Error(`gross ${gross} over cap for ${m} at tick ${t}`);
      }
    }
    for (const [k, usd] of sentByDay) if (usd > P.dayCapUsd + EPS) throw new Error(`day cap broken ${k}: ${usd}`);

    let opens = 0, refused = 0, closes = 0, mismatches = 0;
    const days = [...new Set(Array.from({ length: 3 }, (_, d) => utcDay(T0 + d * 86_400_000)))];
    for (const day of days) {
      const entries = await env.log.verified(day);
      for (const e of entries) {
        if (e.kind === "decide" && e.inputs) {
          if (e.inputs.intent.reduceOnly) { closes++; continue; }
          opens++;
          expect(okAt.get(e.nowMs)!.has(`${e.inputs.intent.venue}|${e.inputs.intent.market}`)).toBe(true);
        }
        if (e.kind === "event" && (e.venueResults[0] as { refused?: string })?.refused) refused++;
      }
      mismatches += (await replayDay(env.log, env.runner.seedKeyForReplay, day)).mismatches;
    }
    // R6: rebuild the book from the log at sampled ticks; it answers exactly as the live book did, with no fetch
    const fx = fixtureFetch();
    const all = (await Promise.all(days.map((d) => env.log.verified(d)))).flat();
    for (const t of [10, 700, 1500, TICKS - 1]) {
      const at = T0 + t * 60_000;
      const rb = bookFromLog(all, undefined, at);
      const ok = new Set<string>();
      for (const s of ALL) for (const v of ["hl-tradexyz", "arcus"] as OrderVenue[]) if (rb.check(s, at, v).ok) ok.add(`${v}|${s}`);
      expect([...ok].sort()).toEqual([...okAt.get(at)!].sort());
    }
    expect(fx.calls()).toBe(0);
    console.log(`prices e2e: opens=${opens} refusedForPrice=${refused} closes=${closes} newOrders=${newOrders} roOrders=${roOrders} mismatches=${mismatches}`);
    expect(mismatches).toBe(0);
    expect(opens).toBeGreaterThan(20);
    expect(refused).toBeGreaterThan(0);
    expect(closes).toBeGreaterThan(0);
    expect(roOrders).toBeGreaterThan(0);
  }, 300_000);

  test("R8 stale prices hold back opens but never a close: protect still closes on a week-old price", async () => {
    const env = await makeEnv({ equity: 60_000 });
    const book = new QuoteBook();
    env.feeds.snapshot = priceFeeds(book, "testnet", STOCKS, { snapshot: env.feeds.snapshot.bind(env.feeds) }).snapshot as typeof env.feeds.snapshot;
    const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 0.5, stocks: ["NVDA"] });
    env.feeds.snap = { prices: {}, highs20d: {}, stockExposureUsd: { NVDA: 10_000 } };
    book.ingest({ symbol: "NVDA", px: 100, tsMs: T0, source: "hl" }, T0);
    await env.runner.tick(T0);
    book.ingest({ symbol: "NVDA", px: 90, tsMs: T0 + 60_000, source: "hl" }, T0 + 60_000); // -10%: hedge opens
    let t = T0 + 60_000;
    await env.runner.tick(t);
    for (let i = 0; i < 40; i++) await env.runner.tick((t += 60_000)); // children go out
    const v = env.venues.get(`${m}|hl-tradexyz`)!;
    expect(v.orders.filter((o) => !o.reduceOnly).length).toBeGreaterThan(0);
    // recovery quote, then the feed goes silent for a week: the close must still be proposed and sent
    book.ingest({ symbol: "NVDA", px: 101, tsMs: (t += 60_000), source: "hl" }, t);
    t += 7 * 86_400_000;
    expect(book.forNewRisk("NVDA", t, "hl-tradexyz")).toBeNull();
    for (let i = 0; i < 40; i++) await env.runner.tick((t += 60_000));
    expect(v.orders.filter((o) => o.reduceOnly).length).toBeGreaterThan(0);
  }, 60_000);

  test("R8 a live-shaped round from the fixtures feeds the runner (Arcus outside RTH: no Arcus opens)", async () => {
    const fx = fixtureFetch();
    const f = createPriceFeed({ network: "mainnet", symbols: SYMBOLS, fetch: fx.fetch, paceMs: 0, sleep: async () => {} }, () => REC_MS);
    await f.pollOnce();
    const snap = await priceFeeds(f.book, "mainnet", SYMBOLS).snapshot("0xabc", REC_MS);
    expect(Object.keys(snap.prices).sort()).toEqual([...SYMBOLS].sort());
    expect(snap.prices.SPX).toBeGreaterThan(5000); // the HL index, the first venue listing SPX on mainnet
    for (const s of SYMBOLS) expect(snap.refuseNewRisk!("arcus", s)).toBe(`no_venue_quote ${s} arcus`);
    for (const s of SYMBOLS) expect(snap.refuseNewRisk!("hl-tradexyz", s)).toBeNull();
    expect(snap.refuseNewRisk!("hl-tradexyz", "XAU")).toBe("no_quote XAU");
    expect(snap.refuseNewRisk!("rhc-spot" as never, "NVDA")).toMatch(/^no_price_source/);
  });
});
