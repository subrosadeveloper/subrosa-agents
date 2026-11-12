// Statement content (R9): NAV, PnL, positions and fills per venue for one UTC day, from the verified replay log and
// venue reads. Amounts are USD with cents. A failed venue read is written as "unavailable", never guessed.
import type { ReplayEntry } from "../enclave/replay";
import type { Holder } from "./holders";
import { UNAVAILABLE, usd, type StatementFill, type StatementV1, type VenueStatement } from "./types";

export interface VenueRead {
  navUsd: number;
  positions: { market: string; notionalUsd: number }[];
  fills: { market: string; side: "buy" | "sell"; usd: number; px: number; atMs: number; clientId?: string }[];
}
/** Read-only venue view of one master. Never holds a trading key. */
export interface VenueReader { venue: string; read(masterId: string, dayStartMs: number, dayEndMs: number): Promise<VenueRead> }

/** Previous NAV per master and venue, so PnL = NAV today - NAV at the previous statement. */
export interface NavMemory { get(masterId: string, venue: string): Promise<number | null>; set(masterId: string, venue: string, nav: number): Promise<void> }
export const memoryNav = (): NavMemory => {
  const m = new Map<string, number>();
  return { get: async (a, v) => m.get(`${a.toLowerCase()}|${v}`) ?? null, set: async (a, v, n) => { m.set(`${a.toLowerCase()}|${v}`, n); } };
};

/** Children the runner sent for this master on this day (kind "send", ok). */
export function loggedFills(entries: ReplayEntry[], masterId: string): (StatementFill & { venue: string })[] {
  const out: (StatementFill & { venue: string })[] = [];
  for (const e of entries) {
    if (e.kind !== "send" || e.masterId.toLowerCase() !== masterId.toLowerCase()) continue;
    for (const r of e.venueResults as Record<string, unknown>[]) {
      if (!r || r.ok !== true || typeof r.venue !== "string") continue;
      out.push({ venue: r.venue, market: String(r.market), side: r.side === "long" || r.side === "buy" ? "buy" : "sell",
        usd: usd(Number(r.usd)), px: UNAVAILABLE, atMs: Number(r.atMs ?? e.nowMs), clientId: typeof r.clientId === "string" ? r.clientId : undefined });
    }
  }
  return out;
}

export async function buildStatement(o: {
  epoch: number; day: string; dayStartMs: number; dayEndMs: number; holder: Holder; entries: ReplayEntry[];
  readers: Record<string, VenueReader>; nav: NavMemory;
}): Promise<StatementV1> {
  const logged = loggedFills(o.entries, o.holder.masterId);
  const venues = [...new Set([...o.holder.venues, ...logged.map((f) => f.venue)])].sort();
  const out: VenueStatement[] = [];
  const pending: [string, number][] = [];
  for (const venue of venues) {
    const fromLog = logged.filter((f) => f.venue === venue).map(({ venue: _v, ...f }) => f);
    const reader = o.readers[venue];
    let r: VenueRead | null = null;
    if (reader) { try { r = await reader.read(o.holder.masterId, o.dayStartMs, o.dayEndMs); } catch { r = null; } }
    if (!r || !Number.isFinite(r.navUsd)) { out.push({ venue, navUsd: UNAVAILABLE, pnlUsd: UNAVAILABLE, positions: UNAVAILABLE, fills: fromLog }); continue; }
    const prev = await o.nav.get(o.holder.masterId, venue);
    pending.push([venue, r.navUsd]);
    const fills: StatementFill[] = r.fills.filter((f) => f.atMs >= o.dayStartMs && f.atMs < o.dayEndMs)
      .map((f) => ({ market: f.market, side: f.side, usd: usd(f.usd), px: String(f.px), atMs: f.atMs, ...(f.clientId ? { clientId: f.clientId } : {}) }));
    out.push({ venue, navUsd: usd(r.navUsd), pnlUsd: prev === null ? UNAVAILABLE : usd(r.navUsd - prev),
      positions: r.positions.map((p) => ({ market: p.market, notionalUsd: usd(p.notionalUsd) })), fills });
  }
  for (const [venue, n] of pending) await o.nav.set(o.holder.masterId, venue, n);
  const allNav = out.every((v) => v.navUsd !== UNAVAILABLE), allPnl = out.every((v) => v.pnlUsd !== UNAVAILABLE);
  const sum = (k: "navUsd" | "pnlUsd") => usd(out.reduce((a, v) => a + Number(v[k]), 0));
  return { v: 1, epoch: o.epoch, day: o.day, account: o.holder.label,
    navUsd: allNav ? sum("navUsd") : UNAVAILABLE, pnlUsd: allPnl ? sum("pnlUsd") : UNAVAILABLE, venues: out };
}
