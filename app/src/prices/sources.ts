// The free, keyless source: the Hyperliquid info API (HIP-3 trade.xyz dex). The reader is split into a fetch and a pure
// parse, so the offline tests run the same parse on recorded fixtures (R9). Assets are resolved by name on every read,
// never by a stored index. Elysium has no oracle contract today (no Pyth, no Chainlink, no HyperCore precompile, D45).
import { VENUE_MARKETS, type Network } from "../mandate/markets";
import type { Pacer } from "./http";
import type { Quote } from "./types";

export const HL_URL: Record<Network, string> = { mainnet: "https://api.hyperliquid.xyz", testnet: "https://api.hyperliquid-testnet.xyz" };

// ---------- Hyperliquid HIP-3 (trade.xyz dex) ----------
/** `metaAndAssetCtxs` with `dex`: universe[i] pairs with ctxs[i]. Perp markPx (never the stale spot markPx). */
export function parseHl(raw: unknown, net: Network, symbols: string[], tsMs: number): Quote[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const uni = (raw[0] as { universe?: { name: string; isDelisted?: boolean }[] })?.universe ?? [];
  const ctxs = raw[1] as { markPx?: string; oraclePx?: string; midPx?: string | null; impactPxs?: unknown }[];
  const map = VENUE_MARKETS[net]["hl-tradexyz"];
  const out: Quote[] = [];
  for (const symbol of symbols) {
    const coin = map[symbol];
    if (!coin) continue;
    const i = uni.findIndex((u) => u.name === coin && !u.isDelisted);
    if (i < 0 || !ctxs?.[i]) continue; // delisted or missing: no quote, so no new risk on it
    const px = Number(ctxs[i].markPx ?? ctxs[i].oraclePx);
    // P-H-03: a deployer can halt a HIP-3 market. The answer has no halt flag; a halted (or delisted) market has no
    // book: midPx and impactPxs are null and markPx stays frozen (checked live 2026-11-27 on xyz and km delisted
    // markets). A listed market with no book is read as halted: closed for new risk, and closes on it wait.
    // Both fields must be present and null (a live answer always carries them).
    const c = ctxs[i];
    const halted = "midPx" in c && c.midPx === null && "impactPxs" in c && c.impactPxs === null;
    out.push({ symbol, px, tsMs, source: "hl", instrument: coin.split(":")[1], open: !halted, ...(halted ? { halted: true } : {}) });
  }
  return out;
}
// ---------- Hyperliquid core perps (row 67) ----------
/** Core-dex `metaAndAssetCtxs` (no `dex` field). Symbols are canonical core symbols ("core:BTC", or "XAU" for PAXG), mapped
 *  through VENUE_MARKETS hl-core; the coin is resolved by name on every read. Same halted rule as HIP-3: a listed market
 *  with null midPx and impactPxs has no book. Source "hl-core", so a core order is priced only by a core quote (R3). */
export function parseHlCore(raw: unknown, net: Network, symbols: string[], tsMs: number): Quote[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const uni = (raw[0] as { universe?: { name: string; isDelisted?: boolean }[] })?.universe ?? [];
  const ctxs = raw[1] as { markPx?: string; oraclePx?: string; midPx?: string | null; impactPxs?: unknown }[];
  const map = VENUE_MARKETS[net]["hl-core"];
  const out: Quote[] = [];
  for (const symbol of symbols) {
    const coin = map[symbol];
    if (!coin) continue;
    const i = uni.findIndex((u) => u.name === coin && !u.isDelisted);
    if (i < 0 || !ctxs?.[i]) continue;
    const c = ctxs[i];
    const px = Number(c.markPx ?? c.oraclePx);
    const halted = "midPx" in c && c.midPx === null && "impactPxs" in c && c.impactPxs === null;
    out.push({ symbol, px, tsMs, source: "hl-core", instrument: `core:${coin}`, open: !halted, ...(halted ? { halted: true } : {}) });
  }
  return out;
}
export async function readHlCore(p: Pacer, url: string, net: Network, symbols: string[], clock: () => number): Promise<Quote[]> {
  const raw = await p.call(`${url}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs" }) });
  return parseHlCore(raw, net, symbols, clock());
}
export async function readHl(p: Pacer, url: string, dex: string, net: Network, symbols: string[], clock: () => number): Promise<Quote[]> {
  const raw = await p.call(`${url}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs", dex }) });
  return parseHl(raw, net, symbols, clock());
}
