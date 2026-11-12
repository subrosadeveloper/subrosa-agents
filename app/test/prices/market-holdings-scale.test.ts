// r3-r3_prices_feeds-03: holdings polling scales. Reads go through Multicall3 in a few eth_calls, masters that do not
// need holdings or stopped being watched are pruned, and each holding is stamped with its own read time.
import { describe, expect, test } from "bun:test";
import { makePacer } from "../../src/prices/http";
import { DEFAULT_MARKET_LIMITS, MarketData } from "../../src/prices/market";
import { daily, fakeFetch, type Chain } from "./market-fakes";

const E18 = 10n ** 18n;
const NOW = Date.UTC(2026, 10, 12, 15);
const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec", TSLA = "0x322f0929c4625ed5bad873c95208d54e1c003b2d";
const addr = (i: number, tag = "a") => "0x" + tag.repeat(8) + i.toString(16).padStart(32, "0");

function setup(n: number, clockStepMs: number, cfg: { needsHoldings?: (m: string) => boolean } = {}) {
  const c: Chain = { candles: { "xyz:NVDA": daily(NOW, [200]) }, mult: { [NVDA]: { ui: E18, next: E18, eff: 0 }, [TSLA]: { ui: E18, next: E18, eff: 0 } },
    decimals: { [NVDA]: 18, [TSLA]: 18 }, bal: {} };
  for (let i = 0; i < n; i++) c.bal[`${NVDA}|${addr(i)}`] = BigInt(i + 1) * E18;
  const f = fakeFetch(c);
  let now = NOW;
  const fetchTick = (async (u: string | URL | Request, init?: RequestInit) => { now += clockStepMs; return f.fetch(u, init); }) as typeof fetch;
  const d = new MarketData({ network: "mainnet", symbols: ["NVDA", "TSLA"], hlUrl: "https://api.hyperliquid.xyz", rpc: "https://rpc.mainnet.chain.robinhood.com",
    tokens: { NVDA, TSLA }, vaultsOf: (m) => [m.replace(/^0xaaaaaaaa/, "0xbbbbbbbb")], ...cfg },
    makePacer({ fetch: fetchTick, paceMs: 0, sleep: async () => {} }));
  d.useClock(() => now);
  for (let i = 0; i < n; i++) d.watch(addr(i));
  return { d, f, clock: () => now };
}

describe("r3-r3_prices_feeds-03: holdings polling scales to hundreds of masters", () => {
  test("500 watched masters: a handful of Multicall3 calls, every holding fresh when it lands", async () => {
    const { d, f, clock } = setup(500, 3_000); // each eth_call costs 3 s of clock
    await d.refreshMultipliers(NOW);
    const before = f.calls();
    const obs = await d.refreshHoldings(NOW);
    expect(f.calls() - before).toBeLessThanOrEqual(8);
    expect(obs.length).toBe(1000);
    for (const i of [0, 250, 499]) expect(d.state.shares(addr(i), "NVDA", clock())).toBe(i + 1);
  });
  test("each batch is stamped with its own read time, not the round start", async () => {
    // a slow RPC: 4 min per call, 10 masters per batch => the last batch is read long after the round started
    const { d, clock } = setup(60, 4 * 60_000);
    (d.cfg as { callsPerBatch?: number }).callsPerBatch = 40;
    const start = clock();
    await d.refreshHoldings(start);
    const end = clock();
    expect(end - start).toBeGreaterThan(DEFAULT_MARKET_LIMITS.holdingsMaxAgeMs);
    // multiplier is read again now so only the holding's own age matters
    await d.refreshMultipliers(end);
    expect(d.state.shares(addr(59), "NVDA", end)).toBe(60); // stamped at its batch read, not at start (> 10 min old)
  });
  test("masters that need no holdings, or are no longer watched, are pruned and not read", async () => {
    const keep = addr(1);
    const { d } = setup(3, 0, { needsHoldings: (m) => m !== addr(2) });
    await d.refreshHoldings(NOW);
    expect(d.watched().sort()).toEqual([addr(0), addr(1)].sort());
    expect(d.state.shares(addr(2), "NVDA", NOW)).toBeNull();
    d.watch(keep, NOW + DEFAULT_MARKET_LIMITS.holdingsMaxAgeMs);
    await d.refreshHoldings(NOW + DEFAULT_MARKET_LIMITS.holdingsMaxAgeMs + 1);
    expect(d.watched()).toEqual([keep]);
  });
  test("a failed Multicall3 eth_call leaves those holdings missing, never zero", async () => {
    const { d } = setup(2, 0);
    await d.refreshMultipliers(NOW);
    (d as unknown as { pacer: { call: () => Promise<unknown> } }).pacer.call = async () => ({ error: { code: -32005, message: "429" } });
    await d.refreshHoldings(NOW);
    expect(d.state.shares(addr(0), "NVDA", NOW)).toBeNull();
  });
});
