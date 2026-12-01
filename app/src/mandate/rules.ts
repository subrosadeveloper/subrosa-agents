// Mandate -> deterministic rules. A rule reads only the view and its own state and returns intents plus the next
// state; it never reads a clock or a random source, so a statement can replay it. Sizing jitter and timing belong
// to the slicer (todo 09), not here. Every close is reduce-only.
import { nyTime } from "../../../sdk/src/calendar";
import { heldOn, type Intent } from "../../../sdk/src/policy";
import { TEMPLATE_MMF, firstVenueListing, type PerpVenue } from "./markets";
import type { CustomParams, Mandate, ProtectParams, QuietDipParams, WeekendHedgeParams } from "./parse";
import { closeMinutes, isLastTradingDayOfWeek, isTradingDay, weekOf } from "./time";

export interface MarketView {
  nowMs: number;
  prices: Record<string, number>;
  highs20d: Record<string, number>;
  stockExposureUsd: Record<string, number>;
  positions: Record<string, number>; // `${venue}|${market}` (posKey) -> signed notional USD; never netted across venues
  weekSpentUsd: number;
  /** Board line 79: the view comes from the market feed. A stock without a 20-day high or a holding (protect) then
   *  gets no new position, and a missing holding is never read as zero. Closes are never held back. */
  strict?: boolean;
  /** Simplification 2: what each rule's own orders did, judged by their client ids (never from the net position on
   *  the venue, which the user's own trades share). Keyed by rule id; absent = nothing sent yet. */
  own?: Record<string, OwnFills>;
  /** Venues whose read failed (or whose key lapsed) this tick: their book is stale, so no hedge decision is made on
   *  them, and their holdings are UNKNOWN: stockExposureUsd then covers only the venues that were read (never a zero
   *  for what could not be read). */
  stale?: string[];
  /** P-H-03: markets that read as halted on their venue (no book). A close on one is not re-sent every tick: the rule
   *  records `halted` and sends it again on the first tick the market trades (closes are never dropped). */
  halted?: string[];
}

/** What a rule's decision is. `unknown`: venues whose holdings this decision could not see (recorded by the runner). */
export interface RuleOut { intents: Intent[]; next: RuleState; unknown?: string[] }

/** A rule's own orders: USD filled by its new-risk (opened) and reduce-only (closed) children since it was compiled,
 *  and whether any of them is still queued, resting or not yet read back. */
export interface OwnFills { opened: number; closed: number; inFlight: boolean }

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type RuleState = { readonly [k: string]: Json };

export interface Rule {
  id: string;
  initial(): RuleState;
  evaluate(v: MarketView, s: RuleState): RuleOut;
  /** RC5: the state to keep when only some of `out.intents` were accepted (accepted[i]; reduce-only is always true).
   *  Default: every intent accepted -> out.next, otherwise the previous state, so a refused open is retried. */
  settle?(prev: RuleState, out: { intents: Intent[]; next: RuleState }, accepted: boolean[]): RuleState;
  /** Positions this rule opened that must still be closed if the mandate is replaced. */
  obligations?(s: RuleState): { venue: PerpVenue; market: string }[];
}

/** A close owed by a replaced mandate (RC5). `status: "halted"` (P-H-03): the market read as halted (no book) on the
 *  last tick, so the close is owed but not sent; it goes out the first tick the market trades again. */
export type Obligation = { venue: PerpVenue; market: string; status?: "halted" };

/** RC5: commits a rule's next state only for what was accepted (see Rule.settle). */
export function settleRule(r: Rule, prev: RuleState, out: { intents: Intent[]; next: RuleState }, accepted: boolean[]): RuleState {
  if (r.settle) return r.settle(prev, out, accepted);
  return out.intents.every((i, k) => i.reduceOnly || accepted[k]) ? out.next : prev;
}

/** Simplification 2: a hedge open is tried at most HEDGE_MAX_TRIES times, HEDGE_BASE_MS x 2^n apart; then the rule
 *  gives up for that event (`gaveUp`, shown in status) until the event ends (recovery, Monday take-off). */
export const HEDGE_MAX_TRIES = 3;
export const HEDGE_BASE_MS = 60_000;

export const PIECE_MAX_FRAC = 0.05; // quiet dip: largest piece, as a fraction of the weekly limit
export const PIECE_MIN_FRAC = 0.01; // smallest piece; below this the week is treated as spent
export const PIECE_GAP_MS = 30 * 60 * 1000;

const cents = (x: number) => Math.floor(x * 100) / 100;
const finitePos = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

