// Board line 79: 20-day highs, Stock Token holdings and uiMultipliers for protect and quiet dip. Offline: a fake HL info
// API and a fake 4663 RPC, plus the live recording (market-data-mainnet.json). One named test per item.
import { describe, expect, test } from "bun:test";
import { rng } from "../../../sdk/src/rng";
import { ReplayLog } from "../../src/enclave/replay";
import { MemorySealer } from "../../src/enclave/sealer";
import { compile, propose } from "../../src/mandate/rules";
import { parseMandate } from "../../src/mandate/parse";
import { QuoteBook } from "../../src/prices/book";
import { priceFeeds } from "../../src/prices/feed";
import { makePacer } from "../../src/prices/http";
import { DEFAULT_MARKET_LIMITS, MarketData, MarketState, high20d, marketFromLog, marketSink, multAt, parseCandles, SEL, sharesOf, type MarketObs } from "../../src/prices/market";
import { DAYMS, MARKET_FIX, daily, fakeFetch, type Chain } from "./market-fakes";

const NOW = Date.UTC(2026, 10, 19, 15, 0); // Thursday 10:00 ET
const NVDA = "0x00000000000000000000000000000000000000a1", TSLA = "0x00000000000000000000000000000000000000a2";
const MASTER = "0x00000000000000000000000000000000000000b1", VAULT = "0x00000000000000000000000000000000000000b2";
const E18 = 10n ** 18n;
const pacer = (f: typeof fetch) => makePacer({ fetch: f, paceMs: 0, sleep: async () => {} });

function chain(over: Partial<Chain> = {}): Chain {
  return {
    candles: { "xyz:NVDA": daily(NOW, [150, 180, 200, 190, 185]), "xyz:TSLA": daily(NOW, [400, 410, 395]) },
    mult: { [NVDA]: { ui: E18, next: E18, eff: 0 }, [TSLA]: { ui: E18, next: E18, eff: 0 } },
    decimals: { [NVDA]: 18, [TSLA]: 18 },
    bal: { [`${NVDA}|${MASTER}`]: 3n * E18, [`${NVDA}|${VAULT}`]: 2n * E18 },
    ...over,
  };
}
function md(c: Chain, sink?: (o: MarketObs[], n: number) => void) {
  const f = fakeFetch(c);
  const d = new MarketData({ network: "mainnet", symbols: ["NVDA", "TSLA"], hlUrl: "https://api.hyperliquid.xyz", rpc: "https://rpc.mainnet.chain.robinhood.com",
    tokens: { NVDA, TSLA }, vaultsOf: (m) => (m === MASTER ? [VAULT] : []), ...(sink ? { sink } : {}) }, pacer(f.fetch));
  d.watch(MASTER);
  return { d, f };
}
async function refreshAll(d: MarketData, now: number) { await d.refreshMultipliers(now); await d.refreshHighs(now); await d.refreshHoldings(now); }

