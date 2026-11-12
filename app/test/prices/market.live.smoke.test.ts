// Board line 79 live smoke, opt-in with PRICES_LIVE=1: Hyperliquid candleSnapshot (1d, xyz dex) for the template
// stocks, uiMultiplier/newUIMultiplier/effectiveAt and decimals/balanceOf on 4663 at "latest". Keyless reads only,
// paced (300 ms per host). The answers are written as the fixture the offline market tests parse.
// Without PRICES_LIVE=1 this file makes no network call.
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePacer } from "../../src/prices/http";
import { MarketData, type MarketObs } from "../../src/prices/market";
import { HL_URL, RHC_RPC } from "../../src/prices/sources";

const LIVE = process.env.PRICES_LIVE === "1";
const DIR = join(import.meta.dir, "../fixtures/prices");
const STOCKS = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];
/** A public contract as the "master": the LI.FI Diamond on 4663 (chain-facts). Only proves the balanceOf path. */
const HOLDER = "0xB477751B76CF82d00a686A1232f5fCD772414Af3";

describe.skipIf(!LIVE)("board 79 live market-data smoke (PRICES_LIVE=1)", () => {
  test("candles, multipliers and a holding read live; fixture recorded", async () => {
    mkdirSync(DIR, { recursive: true });
    const now = Date.now(); // the live test is the one place a real clock is allowed: it records the fixture time
    const obs: { atMs: number; obs: MarketObs[] }[] = [];
    const md = new MarketData({ network: "mainnet", symbols: STOCKS, hlUrl: HL_URL.mainnet, rpc: RHC_RPC.mainnet,
      sink: (o, at) => { obs.push({ atMs: at, obs: o }); } }, makePacer({ paceMs: 300 }));
    md.watch(HOLDER);
    const mult = await md.refreshMultipliers(now);
    const highs = await md.refreshHighs(now);
    const hold = await md.refreshHoldings(now);
    writeFileSync(join(DIR, "market-data-mainnet.json"), JSON.stringify({ _recorded: `${new Date(now).toISOString()} POST ${HL_URL.mainnet}/info candleSnapshot 1d; eth_call uiMultiplier/newUIMultiplier/effectiveAt/decimals/balanceOf on ${RHC_RPC.mainnet} at latest`, atMs: now, holder: HOLDER, data: obs }, null, 1));
    const v = md.state.view(HOLDER, STOCKS, now, Object.fromEntries(STOCKS.map((s) => [s, 100])));
    console.log(JSON.stringify({ highs20d: v.highs20d, multipliers: v.multipliers, effectiveAt: v.multiplierEffectiveAt, holdingUsdAt100: v.stockExposureUsd }, null, 1));
    expect(mult.length).toBeGreaterThanOrEqual(5);
    expect(highs.length).toBeGreaterThanOrEqual(5);
    expect(hold.length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(v.highs20d).length).toBeGreaterThanOrEqual(4);
  }, 120_000);
});
