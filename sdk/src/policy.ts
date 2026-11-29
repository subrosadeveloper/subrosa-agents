// "The agent proposes, code disposes." The model inside the enclave can suggest anything; this deterministic
// gate decides what is sent to a venue. Same inputs -> same answer, so a statement can be re-checked later.
import { regime as regimeAt, type Regime } from "./calendar";

export type Side = "long" | "short";
/** W1 venues are Hyperliquid perps, read and traded from the enclave through the Hyperliquid API (D46): core perps
 *  (main dex), trade.xyz HIP-3 (dex "xyz") and Markets by Kinetiq HIP-3 (dex "mkts"). "elysium-spot" is the W2 spot
 *  path through the owner's vault: named here so a mandate can be refused for it, never traded in W1. */
export type VenueId = "hl-core" | "hl-tradexyz" | "hl-kinetiq" | "elysium-spot";
export type HlVenue = Exclude<VenueId, "elysium-spot">;
export const HL_VENUES: readonly HlVenue[] = ["hl-core", "hl-tradexyz", "hl-kinetiq"];
/** The Hyperliquid perp dex each HL venue trades ("" = the core perp dex). Checked live 2026-11-27 (perpDexs). */
export const HL_VENUE_DEX: Readonly<Record<HlVenue, string>> = { "hl-core": "", "hl-tradexyz": "xyz", "hl-kinetiq": "mkts" };
/** W2 venues: parsed and named, refused until enabled (D46). */
export const W2_VENUES: readonly VenueId[] = ["elysium-spot"];

/** Where an intent trades, resolved from the listings before the gate: the network, the Hyperliquid asset id the order
 *  signs, and for a HIP-3 market the dex deployer. The allow-list speaks these ids (Backend §5.2: HyperCore markets by
 *  asset id, HIP-3 deployers by their on-chain deployer id). */
export type HlNetwork = "mainnet" | "testnet";
export interface Route { network: HlNetwork; assetId: number; deployer?: string }
export interface AllowList { coreAssetIds: number[]; hip3Deployers: string[] }

export interface RegimeLimits { maxLeverage: number; sizeMult: number; allowNewRisk: boolean }

export interface PolicyConfig {
  regimes: Record<Regime, RegimeLimits>;
  venues: VenueId[];
  markets: string[]; //            HIP-3 canonical symbols, e.g. "NVDA", "SPX", "XAU"
  allow: Record<HlNetwork, AllowList>; // HyperCore asset ids and HIP-3 deployer ids, per network
  minOrderUsd: number;
  maxOrderUsd: number;
  maxGrossUsd: number; //          sum |notional| across the book
  maxMarketUsd: number; //         per-market |notional|
  dayCapUsd: number; //            new risk per rolling day (3-hour buckets, the last 24 to 27 hours, like the vault)
  minLiqBufferPct: number; //      distance to liquidation, as a fraction of entry (0.25 = 25%)
  drawdownKillPct: number; //      stop new risk below this fraction off peak equity
  maxOpenPositions: number;
}

export interface Intent {
  venue: VenueId;
  market: string;
  side: Side;
  notionalUsd: number;
  leverage: number;
  reduceOnly: boolean;
  maintMarginFrac: number; //      venue maintenance margin fraction for this market
  /** Required on hl-core (no asset id, no trade); on a HIP-3 venue it adds the deployer check. */
  route?: Route;
}

export interface BookState {
  equityUsd: number;
  peakEquityUsd: number;
  dayUsedUsd: number;
  /** Signed notional (USD) per position, keyed `${venue}|${market}` (posKey). A bare `market` key is a position on an
   *  unnamed venue (legacy callers); the runner always keys by venue, so positions on two venues are never netted. */
  positions: Record<string, number>;
  /** False when some venue's equity could not be read this tick (or its key lapsed while holding a position): equity
   *  is unknown, so new risk is refused (fail closed). Reduce-only is never affected. Absent = known (legacy callers). */
  equityKnown?: boolean;
}

export const posKey = (venue: string, market: string): string => `${venue}|${market}`;
/** Held on the intent's own venue: the venue-keyed entry, else a legacy bare-market entry. */
export const heldOn = (p: Record<string, number>, venue: string, market: string): number => p[posKey(venue, market)] ?? p[market] ?? 0;
/** |notional| on `market` summed over every venue (never netted across venues). */
export const marketGross = (p: Record<string, number>, market: string): number =>
  Object.entries(p).reduce((a, [k, u]) => a + (k === market || k.endsWith(`|${market}`) ? Math.abs(u) : 0), 0);

const HIP3_BASE = 100_000;
/** Allow-list check by id: null = allowed, else the reject reason. hl-core: the route's asset id must be a core id on the
 *  allow-list. HIP-3: the canonical symbol must be allowed, and a given route must carry an allowed deployer and a HIP-3
 *  asset id. Fails closed on a missing or malformed route. */
