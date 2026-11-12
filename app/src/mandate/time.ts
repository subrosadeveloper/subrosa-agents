// Trading-day helpers over New York dates (YYYY-MM-DD). Pure: every answer comes from the date passed in.
import { NYSE_EARLY_CLOSE, NYSE_HOLIDAYS } from "../../../sdk/src/calendar";

const parts = (d: string) => d.split("-").map(Number) as [number, number, number];
const utc = (d: string) => { const [y, m, dd] = parts(d); return new Date(Date.UTC(y, m - 1, dd)); };

export const dowOf = (d: string): number => utc(d).getUTCDay();
export function addDays(d: string, n: number): string {
  const x = utc(d);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

export const isTradingDay = (d: string): boolean => { const w = dowOf(d); return w >= 1 && w <= 5 && !NYSE_HOLIDAYS.has(d); };
export const closeMinutes = (d: string): number => (NYSE_EARLY_CLOSE.has(d) ? 13 * 60 : 16 * 60);

/** True on the week's last trading day: Friday, or the day before a Friday (or longer) closure. */
export function isLastTradingDayOfWeek(d: string): boolean {
  if (!isTradingDay(d)) return false;
  for (let k = 1; dowOf(addDays(d, k)) !== 6; k++) if (isTradingDay(addDays(d, k))) return false;
  return true;
}

/** Monday (New York date) of the week holding d; weeks start Monday 00:00 ET. */
export const weekOf = (d: string): string => addDays(d, -((dowOf(d) + 6) % 7));