function open(venue: PerpVenue | "elysium-spot", market: string, side: "long" | "short", usd: number): Intent {
  return { venue, market, side, notionalUsd: usd, leverage: 1, reduceOnly: false, maintMarginFrac: TEMPLATE_MMF };
}
/** Close a hedge: a reduce-only buy for what the rule's own hedge filled, never more than the short held (when read). */
function closeShort(venue: PerpVenue, market: string, held: number, owed: number): Intent {
  const size = held < 0 ? Math.min(owed, Math.abs(held)) : owed;
  return { venue, market, side: "long", notionalUsd: size, leverage: 1, reduceOnly: true, maintMarginFrac: TEMPLATE_MMF };
}

const NONE: OwnFills = { opened: 0, closed: 0, inFlight: false };
const ownOf = (v: MarketView, id: string): OwnFills => v.own?.[id] ?? NONE;
const fresh = (v: MarketView, venue: string): boolean => !(v.stale ?? []).includes(venue);
const num = (x: Json | undefined): number => (typeof x === "number" && Number.isFinite(x) ? x : 0);

/** USD of this event's hedge that filled: the rule's own opened fills since the event started (`o0`). */
const round2 = (x: number) => Math.round(x * 100) / 100;
const hedgeFilled = (v: MarketView, s: RuleState, id: string): number => Math.max(0, round2(ownOf(v, id).opened - num(s.o0)));

/** Starts a hedge event: the first of at most HEDGE_MAX_TRIES opens. */
function hedgeStart(v: MarketView, id: string, venue: PerpVenue, market: string, usd: number, base: RuleState): { intents: Intent[]; next: RuleState } {
  return { intents: [open(venue, market, "short", usd)], next: { ...base, notional: usd, tries: 1, retryAt: v.nowMs + HEDGE_BASE_MS, o0: ownOf(v, id).opened } };
}

/** While the event lasts: filled or in flight = hold (edge-triggered, never re-sent); otherwise re-send after the
 *  backoff, at most HEDGE_MAX_TRIES opens in all, then give up and say so. */
function hedgeHold(v: MarketView, s: RuleState, id: string, venue: PerpVenue, market: string): { intents: Intent[]; next: RuleState } {
  if (hedgeFilled(v, s, id) > 0 || ownOf(v, id).inFlight || s.gaveUp === true) return { intents: [], next: s };
  const n = num(s.tries);
  if (n >= HEDGE_MAX_TRIES) return { intents: [], next: { ...s, gaveUp: true } };
  if (v.nowMs < num(s.retryAt) || !(num(s.notional) > 0)) return { intents: [], next: s };
  return { intents: [open(venue, market, "short", num(s.notional))], next: { ...s, tries: n + 1, retryAt: v.nowMs + HEDGE_BASE_MS * 2 ** n } };
}

/** Ends the event: a reduce-only close for what this event's hedge filled (nothing filled = nothing to close). An open
 *  still in flight is waited on first. `cleared` is the state once nothing is owed. */
function hedgeEnd(v: MarketView, s: RuleState, id: string, venue: PerpVenue, market: string, cleared: RuleState): { intents: Intent[]; next: RuleState } {
  if (ownOf(v, id).inFlight) return { intents: [], next: s };
  const filled = hedgeFilled(v, s, id);
  if (!(filled > 0)) return { intents: [], next: cleared };
  const next = { ...cleared, closing: true, owe: filled, c0: ownOf(v, id).closed };
  // P-H-03: a halted market takes no order; the close is owed (closing) and goes out once the market trades again
  if (isHalted(v, market)) return { intents: [], next: { ...next, halted: true } };
  return { intents: [closeShort(venue, market, heldOn(v.positions, venue, market), filled)], next };
}
const isHalted = (v: MarketView, market: string): boolean => (v.halted ?? []).includes(market);

/** A close runs until this event's own close fills cover what it owed, or a fresh read shows no short left. Each tick
 *  it re-sends the rest (reduce-only, never gated). Returns null once done (the caller then evaluates normally). */
function closingStep(v: MarketView, s: RuleState, id: string, venue: PerpVenue, market: string): { intents: Intent[]; next: RuleState } | null {
  if (s.closing !== true) return null;
  const own = ownOf(v, id);
  const rest = round2(num(s.owe) - (own.closed - num(s.c0)));
  const held = heldOn(v.positions, venue, market);
  if (!(rest > 0) || (fresh(v, venue) && !own.inFlight && !(held < 0))) return null;
  if (own.inFlight) return { intents: [], next: s };
  if (isHalted(v, market)) return { intents: [], next: s.halted === true ? s : { ...s, halted: true } };
  const { halted: _h, ...going } = s;
  return { intents: [closeShort(venue, market, held, rest)], next: going };
}

/** Clears the closing fields once a close is done. */
function closed(s: RuleState): RuleState {
  if (s.closing !== true) return s;
  const { closing: _c, owe: _o, c0: _k, halted: _h, ...rest } = s;
  return rest;
}

