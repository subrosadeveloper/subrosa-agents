// "The agent proposes, code disposes." The model inside the enclave can suggest anything; this deterministic
// gate decides what is sent to a venue. Same inputs -> same answer, so a statement can be re-checked later.
import { regime as regimeAt, type Regime } from "./calendar";

export type Side = "long" | "short";
export type VenueId = "hl-tradexyz" | "lighter-rh" | "arcus" | "rhc-spot";

export interface RegimeLimits { maxLeverage: number; sizeMult: number; allowNewRisk: boolean }

export interface PolicyConfig {
  regimes: Record<Regime, RegimeLimits>;
  venues: VenueId[];
  markets: string[]; //            allow-list, e.g. "NVDA", "SPX", "XAU"
  minOrderUsd: number;
  maxOrderUsd: number;
  maxGrossUsd: number; //          sum |notional| across the book
  maxMarketUsd: number; //         per-market |notional|
  dayCapUsd: number; //            new risk per UTC day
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
}

export interface BookState {
  equityUsd: number;
  peakEquityUsd: number;
  dayUsedUsd: number;
  positions: Record<string, number>; // market -> signed notional (USD)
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
  if (!c.markets.includes(i.market)) return reject("market_not_allowed");
  if (!(i.notionalUsd > 0) || !(i.leverage >= 1)) return reject("bad_intent");

  // Exits are never gated: reduce-only orders pass in every regime, even with the kill switch on,
  // capped only at the position actually held.
  const held = s.positions[i.market] ?? 0;
  if (i.reduceOnly) {
    const reducing = (held > 0 && i.side === "short") || (held < 0 && i.side === "long");
    if (!reducing) return reject("reduce_only_wrong_side");
    const n = Math.min(i.notionalUsd, Math.abs(held));
    return { action: n < i.notionalUsd ? "clip" : "allow", notionalUsd: n, leverage: i.leverage, regime: reg, reasons: n < i.notionalUsd ? ["clipped_to_position"] : [] };
  }

  const lim = c.regimes[reg];
  if (!lim.allowNewRisk) return reject(`no_new_risk_${reg}`);
  if (s.peakEquityUsd > 0 && (s.peakEquityUsd - s.equityUsd) / s.peakEquityUsd >= c.drawdownKillPct) return reject("drawdown_kill");
  const opening = held === 0;
  if (opening && Object.values(s.positions).filter((x) => x !== 0).length >= c.maxOpenPositions) return reject("max_positions");

  let lev = Math.min(i.leverage, lim.maxLeverage, maxLeverageForBuffer(c.minLiqBufferPct, i.maintMarginFrac));
  if (lev < i.leverage) reasons.push("leverage_clipped");
  if (lev < 1) return reject("buffer_unreachable");

  const signed = i.side === "long" ? 1 : -1;
  const caps = [
    i.notionalUsd,
    c.maxOrderUsd * lim.sizeMult,
    c.dayCapUsd - s.dayUsedUsd,
    c.maxGrossUsd - gross(s.positions),
    c.maxMarketUsd - Math.abs(held), // conservative: treat any add as increasing exposure
    s.equityUsd * lev, //              margin actually available
  ];
  // flipping through zero: the part that closes the existing position is not new risk
  if (held !== 0 && Math.sign(held) !== signed) caps[4] = c.maxMarketUsd + Math.abs(held);
  const n = Math.floor(Math.max(0, Math.min(...caps)) * 100) / 100;
  if (n < c.minOrderUsd) return reject("below_min_after_caps");
  if (n < i.notionalUsd) reasons.push("size_clipped");
  return { action: reasons.length ? "clip" : "allow", notionalUsd: n, leverage: Math.round(lev * 100) / 100, regime: reg, reasons };
}
