// EV-2 regression (from the audit PoC enclave-venues/poc-empty-book): a malformed 200 venue read is an unknown book
// that fails the read, never a flat book with $0 equity. A close already running keeps running through it.
import { describe, expect, test } from "bun:test";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { venueMarketId } from "../../src/mandate/markets";
import { MemorySealer } from "../../src/enclave/sealer";
import { HyperliquidAdapter } from "../../src/venues/hyperliquid";
import { addMaster, makeEnv, venueOf, MIN } from "../enclave/helpers";
import { adapter as arcusAdapter, mockFetch, order } from "./arcus/helpers";

const hl = (body: string) => new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: privateKeyToAccount(generatePrivateKey()).address,
  agent: privateKeyToAccount(generatePrivateKey()) as any, fetch: (async () => new Response(body, { status: 200 })) as any, budget: null });

describe("EV-2 unreadable 200 book", () => {
  test("HL: clearinghouseState null, {}, no assetPositions or no finite accountValue fails the read", async () => {
    for (const body of ["{}", "null", '{"marginSummary":{}}', '{"assetPositions":[]}', '{"assetPositions":null,"marginSummary":{"accountValue":"5"}}',
      '{"assetPositions":[],"marginSummary":{"accountValue":"abc"}}', '{"assetPositions":{},"marginSummary":{"accountValue":"5"}}']) {
      const a = hl(body);
      await expect(a.positions()).rejects.toThrow("unreadable");
      await expect(a.equityUsd()).rejects.toThrow("unreadable");
    }
  });
  test("HL control: a well-formed flat book still reads as flat with its equity", async () => {
    const a = hl('{"assetPositions":[],"marginSummary":{"accountValue":"12.5"}}');
    expect(await a.positions()).toEqual([]);
    expect(await a.equityUsd()).toBe(12.5);
  });
  test("Arcus: /v1/positions without positions, or /v1/account without a finite equity, fails the read", async () => {
    for (const body of [{}, null, { positions: null }, { positions: "x" }]) {
      const { f } = mockFetch((c) => (c.method === "GET" && c.url.includes("/v1/positions") ? { status: 200, body } : undefined));
      await expect(arcusAdapter(f).positions()).rejects.toThrow("unreadable");
    }
    for (const body of [{}, null, { equity: null }, { equity: "nan" }]) {
      const { f } = mockFetch((c) => (c.method === "GET" && c.url.includes("/v1/account") ? { status: 200, body } : undefined));
      await expect(arcusAdapter(f).equityUsd()).rejects.toThrow("unreadable");
    }
  });
  test("Arcus control: an empty positions object and equity \"0\" are a real flat account; a reduce-only close is not blocked", async () => {
    const { f } = mockFetch();
    const a = arcusAdapter(f);
    expect(await a.positions()).toEqual([]);
    expect(await a.equityUsd()).toBe(0);
    // a reduce-only close over a malformed positions body is still sent, as sized (a failed read never blocks a close)
    const bad = mockFetch((c) => (c.method === "GET" && c.url.includes("/v1/positions") ? { status: 200, body: {} } : undefined));
    expect(await arcusAdapter(bad.f).place(order({ reduceOnly: true, side: "sell", tif: "Ioc", limitPx: undefined }))).toMatchObject({ ok: true });
    expect(bad.calls.some((c) => c.method === "POST")).toBe(true);
  });
});

// The runner side: with the adapter now throwing, the PoC's glitch tick is a failed read, and the close finishes.
const T0 = Date.UTC(2026, 10, 17, 15, 0);
const NVDA = venueMarketId("testnet", "hl-tradexyz", "NVDA")!;
const ONE_CHILD = "0x0000000000000000000000000000000000000016" as const;

test("EV-2 runner: a malformed 200 read during a running close never orphans the hedge short", async () => {
  const env = await makeEnv({ sealer: new MemorySealer(new Uint8Array(32).fill(7)) });
  const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 10, coverRatio: 1, stocks: ["NVDA"] }, "hl-tradexyz", ONE_CHILD);
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 2_000 } };
  await env.runner.tick(T0);
  const v = venueOf(env, m);
  env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 89 } };
  await env.runner.tick(T0 + MIN);
  expect(v.pos.get(NVDA)).toBe(-2_000);
  env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 99 } };
  v.script = ["nomatch", "nomatch", "nomatch"];
  await env.runner.tick(T0 + 2 * MIN);
  expect(v.pos.get(NVDA)).toBe(-2_000);
  // the glitch tick: the venue answers 200 with an unreadable body, which the real adapter now turns into a throw
  const realPos = v.positions.bind(v), realEq = v.equityUsd.bind(v);
  const glitch = hl("{}");
  v.positions = () => glitch.positions(); v.equityUsd = () => glitch.equityUsd();
  await env.runner.tick(T0 + 3 * MIN);
  v.positions = realPos; v.equityUsd = realEq;
  for (let i = 4; i <= 30; i++) await env.runner.tick(T0 + i * MIN);
  expect(v.pos.get(NVDA) ?? 0).toBe(0);
});
