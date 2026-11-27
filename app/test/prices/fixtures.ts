// Recorded R9 answers (test/fixtures/prices) served by a fake fetch; counts calls so a test can prove "no fetch".
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "../fixtures/prices");
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")).data;

export const FIX = { hl: load("hl-metaAndAssetCtxs-xyz-mainnet.json") as unknown };
/** Recording time of the fixture (2026-11-12 02:25 UTC, Wednesday 21:25 ET: equity overnight session). */
export const REC_MS = Date.UTC(2026, 10, 12, 2, 25, 16);
export const SYMBOLS = ["SPX", "NDX", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];

export function fixtureFetch(): { fetch: typeof fetch; calls: () => number } {
  let n = 0;
  const f = (async (url: string | URL | Request) => {
    n++;
    if (String(url).includes("hyperliquid")) return Response.json(FIX.hl);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetch: f, calls: () => n };
}
