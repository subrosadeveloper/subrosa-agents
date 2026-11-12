// Board line 79 end to end: the runner with the price feed and the market data attached. Protect opens a covering
// short after a drop from the 20-day high, quiet dip buys a dip, and a 2:1 split (multiplier 1 -> 2) does not trigger
// protect. Every market read goes through the replay log; the rebuild from the log matches with no fetch.
import { describe, expect, test } from "bun:test";
import { sha256Hex, utcDay } from "../../src/enclave/canon";
import { replayDay } from "../../src/enclave/replay";
import { MemorySealer } from "../../src/enclave/sealer";
import { QuoteBook } from "../../src/prices/book";
import { priceFeeds } from "../../src/prices/feed";
import { makePacer } from "../../src/prices/http";
import { MarketData, marketFromLog, marketSink } from "../../src/prices/market";
import { addMaster, makeEnv } from "../enclave/helpers";
import { daily, fakeFetch, type Chain } from "./market-fakes";

const T0 = Date.UTC(2026, 10, 19, 14, 0); // Thursday 09:00 ET
const E18 = 10n ** 18n;
const TOK = { NVDA: "0x00000000000000000000000000000000000000c1", AAPL: "0x00000000000000000000000000000000000000c2", TSLA: "0x00000000000000000000000000000000000000c3" } as const;
const SYMS = Object.keys(TOK);
const EFF = T0 + 30 * 60_000; // TSLA 2:1 split takes effect

describe("board 79 end to end: protect and quiet dip are no longer idle", () => {
  test("e2e: protect shorts after a drop from the 20-day high, quiet dip buys a dip, a split does not trigger protect", async () => {
    const env = await makeEnv({ equity: 60_000, sealer: new MemorySealer(new Uint8Array(32).fill(7)) });
    const id = (i: number) => `0x${sha256Hex(`board79|${i}`).slice(26)}` as `0x${string}`;
    const pNvda = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 0.5, stocks: ["NVDA"] }, "hl-tradexyz", id(1));
    const dip = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["AAPL"], dipPct: 5, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", id(2));
    const pTsla = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 0.5, stocks: ["TSLA"] }, "hl-tradexyz", id(3));
    const c: Chain = {
      candles: { "xyz:NVDA": daily(T0, [170, 200, 195, 190]), "xyz:AAPL": daily(T0, [220, 230, 225]), "xyz:TSLA": daily(T0, [380, 410, 405]) },
      mult: { [TOK.NVDA]: { ui: E18, next: E18, eff: 0 }, [TOK.AAPL]: { ui: E18, next: E18, eff: 0 }, [TOK.TSLA]: { ui: E18, next: 2n * E18, eff: EFF / 1000 } },
      decimals: { [TOK.NVDA]: 18, [TOK.AAPL]: 18, [TOK.TSLA]: 18 },
      bal: { [`${TOK.NVDA}|${pNvda.toLowerCase()}`]: 50n * E18, [`${TOK.TSLA}|${pTsla.toLowerCase()}`]: 20n * E18 },
    };
    const f = fakeFetch(c);
    const md = new MarketData({ network: "testnet", symbols: SYMS, hlUrl: "https://api.hyperliquid-testnet.xyz", rpc: "https://rpc.mainnet.chain.robinhood.com",
      tokens: TOK, sink: marketSink(env.log) }, makePacer({ fetch: f.fetch, paceMs: 0, sleep: async () => {} }));
    const book = new QuoteBook();
    env.feeds.snapshot = priceFeeds(book, "testnet", SYMS, undefined, md).snapshot as typeof env.feeds.snapshot;
    for (const m of [pNvda, dip, pTsla]) md.watch(m);

    const px = (s: string, t: number) => s === "NVDA" ? (t < T0 + 20 * 60_000 ? 196 : 186) // -7% from the 200 high
      : s === "AAPL" ? (t < T0 + 20 * 60_000 ? 226 : 217) // -5.7% from the 230 high
      : t < EFF ? 400 : 200; // TSLA: 2.4% under its 410 high, then the split halves the share price
    for (let k = 0; k < 120; k++) {
      const t = T0 + k * 60_000;
      if (t >= EFF) c.mult[TOK.TSLA] = { ui: 2n * E18, next: 2n * E18, eff: EFF / 1000 }; // the token after rollover
      if (k % 10 === 0) { await md.refreshMultipliers(t); await md.refreshHighs(t); }
      await md.refreshHoldings(t);
      for (const s of SYMS) book.ingest({ symbol: s, px: px(s, t), tsMs: t, source: "hl" }, t);
      await env.runner.tick(t);
    }
    const opens = (m: string) => env.venues.get(`${m}|hl-tradexyz`)!.orders.filter((o) => !o.reduceOnly);
    const nv = opens(pNvda);
    expect(nv.length).toBeGreaterThan(0);
    expect(nv.every((o) => o.side === "sell" && o.market.includes("NVDA"))).toBe(true);
    // the decided intent is sized coverRatio x (50 shares x 186); the children are sliced out over time
    const decided = (await env.log.verified(utcDay(T0))).filter((e) => e.kind === "decide" && e.masterId === pNvda && !(e.inputs as { intent: { reduceOnly: boolean } }).intent.reduceOnly);
    expect(decided.map((e) => (e.inputs as { intent: { notionalUsd: number } }).intent.notionalUsd)).toEqual([0.5 * 50 * 186]);
    const ap = opens(dip);
    expect(ap.length).toBeGreaterThan(0);
    expect(ap.every((o) => o.side === "buy" && o.market.includes("AAPL"))).toBe(true);
    expect(opens(pTsla)).toEqual([]); // the split never reads as a 50% crash

    // the market reads are in the replay log: rebuilt with no fetch, the view matches; replay still has 0 mismatches
    const calls = f.calls();
    const day = utcDay(T0);
    const entries = await env.log.verified(day);
    const st = marketFromLog(entries);
    const end = T0 + 119 * 60_000;
    for (const m of [pNvda, dip, pTsla]) expect(st.view(m, SYMS, end, { NVDA: 186, AAPL: 217, TSLA: 200 })).toEqual(md.state.view(m, SYMS, end, { NVDA: 186, AAPL: 217, TSLA: 200 }));
    expect(f.calls()).toBe(calls);
    expect((await replayDay(env.log, env.runner.seedKeyForReplay, day)).mismatches).toBe(0);
  }, 60_000);
});