/** Every attempt counts (a refused open is one of the HEDGE_MAX_TRIES and backs off like an unfilled one). */
const settleHedge = (_prev: RuleState, out: { intents: Intent[]; next: RuleState }): RuleState => out.next;

function weekendHedge(id: string, p: WeekendHedgeParams): Rule {
  return {
    id,
    initial: () => ({ openDate: null, doneDate: null, notional: 0 }),
    obligations: (s) => (s.openDate !== null || s.closing === true ? [{ venue: p.venue, market: p.index }] : []),
    settle: settleHedge,
    evaluate(v, s0) {
      const c = closingStep(v, s0, id, p.venue, p.index);
      if (c) return c;
      const s = closed(s0);
      if (!fresh(v, p.venue)) return { intents: [], next: s }; // stale book: no open, re-send, give-up or take-off
      const t = nyTime(v.nowMs);
      const openDate = s.openDate as string | null;
      if (openDate !== null) {
        // first tick of the next trading day's pre-market (04:00 ET) or later: take off what this hedge filled
        if (t.date > openDate && isTradingDay(t.date) && t.minutes >= 4 * 60) return hedgeEnd(v, s, id, p.venue, p.index, { openDate: null, doneDate: s.doneDate, notional: 0 });
        return hedgeHold(v, s, id, p.venue, p.index);
      }
      if (s.doneDate !== t.date && isLastTradingDayOfWeek(t.date) && t.minutes >= closeMinutes(t.date)) {
        // hedge what is known; holdings on a venue that could not be read are unknown, never zero, and are recorded
        const unknown = [...(v.stale ?? [])].sort();
        const exposure = Object.values(v.stockExposureUsd).filter(finitePos).reduce((a, b) => a + b, 0);
        const usd = cents(p.hedgeRatio * exposure);
        if (usd > 0) {
          const h = hedgeStart(v, id, p.venue, p.index, usd, { openDate: t.date, doneDate: t.date, ...(unknown.length ? { unknown } : {}) });
          return unknown.length ? { ...h, unknown } : h;
        }
        // nothing known to hedge yet while a venue is unread: say so once a day, and keep trying while the window lasts
        if (unknown.length && s.unknownNoted !== t.date) return { intents: [], next: { ...s, unknownNoted: t.date }, unknown };
      }
      return { intents: [], next: s };
    },
  };
}

/** Protect: short the stock's perp when it drops dropPct below its high, take it off on recovery or once nothing is
 *  left to protect. "Nothing left" needs every venue read and an explicit 0 holding (the runner writes 0 for each stock
 *  a read venue lists, P-H-01); a holding that could not be read is never zero.
 *  Partial-sale behaviour: on Elysium each stock lists on one Hyperliquid market, the same one the long is on, so the
 *  "hedge" nets against the long (one position per asset): it is a reduce, a partial sale, not a separate short. With
 *  coverRatio 1 the book reads flat after it fills, so the next tick sees 0 held and ends the event; the reduce-only
 *  buy that ends it is refused on a flat book (or closes what a short remains), and the long is never bought back. */
function protect(id: string, p: ProtectParams, stock: string, venue: PerpVenue): Rule {
  return {
    id,
    initial: () => ({ high: 0, hedged: false, notional: 0 }),
    obligations: (s) => (s.hedged === true || s.closing === true ? [{ venue, market: stock }] : []),
    settle: settleHedge,
    evaluate(v, s0) {
      const c = closingStep(v, s0, id, venue, stock);
      if (c) return c;
      const s = closed(s0);
      if (!fresh(v, venue)) return { intents: [], next: s }; // stale book: no open, re-send, give-up or recovery
      const price = v.prices[stock];
      if (!finitePos(price)) return { intents: [], next: s };
      // a HIP-3 perp has no share basis to re-base (no split multiplier), so the high carries over as is
      const high0 = s.high as number;
      const seen: RuleState = {};
      // the reference is the higher of the high since the mandate started and the feed's 20-day high
      const h20 = v.highs20d?.[stock];
      const high = Math.max(high0, price, finitePos(h20) ? h20 : 0);
      const known = typeof v.stockExposureUsd[stock] === "number" && Number.isFinite(v.stockExposureUsd[stock]);
      const exposure = finitePos(v.stockExposureUsd[stock]) ? v.stockExposureUsd[stock] : 0;
      // fail closed (strict view): nothing new without a 20-day high and a holding for this stock
      const complete = !v.strict || (finitePos(h20) && known);
      if (s.hedged) {
        // recovered above high x (1 - drop/2), or nothing left to protect (a holding that could not be read is not zero)
        // an unread venue may still hold this stock, so "nothing left" needs every venue read
        const allRead = !(v.stale ?? []).length;
        const recovered = price * 200 > high * (200 - p.dropPct) || (exposure <= 0 && allRead && (known || !v.strict));
        if (recovered) return hedgeEnd(v, s, id, venue, stock, { high, hedged: false, notional: 0, ...seen });
        const h = hedgeHold(v, s, id, venue, stock);
        return { intents: h.intents, next: { ...h.next, high, ...seen } };
      }
      if (complete && exposure > 0 && price * 100 <= high * (100 - p.dropPct)) {
        // hedge what is known; a venue not read this tick is recorded as unknown, never counted as zero
        const usd = cents(p.coverRatio * exposure);
        const unknown = [...(v.stale ?? [])].sort();
        if (usd > 0) { const h = hedgeStart(v, id, venue, stock, usd, { high, hedged: true, ...seen }); return unknown.length ? { ...h, unknown } : h; }
      }
      return { intents: [], next: { ...s, high, ...seen } };
    },
  };
}

