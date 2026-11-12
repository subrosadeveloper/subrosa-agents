// The three free, keyless sources. Each reader is split into a fetch and a pure parse, so the offline tests run the
// same parse on recorded fixtures (R9). Assets are resolved by name on every read, never by a stored index.
import { regime } from "../../../sdk/src/calendar";
import { VENUE_MARKETS, type Network } from "../mandate/markets";
import type { Pacer } from "./http";
import type { ChainlinkFeed, Quote } from "./types";

export const HL_URL: Record<Network, string> = { mainnet: "https://api.hyperliquid.xyz", testnet: "https://api.hyperliquid-testnet.xyz" };
export const ARCUS_URL: Record<Network, string> = { mainnet: "https://api.arcus.xyz", testnet: "https://api.testnet.arcus.xyz" };
export const RHC_RPC: Record<Network, string> = { mainnet: "https://rpc.mainnet.chain.robinhood.com", testnet: "https://rpc.testnet.chain.robinhood.com" };

// Chainlink proxies on 4663, verified on chain 2026-11-11 (docs/research/venues.md section 1). None exist on testnet.
// SPX is priced through RHSPY (the SPY ETF); no Chainlink feed covers the Nasdaq 100 or QQQ, so NDX has none.
export const CHAINLINK_MAINNET: Record<string, ChainlinkFeed[]> = {
  SPX: [{ proxy: "0x319724394D3A0e3669269846abE664Cd621f9f6A", instrument: "SPY", session: "24/5" }],
  TSLA: [{ proxy: "0x4A1166a659A55625345e9515b32adECea5547C38", instrument: "TSLA", session: "24/5" },
    { proxy: "0x39eDf5ef54150A30d2C4F1b982FbB8f93050BC37", instrument: "TSLA", session: "24/7" }],
  AAPL: [{ proxy: "0x6B22A786bAa607d76728168703a39Ea9C99f2cD0", instrument: "AAPL", session: "24/5" }],
  NVDA: [{ proxy: "0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15", instrument: "NVDA", session: "24/5" },
    { proxy: "0x321A36e441DfBadA01Aa6f9884F14a344E133D1F", instrument: "NVDA", session: "24/7" }],
  AMZN: [{ proxy: "0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C", instrument: "AMZN", session: "24/5" }],
  MSFT: [{ proxy: "0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E", instrument: "MSFT", session: "24/5" }],
  GOOGL: [{ proxy: "0xF6f373a037c30F0e5010d854385cA89185AE638b", instrument: "GOOGL", session: "24/5" },
    { proxy: "0x53e040D2C8c9278cBc4b702328aC652068a0E063", instrument: "GOOGL", session: "24/7" }],
  META: [{ proxy: "0x7C38C00C30BEe9378381E7B6135d7283356D71b1", instrument: "META", session: "24/5" }],
};

// ---------- Hyperliquid HIP-3 (trade.xyz dex) ----------
/** `metaAndAssetCtxs` with `dex`: universe[i] pairs with ctxs[i]. Perp markPx (never the stale spot markPx). */
export function parseHl(raw: unknown, net: Network, symbols: string[], tsMs: number): Quote[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const uni = (raw[0] as { universe?: { name: string; isDelisted?: boolean }[] })?.universe ?? [];
  const ctxs = raw[1] as { markPx?: string; oraclePx?: string }[];
  const map = VENUE_MARKETS[net]["hl-tradexyz"];
  const out: Quote[] = [];
  for (const symbol of symbols) {
    const coin = map[symbol];
    if (!coin) continue;
    const i = uni.findIndex((u) => u.name === coin && !u.isDelisted);
    if (i < 0 || !ctxs?.[i]) continue;
    const px = Number(ctxs[i].markPx ?? ctxs[i].oraclePx);
    out.push({ symbol, px, tsMs, source: "hl", instrument: coin.split(":")[1], open: true });
  }
  return out;
}
export async function readHl(p: Pacer, url: string, dex: string, net: Network, symbols: string[], clock: () => number): Promise<Quote[]> {
  const raw = await p.call(`${url}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs", dex }) });
  return parseHl(raw, net, symbols, clock());
}

// ---------- Arcus public markets (Pyth-priced oracle) ----------
interface ArcusMarket { marketDisplayName: string; status: string; oraclePrice: string; isOutsideRth?: boolean }
export function parseArcus(raw: unknown, net: Network, symbols: string[], tsMs: number): Quote[] {
  const list = (Array.isArray(raw) ? raw : (raw as { markets?: ArcusMarket[] })?.markets ?? []) as ArcusMarket[];
  const map = VENUE_MARKETS[net].arcus;
  const out: Quote[] = [];
  for (const symbol of symbols) {
    const name = map[symbol];
    const m = name ? list.find((x) => x.marketDisplayName === name) : undefined;
    if (!m) continue;
    out.push({ symbol, px: Number(m.oraclePrice), tsMs, source: "arcus", instrument: name!.replace(/-USD$/, ""),
      open: m.status === "ONLINE" && m.isOutsideRth !== true });
  }
  return out;
}
export async function readArcus(p: Pacer, url: string, net: Network, symbols: string[], clock: () => number): Promise<Quote[]> {
  return parseArcus(await p.call(`${url}/v1/markets`), net, symbols, clock());
}

// ---------- Chainlink proxies on Robinhood Chain ----------
export const LATEST_ROUND_DATA = "0xfeaf968c";
/** Is the stock market in a session the 24/5 feeds update in (weekdays incl. extended and overnight hours)? */
export const equitySessionOpen = (nowMs: number): boolean => { const r = regime(nowMs); return r !== "weekend" && r !== "holiday"; };

/** Decodes latestRoundData() -> (roundId, answer int256, startedAt, updatedAt, answeredInRound); 8 decimals. */
export function parseRoundData(hex: string): { px: number; updatedAtMs: number } | null {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length < 64 * 5) return null;
  const word = (i: number) => BigInt("0x" + h.slice(64 * i, 64 * (i + 1)));
  let answer = word(1);
  if (answer >= 1n << 255n) answer -= 1n << 256n;
  return { px: Number(answer) / 1e8, updatedAtMs: Number(word(3)) * 1000 };
}

/** The feed to read now: the 24/5 one while its market is open, the 24/7 one (if any) while it is closed. Either way
 *  a closed-market quote is marked not open, so it serves reduce-only sizing and never new risk. */
export function chainlinkPick(feeds: ChainlinkFeed[], nowMs: number): { feed: ChainlinkFeed; open: boolean } | null {
  const open = equitySessionOpen(nowMs);
  const f = open ? feeds.find((x) => x.session === "24/5") : (feeds.find((x) => x.session === "24/7") ?? feeds.find((x) => x.session === "24/5"));
  return f ? { feed: f, open } : null;
}

export async function readChainlink(p: Pacer, rpc: string, feeds: Record<string, ChainlinkFeed[]>, symbols: string[], clock: () => number): Promise<Quote[]> {
  const out: Quote[] = [];
  for (const symbol of symbols) {
    const pick = chainlinkPick(feeds[symbol] ?? [], clock());
    if (!pick) continue;
    const body = { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: pick.feed.proxy, data: LATEST_ROUND_DATA }, "latest"] };
    try {
      const r = (await p.call(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })) as { result?: string };
      const d = r.result ? parseRoundData(r.result) : null;
      if (d) out.push({ symbol, px: d.px, tsMs: d.updatedAtMs, source: "chainlink", instrument: pick.feed.instrument, open: pick.open });
    } catch { /* one feed failing leaves the others */ }
  }
  return out;
}
