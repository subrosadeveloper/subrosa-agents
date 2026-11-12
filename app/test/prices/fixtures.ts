// Recorded R9 answers (test/fixtures/prices) served by a fake fetch; counts calls so a test can prove "no fetch".
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "../fixtures/prices");
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")).data;

export const FIX = {
  hl: load("hl-metaAndAssetCtxs-xyz-mainnet.json") as unknown,
  arcus: load("arcus-markets-mainnet.json") as unknown,
  chainlink: load("chainlink-latestRoundData-4663.json") as Record<string, { proxy: string; session: string; words: string[] }[]>,
};
/** Recording time of the fixtures (2026-11-12 02:25 UTC, Wednesday 21:25 ET: equity overnight session, Arcus outside RTH). */
export const REC_MS = Date.UTC(2026, 10, 12, 2, 25, 16);
export const SYMBOLS = ["SPX", "NDX", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];

/** Back to the eth_call return data (the fixture keeps decimal words so no 64-hex run sits in the repo). */
export const encodeWords = (w: string[]): string => "0x" + w.map((x) => BigInt(x).toString(16).padStart(64, "0")).join("");

export function fixtureFetch(): { fetch: typeof fetch; calls: () => number } {
  let n = 0;
  const byProxy = new Map<string, string>();
  for (const rows of Object.values(FIX.chainlink)) for (const r of rows) byProxy.set(r.proxy.toLowerCase(), encodeWords(r.words));
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    n++;
    const u = String(url);
    if (u.includes("hyperliquid")) return Response.json(FIX.hl);
    if (u.includes("arcus")) return Response.json(FIX.arcus);
    if (u.includes("robinhood")) {
      const body = JSON.parse(String(init?.body));
      return Response.json({ jsonrpc: "2.0", id: body.id, result: byProxy.get(String(body.params[0].to).toLowerCase()) ?? "0x" });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetch: f, calls: () => n };
}