describe("board 79 item 1: 20-day highs from Hyperliquid candles", () => {
  test("highs.parse drops bad rows (non-positive, NaN, T before t)", () => {
    expect(parseCandles([{ t: 1, T: 2, h: "5" }, { t: 1, T: 2, h: "0" }, { t: 1, T: 2, h: "x" }, { t: 3, T: 2, h: "9" }, null])).toEqual([{ t: 1, T: 2, h: 5 }]);
    expect(parseCandles({ error: 1 })).toEqual([]);
  });
  test("highs.window: only the last 20 days up to now count; a future candle never does", () => {
    const c = daily(NOW, [999, ...Array(20).fill(100), 120]); // 999 is 21 days back
    expect(high20d(c, NOW)).toBe(120);
    expect(high20d([...c, { t: NOW + DAYMS, T: NOW + 2 * DAYMS, h: 5000 }], NOW)).toBe(120);
    expect(high20d([], NOW)).toBeNull();
  });
  test("highs.live: the reference for NVDA is the highest daily high, read through the paced reader", async () => {
    const { d } = md(chain());
    await refreshAll(d, NOW);
    expect(d.state.high("NVDA", NOW)).toBe(200);
  });
  test("highs.fixture: the live recording rebuilds to the highs it printed (NVDA 220.17, TSLA 414.13)", () => {
    const st = new MarketState();
    for (const b of MARKET_FIX.data) for (const o of b.obs) st.apply(o, b.atMs);
    expect(st.high("NVDA", MARKET_FIX.atMs)).toBe(220.17);
    expect(st.high("TSLA", MARKET_FIX.atMs)).toBe(414.13);
    // AAPL's multiplier rolled over inside the window with no earlier read: pre-change candles are dropped (fail closed)
    expect(st.high("AAPL", MARKET_FIX.atMs)).toBeNull();
  });
  test("highs.stale: candles older than highsMaxAgeMs, or without a multiplier, give no high", async () => {
    const { d } = md(chain());
    await refreshAll(d, NOW);
    expect(d.state.high("NVDA", NOW + DEFAULT_MARKET_LIMITS.highsMaxAgeMs + 1)).toBeNull();
    const { d: d2 } = md(chain({ mult: {} }));
    await refreshAll(d2, NOW);
    expect(d2.state.high("NVDA", NOW)).toBeNull();
  });
  test("highs.split: candles before a 2:1 split are halved; the split-day candle is dropped; unknown old multiplier drops them", () => {
    const eff = NOW - 2 * DAYMS + 3_600_000;
    const c = daily(NOW, [300, 280, 150, 140, 130]); // day -2 holds the split
    expect(high20d(c, NOW, { effectiveAtMs: eff, ratio: 0.5 })).toBe(150);
    expect(high20d(c, NOW, { effectiveAtMs: eff, ratio: null })).toBe(140);
    expect(high20d(c, NOW, { effectiveAtMs: NOW + 1, ratio: 0.5 })).toBe(300); // not yet effective: old basis
  });
  test("highs.replay: highs are persisted in the replay log; a rebuild needs no fetch", async () => {
    const log = new ReplayLog(new MemorySealer(new Uint8Array(32).fill(3)), null);
    const { d, f } = md(chain(), marketSink(log));
    await refreshAll(d, NOW);
    const calls = f.calls();
    const entries = await log.verified(new Date(NOW).toISOString().slice(0, 10));
    const st = marketFromLog(entries);
    for (const t of [NOW, NOW + 60_000, NOW + 3_600_000]) expect(st.view(MASTER, ["NVDA", "TSLA"], t, { NVDA: 190, TSLA: 400 })).toEqual(d.state.view(MASTER, ["NVDA", "TSLA"], t, { NVDA: 190, TSLA: 400 }));
    expect(f.calls()).toBe(calls);
    expect(f.blocks.every((b) => b === "latest")).toBe(true); // never a historical block
  });
});

