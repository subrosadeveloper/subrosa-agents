// r2-r2_prices-01: the per-attempt timeout covers the whole call, body included. A host that sends 200 headers and
// then stalls mid-body is aborted like a hung socket, its host queue moves on, and a stalled Hyperliquid body never
// stops the Arcus poll (separate loops).
import { describe, expect, test } from "bun:test";
import { startPriceFeed } from "../../src/prices/feed";
import { makePacer } from "../../src/prices/http";
import { REC_MS } from "./fixtures";

/** 200 headers, then a body stream that never sends a byte and never closes. */
const stalled = () => new Response(new ReadableStream({ start() {} }), { status: 200, headers: { "content-type": "application/json" } });
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p.then(() => "settled" as const, () => "settled" as const),
  new Promise<"pending">((r) => setTimeout(() => r("pending"), ms))]);

describe("r2-r2_prices-01 the timeout covers the body", () => {
  test("r2 prices-01 a body stream that never closes is cut off at timeoutMs", async () => {
    const p = makePacer({ fetch: (async () => stalled()) as unknown as typeof fetch, timeoutMs: 50, maxTries: 1, paceMs: 0, sleep: async () => {} });
    const call = p.call("https://api.example/info");
    call.catch(() => {});
    expect(await within(call, 1_000)).toBe("settled");
    await expect(call).rejects.toThrow(/timeout/);
  });

  test("r2 prices-01 the next call to the same host is not queued behind a stalled body", async () => {
    let n = 0;
    const p = makePacer({ fetch: (async () => (n++ === 0 ? stalled() : Response.json({ ok: 1 }))) as unknown as typeof fetch,
      timeoutMs: 50, maxTries: 1, paceMs: 0, sleep: async () => {} });
    p.call("https://api.example/a").catch(() => {});
    expect(await within(p.call("https://api.example/b"), 1_000)).toBe("settled");
  });

  test("r2 prices-01 Arcus keeps polling while every Hyperliquid body stalls", async () => {
    let arcusCalls = 0, now = REC_MS;
    const feed = startPriceFeed({ network: "mainnet", symbols: ["NVDA"], chainlink: false, paceMs: 0, pollMs: 10,
      timeoutMs: 60_000, sleep: async () => {},
      fetch: (async (url: string) => {
        if (String(url).includes("hyperliquid")) return stalled();
        arcusCalls++;
        return Response.json({});
      }) as unknown as typeof fetch,
    }, () => (now += 100));
    await new Promise((r) => setTimeout(r, 300));
    feed.stop();
    expect(arcusCalls).toBeGreaterThanOrEqual(4);
  });
});

describe("r2-r2_prices-01 separate loops keep same-move confirmation", () => {
  test("r2 prices-01 a 10:1 split on HL and Arcus is accepted quickly with one loop per source", async () => {
    let px = 1000, now = REC_MS;
    const feed = startPriceFeed({ network: "mainnet", symbols: ["NVDA"], chainlink: false, paceMs: 0, pollMs: 10, sleep: async () => {},
      fetch: (async (url: string) => {
        if (String(url).includes("hyperliquid")) return Response.json([{ universe: [{ name: "xyz:NVDA" }] }, [{ markPx: String(px) }]]);
        return Response.json({ markets: [{ marketDisplayName: "NVDA-USD", status: "ONLINE", oraclePrice: String(px * 1.001), isOutsideRth: false }] });
      }) as unknown as typeof fetch,
    }, () => (now += 1));
    await new Promise((r) => setTimeout(r, 60));
    px = 100;
    await new Promise((r) => setTimeout(r, 150));
    feed.stop();
    expect(feed.book.forReduce("NVDA", now, "hl-tradexyz")!.px).toBe(100);
  });
});
