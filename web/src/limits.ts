import { brand } from "./sdk";

export const MIN_ORDER_USD = brand.policy.minOrderUsd; // 10
export const MAX_ORDER_USD = brand.policy.maxOrderUsd; // 2,500 (D7)
export const MAX_GROSS_USD = brand.policy.maxGrossUsd; // 25,000 (D7)
export const MAX_DAY_USD = brand.policy.dayCapUsd; // 10,000 per day (Backend §5)

export function checkLimit(name: "order" | "gross" | "day", raw: string): string | null {
  const v = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(v)) return "Enter a number.";
  if (v < MIN_ORDER_USD) return `The minimum is ${MIN_ORDER_USD} USDC.`;
  if (name === "day" && v > MAX_DAY_USD) return `The daily limit cannot exceed ${MAX_DAY_USD.toLocaleString("en-US")} USDC.`;
  const max = name === "order" ? MAX_ORDER_USD : MAX_GROSS_USD;
  if (v > max) return `The launch cap is ${max.toLocaleString("en-US")} USDC.`;
  return null;
}
/** The vault refuses a policy whose per-trade limit is above its day cap (AgentVault setPolicy). */
export function checkDay(day: string, order: string): string | null {
  return checkLimit("day", day) ?? (Number(order) > Number(day) ? "The per-trade limit cannot exceed the daily limit." : null);
}

// Template parameter bounds mirror the mandate parser (todo 10).
export const BOUNDS = {
  hedgeRatio: [0.25, 1] as const,
  dropPct: [3, 50] as const,
  dipPct: [2, 30] as const,
};
export function checkRange(raw: string, [lo, hi]: readonly [number, number]): string | null {
  const v = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(v)) return "Enter a number.";
  if (v < lo || v > hi) return `Use a value from ${lo} to ${hi}.`;
  return null;
}
