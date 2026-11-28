// P-H-02 / MKT-1 (port review r1): brute-force differential of isLastTradingDayOfWeek and closeMinutes against a
// reference written separately here (week = Monday to Sunday; the last weekday of it that is not a holiday), over
// every New York date the holiday tables cover.
import { describe, expect, test } from "bun:test";
import { NYSE_EARLY_CLOSE, NYSE_HOLIDAYS } from "../../../../sdk/src/calendar";
import { closeMinutes, isLastTradingDayOfWeek, isTradingDay } from "../time";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const D = 86_400_000;
const refTrading = (ms: number) => { const w = new Date(ms).getUTCDay(); return w !== 0 && w !== 6 && !NYSE_HOLIDAYS.has(day(ms)); };
function refLast(ms: number): boolean {
  if (!refTrading(ms)) return false;
  const w = new Date(ms).getUTCDay(); // 1..5
  for (let k = 1; k <= 5 - w; k++) if (refTrading(ms + k * D)) return false;
  return true;
}

describe("MKT-1 calendar differential", () => {
  test("every date 2026-01-01 to 2027-12-31 agrees with the reference", () => {
    let n = 0, lasts = 0;
    for (let ms = Date.UTC(2026, 0, 1); ms <= Date.UTC(2027, 11, 31); ms += D) {
      const d = day(ms);
      expect([d, isTradingDay(d)]).toEqual([d, refTrading(ms)]);
      expect([d, isLastTradingDayOfWeek(d)]).toEqual([d, refLast(ms)]);
      expect([d, closeMinutes(d)]).toEqual([d, NYSE_EARLY_CLOSE.has(d) ? 780 : 960]);
      n++; if (refLast(ms)) lasts++;
    }
    expect(n).toBe(730);
    // one last trading day per week that has any trading day (104 or 105 Mon-Sun weeks touch these two years)
    expect(lasts).toBeGreaterThanOrEqual(103);
  });
  test("known cases: Good Friday 2027 makes Thursday the last; Thanksgiving Friday 2026 closes at 13:00", () => {
    expect(isLastTradingDayOfWeek("2027-03-25")).toBe(true);
    expect(isLastTradingDayOfWeek("2027-03-26")).toBe(false);
    expect(closeMinutes("2026-11-27")).toBe(780);
  });
});
