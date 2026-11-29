// US equity session clock, in New York time (DST-correct via Intl). HIP-3 stock and index perps trade 24/7 on
// Hyperliquid, but outside NYSE hours their price follows the deployer's own oracle with no cash market behind it,
// so the policy engine sizes risk by regime (NYSE session, overnight, weekend, holiday). Holiday and early-close lists must be refreshed from the NYSE calendar every year.

export type Regime = "rth" | "pre" | "post" | "overnight" | "weekend" | "holiday";

/** NYSE full-day closures (YYYY-MM-DD, New York date). */
export const NYSE_HOLIDAYS = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03",
  "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05",
  "2027-09-06", "2027-11-25", "2027-12-24",
]);

/** 13:00 ET early closes. */
export const NYSE_EARLY_CLOSE = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", weekday: "short",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export interface NyTime { date: string; dow: number; minutes: number }

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function nyTime(ms: number): NyTime {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, dow: DOW[p.weekday], minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const M = (h: number, m = 0) => h * 60 + m;

export function regime(ms: number): Regime {
  const t = nyTime(ms);
  // Weekend: Fri 20:00 -> Sun 20:00 ET
  if (t.dow === 6) return "weekend";
  if (t.dow === 5 && t.minutes >= M(20)) return "weekend";
  if (t.dow === 0 && t.minutes < M(20)) return "weekend";
  if (t.dow === 0) return "overnight"; // Sunday evening session into Monday
  if (NYSE_HOLIDAYS.has(t.date)) return "holiday";
  const close = NYSE_EARLY_CLOSE.has(t.date) ? M(13) : M(16);
  if (t.minutes < M(4)) return "overnight";
  if (t.minutes < M(9, 30)) return "pre";
  if (t.minutes < close) return "rth";
  if (t.minutes < M(20)) return "post";
  return "overnight";
}

/** HIP-3 session (Backend B:162): "the trade.xyz / HIP-3 oracle calendar (24/7 with internal weekend session)". The
 *  weekend session is the same Fri 20:00 -> Sun 20:00 ET window as `regime`; in it the deployer prices from its own
 *  internal oracle with no cash market behind it. */
export type Hip3Session = "oracle" | "internal-weekend";

export function hip3Session(ms: number): Hip3Session {
  return regime(ms) === "weekend" ? "internal-weekend" : "oracle";
}

/** `hip3Open()` (Backend B:162): HIP-3 perps trade 24/7, so every instant is open, NYSE holidays and weekends included.
 *  A deployer-halted market is a per-market fact read from the venue (no book), never from this calendar. */
export function hip3Open(ms: number): boolean {
  return Number.isFinite(ms);
}
