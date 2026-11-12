// The price book: accepts quotes (R5), answers for new risk (R1-R3) and for reduce-only sizing (R4).
// No clock of its own: every answer takes nowMs from the caller (R7).
import { DEFAULT_LIMITS, type Limits, type OrderVenue, type PriceBook, type PriceSource, type Quote } from "./types";

export const VENUE_SOURCE: Record<OrderVenue, PriceSource> = { "hl-tradexyz": "hl", arcus: "arcus" };

const instr = (q: Quote): string => q.instrument ?? q.symbol;
const keyOf = (q: Quote): string => `${q.source}|${instr(q)}`;
const bps = (a: number, b: number): number => (Math.abs(a - b) / Math.min(a, b)) * 10_000;

export type Verdict = { ok: true; quote: Quote } | { ok: false; reason: string };

export class QuoteBook implements PriceBook {
  readonly limits: Limits;
  private last = new Map<string, Map<string, Quote>>(); // symbol -> source|instrument -> last accepted
  readonly dropped: { quote: Quote; reason: string }[] = [];

  constructor(limits: Partial<Limits> = {}) { this.limits = { ...DEFAULT_LIMITS, ...limits }; }

  /** RC16: a short per-source history, oldest first, so an answer at nowMs uses the quote that existed then. */
  private hist = new Map<string, Map<string, Quote[]>>(); // symbol -> source|instrument -> accepted, by tsMs
  static readonly HISTORY = 16;

  /** Per source, the newest quote not newer than nowMs + skew (the one in the book at nowMs); the latest when none
   *  is, which then reads as not fresh. Without nowMs: the latest. */
  private quotes(symbol: string, nowMs?: number): Quote[] {
    const latest = [...(this.last.get(symbol)?.values() ?? [])];
    if (nowMs === undefined) return latest;
    const h = this.hist.get(symbol);
    return latest.map((l) => {
      const list = h?.get(keyOf(l)) ?? [];
      for (let i = list.length - 1; i >= 0; i--) if (list[i].tsMs <= nowMs + this.limits.maxSkewMs) return list[i];
      return l;
    });
  }

  private pending = new Map<string, { px: number; tsMs: number; n: number }>(); // source|instrument -> run of jumps

  private maxAge(source: Quote["source"]): number { return source === "chainlink" ? this.limits.chainlinkMaxAgeMs : this.limits.maxAgeMs; }

  /** R5: drops px <= 0, NaN, future timestamps beyond the skew allowance, and an unconfirmed jump.
   *  A jump stands (RC14, never a permanent deadlock) when: another source agrees, either its last accepted quote or
   *  its raw read from this same round (`peers`); or the source's own anchor is older than its max age; or
   *  `jumpConfirmQuotes` consecutive agreeing quotes arrived and no fresh other source disagrees.
   *  `replay`: the quote was accepted live and is in the log, so the jump filter is not re-run (R6). */
  ingest(q: Quote, nowMs: number, opts: { peers?: Quote[]; replay?: boolean } = {}): { accepted: boolean; reason?: string } {
    const drop = (reason: string) => { this.dropped.push({ quote: q, reason }); if (this.dropped.length > 200) this.dropped.shift(); return { accepted: false, reason }; };
    if (typeof q.px !== "number" || !Number.isFinite(q.px) || q.px <= 0) return drop("bad_px");
    if (typeof q.tsMs !== "number" || !Number.isFinite(q.tsMs)) return drop("bad_ts");
    if (q.tsMs > nowMs + this.limits.maxSkewMs) return drop("future_ts");
    const bySym = this.last.get(q.symbol) ?? new Map<string, Quote>();
    const prev = bySym.get(keyOf(q));
    if (prev && q.tsMs < prev.tsMs) return drop("older_than_last");
    const anchorLive = prev !== undefined && nowMs - prev.tsMs <= this.maxAge(prev.source);
    if (!opts.replay && prev && anchorLive && Math.abs(q.px / prev.px - 1) * 100 > this.limits.maxJumpPct) {
      const others = [...bySym.values(), ...(opts.peers ?? [])].filter((o) => o.source !== q.source && instr(o) === instr(q)
        && typeof o.px === "number" && Number.isFinite(o.px) && o.px > 0 && this.fresh(o, nowMs));
      const confirmed = others.some((o) => bps(o.px, q.px) <= this.limits.maxSpreadBps);
      if (!confirmed) {
        const k = keyOf(q), p = this.pending.get(k);
        let n = 1;
        if (p && q.tsMs <= p.tsMs) n = p.n; // the same (or an older) quote retried: not a new confirmation
        else {
          if (p && bps(p.px, q.px) <= this.limits.maxSpreadBps) n = p.n + 1;
          this.pending.set(k, { px: q.px, tsMs: q.tsMs, n });
        }
        const disagreed = others.some((o) => bps(o.px, q.px) > this.limits.maxSpreadBps);
        if (n < this.limits.jumpConfirmQuotes || disagreed) return drop("jump");
      }
    }
    this.pending.delete(keyOf(q));
    bySym.set(keyOf(q), { ...q });
    this.last.set(q.symbol, bySym);
    const h = this.hist.get(q.symbol) ?? new Map<string, Quote[]>();
    const list = h.get(keyOf(q)) ?? [];
    list.push({ ...q });
    if (list.length > QuoteBook.HISTORY) list.shift();
    h.set(keyOf(q), list);
    this.hist.set(q.symbol, h);
    return { accepted: true };
  }

