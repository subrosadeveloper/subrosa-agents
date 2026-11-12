// USD → size and price ticks (R6). Perps: size has szDecimals decimals (rounded DOWN so a slice never exceeds its
// USD budget); price has at most 5 significant figures and at most 6 - szDecimals decimals; integer prices are
// always valid. Wire format follows the Python SDK `float_to_wire`.
export const PERP_MAX_DECIMALS = 6;

/** maxDecimals: format with exactly that many decimals first (sizes/prices already on their tick), so a large
 *  value whose nearest double prints as ...99999 at 8 places still goes out on the tick. */
export function floatToWire(x: number, maxDecimals = 8): string {
  if (!Number.isFinite(x)) throw new Error("not finite");
  const fixed = x.toFixed(Math.min(8, Math.max(0, maxDecimals)));
  if (Math.abs(Number(fixed) - x) >= 1e-12) throw new Error(`floatToWire causes rounding: ${x}`);
  let s = fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
  if (s === "-0") s = "0";
  return s;
}

/** Size in units for a USD amount at a price, rounded down to szDecimals. 0 means "too small". */
export function usdToSize(usd: number, px: number, szDecimals: number): number {
  if (!(usd > 0) || !(px > 0) || !Number.isFinite(usd) || !Number.isFinite(px)) return 0;
  const scale = 10 ** szDecimals;
  // tiny relative epsilon so 0.3/0.1-style float noise does not drop a whole lot
  const units = Math.floor((usd / px) * scale * (1 + 1e-12));
  const sz = units / scale;
  return Number(sz.toFixed(szDecimals));
}

/** Rounds a price to HL ticks: 5 significant figures, max (6 - szDecimals) decimals; integers pass unchanged. */
export function roundPx(px: number, szDecimals: number): number {
  if (!(px > 0) || !Number.isFinite(px)) throw new Error("bad price");
  if (Number.isInteger(px)) return px;
  const decimals = Math.max(0, PERP_MAX_DECIMALS - szDecimals);
  const sig5 = Number(px.toPrecision(5));
  const out = Number(sig5.toFixed(decimals));
  return out > 0 ? out : Number((10 ** -decimals).toFixed(decimals));
}

export function sigFigs(s: string): number {
  const digits = s.replace("-", "").replace(".", "").replace(/^0+/, "");
  return s.includes(".") ? digits.length : digits.replace(/0+$/, "").length;
}
