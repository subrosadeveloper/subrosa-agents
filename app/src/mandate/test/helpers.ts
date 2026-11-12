import { nyTime } from "../../../../sdk/src/calendar";
import type { MarketView } from "../rules";

/** Epoch ms for a New York wall-clock time (DST-correct: tries both US offsets and keeps the one that round-trips). */
export function et(date: string, hh: number, mm = 0): number {
  const [y, m, d] = date.split("-").map(Number);
  for (const off of [4, 5]) {
    const ms = Date.UTC(y, m - 1, d, hh + off, mm);
    const t = nyTime(ms);
    if (t.date === date && t.minutes === hh * 60 + mm) return ms;
  }
  throw new Error(`no such New York time ${date} ${hh}:${mm}`);
}

export function view(nowMs: number, over: Partial<MarketView> = {}): MarketView {
  return { nowMs, prices: {}, highs20d: {}, stockExposureUsd: {}, positions: {}, weekSpentUsd: 0, ...over };
}

export const MIN = 60_000;
export const HOUR = 60 * MIN;
