// Demo-only stand-ins for the two outside reads the videos need, on one local port:
//   POST /hl/info                     Hyperliquid info, an empty account: perpDexs lists only the main dex, spot has no
//                                     balances, clearinghouseState (any dex) has no positions and no balance
//   GET  /statements/v1/epochs/latest the newest statement day written by the clip spec (VIDEO_STATE_DIR/bundle-*.json)
//   GET  /statements/v1/epochs/:n/bundle
// The statement bundle itself is real: sealed to the demo account's statement key, its Merkle root posted on the fork's
// ReceiptBoard, and the page checks the proof against that on-chain root.
//   bun app/scripts/videos/stubs.ts <port> <stateDir>
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [portS, dir] = process.argv.slice(2);
if (!portS || !dir) { console.error("usage: stubs.ts <port> <stateDir>"); process.exit(1); }
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,OPTIONS" };
const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { ...CORS, "content-type": "application/json" } });
const epochs = () => (existsSync(dir) ? readdirSync(dir) : []).map((f) => /^bundle-(\d+)\.json$/.exec(f)?.[1]).filter(Boolean).map(Number).sort((a, b) => b - a);

const server = Bun.serve({
  port: Number(portS), hostname: "127.0.0.1",
  async fetch(req) {
    const u = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (u.pathname === "/hl/info") {
      const ask = (await req.json().catch(() => ({}))) as { type?: string };
      if (ask.type === "perpDexs") return json([null]);
      if (ask.type === "spotClearinghouseState") return json({ balances: [] });
      if (ask.type === "meta") return json({ universe: [], collateralToken: 0 });
    }
    if (u.pathname === "/hl/info") return json({ marginSummary: { accountValue: "0.0", totalNtlPos: "0.0", totalRawUsd: "0.0", totalMarginUsed: "0.0" }, crossMarginSummary: { accountValue: "0.0", totalNtlPos: "0.0", totalRawUsd: "0.0", totalMarginUsed: "0.0" }, withdrawable: "0.0", assetPositions: [], time: Date.now() });
    if (u.pathname === "/hl/exchange") return json({ status: "err", response: "demo: no venue" }, 400);
    if (u.pathname === "/statements/v1/epochs/latest") { const e = epochs()[0]; return json({ epoch: e ?? null }); }
    const m = /^\/statements\/v1\/epochs\/(\d+)\/bundle$/.exec(u.pathname);
    if (m) { const f = join(dir, `bundle-${Number(m[1])}.json`); return existsSync(f) ? new Response(readFileSync(f), { headers: { ...CORS, "content-type": "application/json" } }) : json({ error: "none" }, 404); }
    return json({ error: "not found" }, 404);
  },
});
console.error(`demo stubs on :${server.port}`);
