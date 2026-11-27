// Gas runway: how many days the hot wallet lasts at the recent pace. Gas on Elysium is native HYPE (18 decimals).
// relayer_runway_days = balance / (median gas cost of the last 50 mined txs x txs per day over the last 7 days).
import { formatEther } from "viem";

export const RUNWAY_LOW_DAYS = 7;
export const RUNWAY_SAMPLE = 50;
export const RUNWAY_WINDOW_MS = 7 * 86_400_000;

export function median(xs: bigint[]): bigint {
  if (!xs.length) return 0n;
  const s = [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2n;
}

/** 0 when the wallet is empty; +Infinity when there is no spend history yet (nothing to divide by). */
export function runwayDays(balanceWei: bigint, recentGasWei: bigint[], txPerDay: number): number {
  if (balanceWei <= 0n) return 0;
  const med = median(recentGasWei.slice(-RUNWAY_SAMPLE));
  if (med <= 0n || !(txPerDay > 0)) return Infinity;
  // fixed-point: perDay in wei with 6 decimals of tx/day precision
  const perDay = (med * BigInt(Math.round(txPerDay * 1e6))) / 1_000_000n;
  if (perDay <= 0n) return Infinity;
  return Number((balanceWei * 1000n) / perDay) / 1000;
}

export interface Mined { ts: number; costWei: bigint }
export function runwayFrom(balanceWei: bigint, mined: Mined[], nowMs: number): { days: number; txPerDay: number; low: boolean } {
  const recent = mined.slice(-RUNWAY_SAMPLE).map((m) => m.costWei);
  const txPerDay = mined.filter((m) => nowMs - m.ts <= RUNWAY_WINDOW_MS).length / 7;
  const days = runwayDays(balanceWei, recent, txPerDay);
  return { days, txPerDay, low: days < RUNWAY_LOW_DAYS };
}

/** The days a top-up aims for, and the HYPE (wei) that brings the wallet there at the recent pace (0 when no pace yet). */
export const RUNWAY_TARGET_DAYS = 30;
export function topUpWei(balanceWei: bigint, mined: Mined[], nowMs: number, targetDays = RUNWAY_TARGET_DAYS): bigint {
  const med = median(mined.slice(-RUNWAY_SAMPLE).map((m) => m.costWei));
  const txPerDay = mined.filter((m) => nowMs - m.ts <= RUNWAY_WINDOW_MS).length / 7;
  if (med <= 0n || !(txPerDay > 0)) return 0n;
  const need = (med * BigInt(Math.round(txPerDay * 1e6)) * BigInt(targetDays)) / 1_000_000n;
  return need > balanceWei ? need - balanceWei : 0n;
}
/** HYPE with at most 4 decimals, for one-line alerts and metrics (never a float of the wei value). */
export const hype = (wei: bigint): string => { const [i, f = ""] = formatEther(wei).split("."); const d = f.slice(0, 4).replace(/0+$/, ""); return d ? `${i}.${d}` : i!; };

export const promNum = (n: number) => (n === Infinity ? "+Inf" : String(n));