export function listingRejection(c: PolicyConfig, venue: VenueId, market: string, route?: Route): string | null {
  const allow = route ? c.allow?.[route.network] : undefined;
  if (route && !allow) return "market_not_allowed";
  if (venue === "hl-core") {
    if (!route || !allow || !Number.isInteger(route.assetId) || route.assetId < 0 || route.assetId >= HIP3_BASE || route.deployer !== undefined) return "market_not_allowed";
    return allow.coreAssetIds.includes(route.assetId) ? null : "market_not_allowed";
  }
  if (!c.markets.includes(market)) return "market_not_allowed";
  if (route) {
    if (!Number.isInteger(route.assetId) || route.assetId < HIP3_BASE) return "market_not_allowed";
    if (!route.deployer || !allow!.hip3Deployers.includes(route.deployer.toLowerCase())) return "deployer_not_allowed";
  }
  return null;
}

export interface Decision {
  action: "allow" | "clip" | "reject";
  notionalUsd: number;
  leverage: number;
  regime: Regime;
  reasons: string[];
}

const gross = (p: Record<string, number>) => Object.values(p).reduce((a, b) => a + Math.abs(b), 0);

/** Highest leverage whose isolated liquidation distance (1/L - mmf) still clears the buffer. */
export function maxLeverageForBuffer(minBuffer: number, mmf: number): number {
  return 1 / (minBuffer + mmf);
}

export function dispose(i: Intent, s: BookState, c: PolicyConfig, nowMs: number): Decision {
  const reg = regimeAt(nowMs);
  const reasons: string[] = [];
  const reject = (why: string): Decision => ({ action: "reject", notionalUsd: 0, leverage: 0, regime: reg, reasons: [...reasons, why] });

  if (!c.venues.includes(i.venue)) return reject("venue_not_allowed");
  const listing = listingRejection(c, i.venue, i.market, i.route);
  if (listing) return reject(listing);
  if (!(i.notionalUsd > 0) || !(i.leverage >= 1)) return reject("bad_intent");

  // Exits are never gated: reduce-only orders pass in every regime, even with the kill switch on,
  // capped only at the position actually held.
  const held = heldOn(s.positions, i.venue, i.market);
  if (i.reduceOnly) {
    const reducing = (held > 0 && i.side === "short") || (held < 0 && i.side === "long");
    if (!reducing) return reject("reduce_only_wrong_side");
    const n = Math.min(i.notionalUsd, Math.abs(held));
    return { action: n < i.notionalUsd ? "clip" : "allow", notionalUsd: n, leverage: i.leverage, regime: reg, reasons: n < i.notionalUsd ? ["clipped_to_position"] : [] };
  }

  const lim = c.regimes[reg];
  if (!lim.allowNewRisk) return reject(`no_new_risk_${reg}`);
  if (s.equityKnown === false) return reject("equity_unknown");
  if (s.peakEquityUsd > 0 && (s.peakEquityUsd - s.equityUsd) / s.peakEquityUsd >= c.drawdownKillPct) return reject("drawdown_kill");
  const opening = held === 0;
  if (opening && Object.values(s.positions).filter((x) => x !== 0).length >= c.maxOpenPositions) return reject("max_positions");

  let lev = Math.min(i.leverage, lim.maxLeverage, maxLeverageForBuffer(c.minLiqBufferPct, i.maintMarginFrac));
  if (lev < i.leverage) reasons.push("leverage_clipped");
  if (lev < 1) return reject("buffer_unreachable");

  const signed = i.side === "long" ? 1 : -1;
  const elsewhere = marketGross(s.positions, i.market) - Math.abs(held); // the same market on other venues
  const caps = [
    i.notionalUsd,
    c.maxOrderUsd * lim.sizeMult,
    c.dayCapUsd - s.dayUsedUsd,
    c.maxGrossUsd - gross(s.positions),
    c.maxMarketUsd - Math.abs(held) - elsewhere, // conservative: treat any add as increasing exposure
    s.equityUsd * lev, //              margin actually available
  ];
  // flipping through zero: the part that closes the existing position is not new risk
  if (held !== 0 && Math.sign(held) !== signed) caps[4] = c.maxMarketUsd + Math.abs(held) - elsewhere;
  const n = Math.floor(Math.max(0, Math.min(...caps)) * 100) / 100;
  if (n < c.minOrderUsd) return reject("below_min_after_caps");
  if (n < i.notionalUsd) reasons.push("size_clipped");
  return { action: reasons.length ? "clip" : "allow", notionalUsd: n, leverage: Math.round(lev * 100) / 100, regime: reg, reasons };
}