  /** R1: open market and young enough for its source. A closed market is never fresh for new risk. */
  fresh(q: Quote, nowMs: number): boolean {
    if (q.open === false) return false;
    const age = nowMs - q.tsMs;
    const max = q.source === "chainlink" ? this.limits.chainlinkMaxAgeMs : this.limits.maxAgeMs;
    return age <= max && age >= -this.limits.maxSkewMs;
  }

  /** Largest spread between fresh quotes of one instrument (null when no instrument has two). */
  private spread(fresh: Quote[]): { bps: number; instrument: string } | null {
    let worst: { bps: number; instrument: string } | null = null;
    for (let i = 0; i < fresh.length; i++) for (let j = i + 1; j < fresh.length; j++) {
      if (instr(fresh[i]) !== instr(fresh[j])) continue;
      const s = bps(fresh[i].px, fresh[j].px);
      if (!worst || s > worst.bps) worst = { bps: s, instrument: instr(fresh[i]) };
    }
    return worst;
  }

  /** R1-R3 with the reason when refused. */
  check(symbol: string, nowMs: number, venue?: OrderVenue): Verdict {
    const all = this.quotes(symbol, nowMs);
    if (!all.length) return { ok: false, reason: `no_quote ${symbol}` };
    const fresh = all.filter((q) => this.fresh(q, nowMs));
    if (!fresh.length) return { ok: false, reason: `stale ${symbol}` };
    const s = this.spread(fresh);
    if (s && s.bps > this.limits.maxSpreadBps) return { ok: false, reason: `spread ${symbol} ${s.bps.toFixed(1)}bps` };
    if (venue) {
      // the venue's own quote must be fresh; a quote from another venue alone never prices an order (R3)
      const own = fresh.find((q) => q.source === VENUE_SOURCE[venue]);
      if (!own) return { ok: false, reason: `no_venue_quote ${symbol} ${venue}` };
      return { ok: true, quote: own };
    }
    // no venue named: one source alone cannot pass R3, so a second agreeing source on the same instrument is required
    if (!s) return { ok: false, reason: `single_source ${symbol}` };
    const best = fresh.filter((q) => instr(q) === s.instrument).sort((a, b) => b.tsMs - a.tsMs)[0];
    return { ok: true, quote: best };
  }

  forNewRisk(symbol: string, nowMs: number, venue?: OrderVenue): Quote | null {
    const v = this.check(symbol, nowMs, venue);
    return v.ok ? v.quote : null;
  }

  /** R4: the last known quote at nowMs whatever its age; the venue's own when it has one, else the newest. */
  forReduce(symbol: string, nowMs: number, venue?: OrderVenue): Quote | null {
    const all = this.quotes(symbol, nowMs);
    if (!all.length) return null;
    const own = venue ? all.filter((q) => q.source === VENUE_SOURCE[venue]) : [];
    return (own.length ? own : all).sort((a, b) => b.tsMs - a.tsMs)[0];
  }

  health(nowMs: number): Record<string, { fresh: boolean; sources: PriceSource[]; spreadBps: number | null }> {
    const out: Record<string, { fresh: boolean; sources: PriceSource[]; spreadBps: number | null }> = {};
    for (const symbol of [...this.last.keys()].sort()) {
      const fresh = this.quotes(symbol, nowMs).filter((q) => this.fresh(q, nowMs));
      const s = this.spread(fresh);
      const ok = (["hl-tradexyz", "arcus"] as OrderVenue[]).some((v) => this.check(symbol, nowMs, v).ok);
      out[symbol] = { fresh: ok, sources: [...new Set(fresh.map((q) => q.source))].sort(), spreadBps: s ? Math.round(s.bps * 10) / 10 : null };
    }
    return out;
  }

  /** Every last accepted quote (for logs and fixtures). */
  snapshot(): Quote[] { return [...this.last.values()].flatMap((m) => [...m.values()]); }
}
