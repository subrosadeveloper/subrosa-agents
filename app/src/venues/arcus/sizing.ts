// USD → integer quantums / ticks from GET /v1/markets (R9). Exact decimal arithmetic in bigint; sizes round DOWN.
// The signed `p` always divides by the market's top-level tickSize; tick tiers only constrain accepted prices.
export interface ArcusMarket {
  marketId: number; marketDisplayName: string; status: string; tickSize: string; stepSize: string;
  tickTiers?: Array<{ upToPrice?: string; tick: string }>; minOrderNotional?: string; maxOrderSize?: string;
  markPrice?: string; oraclePrice?: string; isOutsideRth?: boolean;
}

export interface Dec { n: bigint; s: number } // value = n / 10^s

export function parseDec(x: string | number): Dec {
  const str = typeof x === "number" ? numToStr(x) : x.trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(str);
  if (!m) throw new Error(`bad decimal ${str}`);
  const frac = m[2] ?? "";
  return { n: BigInt(m[1] + frac), s: frac.length };
}

function numToStr(x: number): string {
  if (!Number.isFinite(x) || x < 0) throw new Error(`bad number ${x}`);
  const s = x.toString();
  if (!s.includes("e")) return s;
  return x.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatUnits(units: bigint, unit: string): string {
  const u = parseDec(unit);
  const v = units * u.n;
  if (u.s === 0) return v.toString();
  const str = v.toString().padStart(u.s + 1, "0");
  const out = `${str.slice(0, -u.s)}.${str.slice(-u.s)}`.replace(/0+$/, "").replace(/\.$/, "");
  return out;
}

const p10 = (k: number) => 10n ** BigInt(k);

/** quantity in step quantums: floor(usd / px / step). 0 means the order is too small (`size_zero`). */
export function usdToQuantums(usd: number, px: string | number, stepSize: string): bigint {
  if (!(usd > 0)) return 0n;
  const U = parseDec(Math.floor(usd * 1e6) / 1e6);
  const P = parseDec(px); const S = parseDec(stepSize);
  if (P.n === 0n || S.n === 0n) throw new Error("price and step must be positive");
  // q = (U.n/10^U.s) / (P.n/10^P.s) / (S.n/10^S.s)
  return (U.n * p10(P.s) * p10(S.s)) / (P.n * S.n * p10(U.s));
}

/** Tick that constrains `px` under the market's tick tiers (top-level tickSize if none). */
export function tierTick(m: Pick<ArcusMarket, "tickSize" | "tickTiers">, px: number): string {
  for (const t of m.tickTiers ?? []) if (t.upToPrice === undefined || px <= Number(t.upToPrice)) return t.tick;
  return m.tickSize;
}

/** Price → integer ticks of the top-level tickSize, snapped to the tier tick: buys round down, sells round up. */
export function priceToTicks(m: Pick<ArcusMarket, "tickSize" | "tickTiers">, px: number, side: "buy" | "sell"): bigint {
  const tier = parseDec(tierTick(m, px)); const base = parseDec(m.tickSize); const P = parseDec(px);
  const scale = Math.max(tier.s, base.s, P.s);
  const up = (d: Dec) => d.n * p10(scale - d.s);
  const pv = up(P), tv = up(tier), bv = up(base);
  let snapped = (pv / tv) * tv;
  if (side === "sell" && snapped < pv) snapped += tv;
  if (snapped % bv !== 0n) throw new Error("tier tick is not a multiple of tickSize");
  return snapped / bv;
}