function quietDip(id: string, p: QuietDipParams): Rule {
  const venue = p.venue; // a perp venue, or elysium-spot (spot buys through the owner's vault)
  return {
    id,
    initial: () => ({ week: "", proposedUsd: 0, last: {} }),
    evaluate(v, s) {
      const week = weekOf(nyTime(v.nowMs).date);
      const fresh = s.week !== week;
      let proposed = fresh ? 0 : (s.proposedUsd as number);
      const last: Record<string, number> = fresh ? {} : { ...(s.last as Record<string, number>) };
      const intents: Intent[] = [];
      for (const stock of p.watchlist) {
        const spent = Math.max(finitePos(v.weekSpentUsd) ? v.weekSpentUsd : 0, proposed);
        const remaining = p.weeklyLimitUsd - spent;
        if (remaining < p.weeklyLimitUsd * PIECE_MIN_FRAC) break;
        const price = v.prices[stock], high = v.highs20d[stock];
        if (!finitePos(price) || !finitePos(high)) continue;
        if (last[stock] !== undefined && v.nowMs - last[stock] < PIECE_GAP_MS) continue;
        if (price * 100 > high * (100 - p.dipPct)) continue;
        const usd = cents(Math.min(p.weeklyLimitUsd * PIECE_MAX_FRAC, remaining));
        if (!(usd > 0)) continue;
        intents.push(open(venue, stock, "long", usd));
        proposed = spent + usd;
        last[stock] = v.nowMs;
      }
      return { intents, next: { week, proposedUsd: proposed, last } };
    },
    settle(prev, out, accepted) {
      // only accepted pieces use the week's budget and start their gap; a refused piece is retried next tick
      const n = out.next as { week: string; proposedUsd: number; last: Record<string, number> };
      const base = prev.week === n.week ? (prev.last as Record<string, number>) : {};
      const last = { ...n.last };
      let proposedUsd = n.proposedUsd;
      out.intents.forEach((i, k) => {
        if (accepted[k]) return;
        proposedUsd -= i.notionalUsd;
        if (base[i.market] !== undefined) last[i.market] = base[i.market]; else delete last[i.market];
      });
      return { week: n.week, proposedUsd: Math.max(0, cents(proposedUsd)), last };
    },
  };
}

export function compile(m: Mandate): Rule[] {
  return compileTagged(m, m.hash.slice(0, 10));
}

function compileTagged(m: Mandate, tag: string): Rule[] {
  switch (m.template) {
    case "custom":
      // each rule of a custom mandate compiles exactly as its starter template does, under its own id
      return (m.params as CustomParams).rules.flatMap((r, i) =>
        compileTagged({ ...m, template: r.template, params: r.params }, `${tag}:custom:${i}`));
    case "weekend-hedge":
      return [weekendHedge(`${tag}:weekend-hedge`, m.params as WeekendHedgeParams)];
    case "protect": {
      const p = m.params as ProtectParams;
      return p.stocks.map((s) => {
        const venue = firstVenueListing(m.network, s);
        if (venue === undefined) throw new Error(`protect: no venue lists ${s}`); // parse already refused this
        return protect(`${tag}:protect:${s}`, p, s, venue);
      });
    }
    case "quiet-dip":
      return [quietDip(`${tag}:quiet-dip`, m.params as QuietDipParams)];
  }
}

/** Runs every rule once on the view. Input state is not mutated. */
export function propose(rules: Rule[], v: MarketView, s: Record<string, RuleState>): { intents: Intent[]; state: Record<string, RuleState> } {
  const intents: Intent[] = [];
  const state: Record<string, RuleState> = { ...s };
  for (const r of rules) {
    const out = r.evaluate(v, s[r.id] ?? r.initial());
    intents.push(...out.intents);
    state[r.id] = out.next;
  }
  return { intents, state };
}