describe("board 79 item 2: Stock Token holdings per master", () => {
  test("holdings.once: shares = raw / 10^decimals x uiMultiplier, applied exactly once", () => {
    expect(sharesOf(3n * E18 / 2n, 18, 2n * E18)).toBe(3);
    expect(sharesOf(1_500_000n, 6, E18 + E18 / 1000n)).toBeCloseTo(1.5015, 12);
    expect(sharesOf(0n, 18, E18)).toBe(0);
  });
  test("holdings.sum: master and AgentVault balances add; decimals are read on chain; exposure = shares x price", async () => {
    const { d } = md(chain({ decimals: { [NVDA]: 6, [TSLA]: 18 }, bal: { [`${NVDA}|${MASTER}`]: 3_000_000n, [`${NVDA}|${VAULT}`]: 2_000_000n } }));
    await refreshAll(d, NOW);
    expect(d.state.shares(MASTER, "NVDA", NOW)).toBe(5);
    expect(d.state.view(MASTER, ["NVDA"], NOW, { NVDA: 190 }).stockExposureUsd.NVDA).toBe(950);
  });
  test("holdings.multiplier: a 1.0008 multiplier scales the holding once (not twice)", async () => {
    const m = E18 + 8n * 10n ** 14n;
    const { d } = md(chain({ mult: { [NVDA]: { ui: m, next: m, eff: 0 }, [TSLA]: { ui: E18, next: E18, eff: 0 } } }));
    await refreshAll(d, NOW);
    expect(d.state.shares(MASTER, "NVDA", NOW)).toBeCloseTo(5 * 1.0008, 12);
  });
  test("holdings.failclosed: one holder's read failing, or an old read, leaves the holding missing (never zero)", async () => {
    const { d } = md(chain({ fail: new Set([`${NVDA}|${VAULT}`]) }));
    await refreshAll(d, NOW);
    const v = d.state.view(MASTER, ["NVDA", "TSLA"], NOW, { NVDA: 190, TSLA: 400 });
    expect("NVDA" in v.stockExposureUsd).toBe(false);
    expect(v.stockExposureUsd.TSLA).toBe(0); // a real zero is kept as zero
    expect(d.state.shares(MASTER, "TSLA", NOW + DEFAULT_MARKET_LIMITS.holdingsMaxAgeMs + 1)).toBeNull();
  });
});

describe("board 79 item 3: uiMultiplier and effectiveAt into FeedSnapshot.multipliers", () => {
  test("mult.flip: the multiplier switches to newUIMultiplier at effectiveAt with no new read", () => {
    const r = { ui: E18.toString(), next: (2n * E18).toString(), effectiveAtMs: NOW + 1000 };
    expect(multAt(r, NOW)).toBe(E18);
    expect(multAt(r, NOW + 1000)).toBe(2n * E18);
  });
  test("mult.snapshot: priceFeeds carries multipliers, effectiveAt and strict into the runner's snapshot", async () => {
    const eff = Math.floor((NOW + 30 * 60_000) / 1000);
    const { d } = md(chain({ mult: { [NVDA]: { ui: E18, next: E18, eff: 0 }, [TSLA]: { ui: E18, next: 2n * E18, eff } } }));
    await refreshAll(d, NOW);
    const book = new QuoteBook();
    book.ingest({ symbol: "TSLA", px: 400, tsMs: NOW, source: "hl" }, NOW);
    const feeds = priceFeeds(book, "mainnet", ["NVDA", "TSLA"], undefined, d);
    const before = await feeds.snapshot(MASTER, NOW);
    expect(before.multipliers).toEqual({ NVDA: 1, TSLA: 1 });
    expect(before.multiplierEffectiveAt).toEqual({ NVDA: 0, TSLA: eff * 1000 });
    expect(before.strict).toBe(true);
    const after = await feeds.snapshot(MASTER, eff * 1000 + 60_000);
    expect(after.multipliers!.TSLA).toBe(2);
    expect(after.prices.TSLA).toBe(200); // the pre-split quote is rebased into the new share basis
    expect(after.highs20d.TSLA).toBe(205); // 410 before the split, halved
  });
  test("mult.failclosed: a token whose getters fail has no multiplier, so no high either", async () => {
    const c = chain();
    c.fail = new Set([`${TSLA}|${SEL.effectiveAt}`]);
    const { d: d2 } = md(c);
    await refreshAll(d2, NOW);
    const v = d2.state.view(MASTER, ["NVDA", "TSLA"], NOW, { NVDA: 190, TSLA: 400 });
    expect("TSLA" in v.multipliers).toBe(false);
    expect("TSLA" in v.highs20d).toBe(false);
    expect(v.multipliers.NVDA).toBe(1);
  });
});

