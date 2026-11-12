// RC15 (r1-prices-02): one slow, throttled or hung source never stalls the others. Each source is ingested as soon
// as it answers, Chainlink runs on its own loop, every fetch has a timeout and every call a retry budget.
import { describe, expect, test } from "bun:test";
import { createPriceFeed, startPriceFeed } from "../../src/prices/feed";
import { makePacer } from "../../src/prices/http";
import { REC_MS } from "./fixtures";

const T = REC_MS;
const HL = () => Response.json([{ universe: [{ name: "xyz:NVDA" }] }, [{ markPx: "100" }]]);
/** A fetch that never answers; it rejects only when its AbortSignal fires (what a real hung socket does). */
const hang = (init?: RequestInit) => new Promise<Response>((_, rej) => {
  init?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
});
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("RC15 per-source isolation (r1-prices-02)", () => {
  test("RC15 HL is in the book and fresh while Chainlink is still hanging in the same round", async () => {
    let now = T;
    const f = createPriceFeed({ network: "mainnet", symbols: ["NVDA"], arcus: false, paceMs: 0, sleep: async () => {},
      fetch: (async (url: string, init?: RequestInit) => (String(url).includes("hyperliquid") ? HL() : hang(init))) as typeof fetch,
    }, () => now);
    const round = f.pollOnce();
    await settle();
    now += 1_000;
    expect(f.book.check("NVDA", now, "hl-tradexyz").ok).toBe(true);
    void round.catch(() => {});
    f.stop();
  });

  test("RC15 the HL loop keeps polling while Chainlink returns 429 forever", async () => {
    let now = T, hlCalls = 0;
    const feed = startPriceFeed({ network: "mainnet", symbols: ["NVDA"], arcus: false, paceMs: 0, pollMs: 10, chainlinkPollMs: 10,
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))),
      fetch: (async (url: string) => {
        if (String(url).includes("hyperliquid")) { hlCalls++; return HL(); }
        return new Response("slow down", { status: 429 });
      }) as typeof fetch,
    }, () => (now += 100));
    await new Promise((r) => setTimeout(r, 200));
    feed.stop();
    expect(hlCalls).toBeGreaterThanOrEqual(4);
    expect(feed.book.forNewRisk("NVDA", now, "hl-tradexyz")).not.toBeNull();
  });

  test("RC15 a hung fetch is aborted after timeoutMs, so its host is never blocked for good", async () => {
    const p = makePacer({ fetch: ((_u: string, init?: RequestInit) => hang(init)) as typeof fetch, timeoutMs: 20, maxTries: 1, sleep: async () => {} });
    const t0 = performance.now();
    await expect(p.call("https://rpc.example/x")).rejects.toThrow();
    expect(performance.now() - t0).toBeLessThan(1_000);
  });

  test("RC15 retries on 429 stop within the per-call budget (below maxAgeMs), not after about 91 s", async () => {
    let slept = 0;
    const p = makePacer({ fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch, sleep: async (ms) => { slept += ms; } });
    await expect(p.call("https://rpc.example/x")).rejects.toThrow();
    expect(slept).toBeLessThanOrEqual(20_000);
  });
});
