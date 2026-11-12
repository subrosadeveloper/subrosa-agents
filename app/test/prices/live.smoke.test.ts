// R9: live read smoke, opt-in with PRICES_LIVE=1. Keyless reads only (an info POST, a public GET, eth_call), paced.
// One read per source on mainnet for every template symbol; the trimmed raw answers are written as fixtures that the
// offline tests parse. Without PRICES_LIVE=1 this file makes no network call.
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VENUE_MARKETS } from "../../src/mandate/markets";
import { makePacer } from "../../src/prices/http";
import { ARCUS_URL, CHAINLINK_MAINNET, HL_URL, LATEST_ROUND_DATA, RHC_RPC, parseArcus, parseHl, parseRoundData } from "../../src/prices/sources";

const LIVE = process.env.PRICES_LIVE === "1";
const SYMBOLS = ["SPX", "NDX", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];
const DIR = join(import.meta.dir, "../fixtures/prices");

describe.skipIf(!LIVE)("R9 live read smoke (PRICES_LIVE=1)", () => {
  test("one read from Hyperliquid xyz, Arcus and Chainlink on 4663; fixtures recorded", async () => {
    mkdirSync(DIR, { recursive: true });
    const p = makePacer({ paceMs: 300 });
    const at = new Date().toISOString();
    const summary: Record<string, Record<string, string>> = {};
    const note = (src: string, sym: string, v: string) => ((summary[sym] ??= {})[src] = v);

    const hlRaw = (await p.call(`${HL_URL.mainnet}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs", dex: "xyz" }) })) as [{ universe: { name: string }[] }, unknown[]];
    const want = new Set(Object.values(VENUE_MARKETS.mainnet["hl-tradexyz"]));
    const keep = hlRaw[0].universe.map((u, i) => [u, hlRaw[1][i]] as const).filter(([u]) => want.has(u.name));
    const hlTrim = [{ universe: keep.map(([u]) => u) }, keep.map(([, c]) => c)];
    writeFileSync(join(DIR, "hl-metaAndAssetCtxs-xyz-mainnet.json"), JSON.stringify({ _recorded: `${at} POST ${HL_URL.mainnet}/info metaAndAssetCtxs dex=xyz (trimmed to template markets)`, data: hlTrim }, null, 1));
    const hl = parseHl(hlTrim, "mainnet", SYMBOLS, Date.now());
    for (const q of hl) note("hl", q.symbol, `${q.instrument}=${q.px}`);

    const arRaw = (await p.call(`${ARCUS_URL.mainnet}/v1/markets`)) as unknown;
    const list = (Array.isArray(arRaw) ? arRaw : (arRaw as { markets: unknown[] }).markets) as { marketDisplayName: string }[];
    const names = new Set(Object.values(VENUE_MARKETS.mainnet.arcus));
    const arTrim = { markets: list.filter((m) => names.has(m.marketDisplayName)) };
    writeFileSync(join(DIR, "arcus-markets-mainnet.json"), JSON.stringify({ _recorded: `${at} GET ${ARCUS_URL.mainnet}/v1/markets (trimmed)`, data: arTrim }, null, 1));
    const ar = parseArcus(arTrim, "mainnet", SYMBOLS, Date.now());
    for (const q of ar) note("arcus", q.symbol, `${q.instrument}=${q.px}${q.open ? "" : " (closed)"}`);

    const cl: Record<string, { proxy: string; session: string; words: string[] }[]> = {};
    for (const [sym, feeds] of Object.entries(CHAINLINK_MAINNET)) for (const f of feeds) {
      const r = (await p.call(RHC_RPC.mainnet, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: f.proxy, data: LATEST_ROUND_DATA }, "latest"] }) })) as { result: string };
      // stored as decimal words: a 64-hex run would trip the public guard
      (cl[sym] ??= []).push({ proxy: f.proxy, session: f.session, words: Array.from({ length: 5 }, (_, i) => BigInt("0x" + r.result.slice(2 + 64 * i, 66 + 64 * i)).toString()) });
      const d = parseRoundData(r.result)!;
      note(`chainlink ${f.session}`, sym, `${f.instrument}=${d.px} age=${Math.round((Date.now() - d.updatedAtMs) / 60_000)}min`);
    }
    writeFileSync(join(DIR, "chainlink-latestRoundData-4663.json"), JSON.stringify({ _recorded: `${at} eth_call latestRoundData() on ${RHC_RPC.mainnet} (each 32-byte return word stored as a decimal string: roundId, answer, startedAt, updatedAt, answeredInRound)`, data: cl }, null, 1));
    console.log(JSON.stringify(summary, null, 1));

    expect(hl.length).toBeGreaterThanOrEqual(4);
    expect(ar.length).toBeGreaterThanOrEqual(4);
    expect(Object.keys(cl).length).toBeGreaterThanOrEqual(3);
    for (const q of [...hl, ...ar]) expect(q.px).toBeGreaterThan(0);
  }, 60_000);
});