describe("board 79 fail closed in the rules (strict view)", () => {
  const T = NOW;
  const protectRule = () => compile(parseMandate("protect", { dropPct: 5, coverRatio: 0.5, stocks: ["NVDA"] }, T, "mainnet"));
  const base = { nowMs: T, prices: { NVDA: 185 }, highs20d: { NVDA: 200 }, stockExposureUsd: { NVDA: 1000 }, positions: {}, weekSpentUsd: 0, multipliers: { NVDA: 1 }, strict: true };
  test("strict.protect.opens: a drop from the 20-day high opens a covering short", () => {
    expect(propose(protectRule(), base, {}).intents).toMatchObject([{ market: "NVDA", side: "short", notionalUsd: 500, reduceOnly: false }]);
  });
  test("strict.protect.missing: no high, holding or multiplier -> nothing new", () => {
    for (const drop of ["highs20d", "stockExposureUsd", "multipliers"] as const) {
      expect(propose(protectRule(), { ...base, [drop]: {} }, {}).intents).toEqual([]);
    }
  });
  test("strict.protect.closes: a hedged stock still closes on recovery with every input missing; a missing holding is not zero", () => {
    const opened = propose(protectRule(), base, {});
    const held = { "hl-tradexyz|NVDA": -500 };
    // simplification 2: the hedge's own fill (read back by clientId), not the net position, says what is owed
    const own = { [protectRule()[0]!.id]: { opened: 500, closed: 0, inFlight: false } };
    const blind = { ...base, highs20d: {}, stockExposureUsd: {}, multipliers: {}, positions: held, own };
    expect(propose(protectRule(), { ...blind, prices: { NVDA: 186 } }, opened.state).intents).toEqual([]);
    expect(propose(protectRule(), { ...blind, prices: { NVDA: 199 } }, opened.state).intents).toMatchObject([{ side: "long", reduceOnly: true }]);
    expect(propose(protectRule(), { ...blind, prices: { NVDA: 186 }, stockExposureUsd: { NVDA: 0 } }, opened.state).intents).toMatchObject([{ reduceOnly: true }]);
  });
  test("strict.dip.missing: quiet dip buys nothing for a stock without a multiplier or a high", () => {
    const r = compile(parseMandate("quiet-dip", { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, T, "mainnet"));
    expect(propose(r, base, {}).intents).toMatchObject([{ side: "long", notionalUsd: 250 }]);
    expect(propose(r, { ...base, multipliers: {} }, {}).intents).toEqual([]);
    expect(propose(r, { ...base, highs20d: {} }, {}).intents).toEqual([]);
  });
});

describe("board 79 determinism", () => {
  test("determinism.replay: 1,000 random read sequences; the log rebuild answers exactly as the live state", () => {
    const r = rng("board79-det");
    for (let it = 0; it < 1000; it++) {
      const live = new MarketState(), logged: { at: number; o: MarketObs }[] = [];
      let t = NOW;
      for (let k = 0; k < 6; k++) {
        t += Math.floor(r() * 3_600_000);
        const pick = r();
        const o: MarketObs = pick < 0.34 ? { k: "candles", symbol: "NVDA", candles: daily(t, Array.from({ length: 22 }, () => 50 + Math.floor(r() * 200))) }
          : pick < 0.67 ? { k: "mult", symbol: "NVDA", ui: E18.toString(), next: (r() < 0.5 ? E18 : 2n * E18).toString(), effectiveAtMs: r() < 0.5 ? 0 : t + Math.floor(r() * 7_200_000) }
          : { k: "holding", master: MASTER, symbol: "NVDA", raw: BigInt(Math.floor(r() * 1e9)).toString() + "000000000", decimals: 18 };
        live.apply(o, t); logged.push({ at: t, o: JSON.parse(JSON.stringify(o)) });
      }
      const rebuilt = marketFromLog(logged.map((x, i) => ({ seq: i, nowMs: x.at, masterId: "market-data", kind: "event", inputs: null, decision: null, children: [], venueResults: [{ market: [x.o] }], prevHash: "0x", hash: "0x" })) as never);
      const at = t + Math.floor(r() * 7_200_000);
      expect(rebuilt.view(MASTER, ["NVDA"], at, { NVDA: 120 })).toEqual(live.view(MASTER, ["NVDA"], at, { NVDA: 120 }));
    }
  }, 60_000);
});
