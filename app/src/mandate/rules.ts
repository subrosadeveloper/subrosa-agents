// Mandate -> deterministic rules. A rule reads only the view and its own state and returns intents plus the next
// state; it never reads a clock or a random source, so a statement can replay it. Sizing jitter and timing belong
// to the slicer (todo 09), not here. Every close is reduce-only.
import { nyTime } from "../../../sdk/src/calendar";
import { heldOn, type Intent } from "../../../sdk/src/policy";
import { TEMPLATE_MMF, firstVenueListing, type PerpVenue } from "./markets";
import type { Mandate, ProtectParams, QuietDipParams, WeekendHedgeParams } from "./parse";
import { closeMinutes, isLastTradingDayOfWeek, isTradingDay, weekOf } from "./time";

export interface MarketView {
  nowMs: number;
  prices: Record<string, number>;
  highs20d: Record<string, number>;
  stockExposureUsd: Record<string, number>;
  positions: Record<string, number>; // `${venue}|${market}` (posKey) -> signed notional USD; never netted across venues
  weekSpentUsd: number;
  /** D32: each stock token's current uiMultiplier (split factor), when the feed knows it. */
  multipliers?: Record<string, number>;
  /** Board line 79: the view comes from the market feed. A stock without a 20-day high, a holding (protect) or a
   *  multiplier then gets no new position, and a missing holding is never read as zero. Closes are never held back. */
  strict?: boolean;
  /** r2-policy-02: posKeys with a new-risk order still queued or resting (not yet a read position). An open that is
   *  in flight is waited on; one that is neither in flight nor read open failed, was dropped or never filled. */
  openOrders?: string[];
}

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type RuleState = { readonly [k: string]: Json };

export interface Rule {
  id: string;
  initial(): RuleState;
  evaluate(v: MarketView, s: RuleState): { intents: Intent[]; next: RuleState };
  /** RC5: the state to keep when only some of `out.intents` were accepted (accepted[i]; reduce-only is always true).
   *  Default: every intent accepted -> out.next, otherwise the previous state, so a refused open is retried. */
  settle?(prev: RuleState, out: { intents: Intent[]; next: RuleState }, accepted: boolean[]): RuleState;
  /** Positions this rule opened that must still be closed if the mandate is replaced. */
  obligations?(s: RuleState): { venue: PerpVenue; market: string }[];
}

export type Obligation = { venue: PerpVenue; market: string };

/** RC5: commits a rule's next state only for what was accepted (see Rule.settle). */
export function settleRule(r: Rule, prev: RuleState, out: { intents: Intent[]; next: RuleState }, accepted: boolean[]): RuleState {
  if (r.settle) return r.settle(prev, out, accepted);
  return out.intents.every((i, k) => i.reduceOnly || accepted[k]) ? out.next : prev;
}

/** r2-policy-02: a hedge open that did not take is re-sent after 1, 2, 4 ... minutes, capped at 32: bounded, never
 *  one per tick. Each re-send is still one decision through every gate (a refused one is retried on the next tick). */
export const REOPEN_BASE_MS = 60_000;
export const REOPEN_MAX_MS = 32 * 60_000;
export const reopenDelay = (n: number): number => Math.min(REOPEN_MAX_MS, REOPEN_BASE_MS * 2 ** Math.min(n, 10));

export const PIECE_MAX_FRAC = 0.05; // quiet dip: largest piece, as a fraction of the weekly limit
export const PIECE_MIN_FRAC = 0.01; // smallest piece; below this the week is treated as spent
export const PIECE_GAP_MS = 30 * 60 * 1000;

const cents = (x: number) => Math.floor(x * 100) / 100;
const finitePos = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

function open(venue: PerpVenue, market: string, side: "long" | "short", usd: number): Intent {
  return { venue, market, side, notionalUsd: usd, leverage: 1, reduceOnly: false, maintMarginFrac: TEMPLATE_MMF };
}
/** Close a position held short (a hedge): a reduce-only buy for what is held, or for what was opened if unknown. */
function closeShort(venue: PerpVenue, market: string, held: number | undefined, opened: number): Intent {
  const size = held !== undefined && held < 0 ? Math.abs(held) : opened;
  return { venue, market, side: "long", notionalUsd: size, leverage: 1, reduceOnly: true, maintMarginFrac: TEMPLATE_MMF };
}

type OpenCheck = "in_flight" | "open" | "missing";
/** r2-policy-02: where a hedge the rule state says it holds actually stands. "open" once a short reads on its venue,
 *  "in_flight" while a new-risk order for it is queued or resting, else "missing" (failed, dropped or unfilled). */
function hedgeCheck(v: MarketView, venue: PerpVenue, market: string): OpenCheck {
  if (v.openOrders?.includes(posKeyOf(venue, market))) return "in_flight";
  return heldOn(v.positions, venue, market) < 0 ? "open" : "missing";
}
const posKeyOf = (venue: string, market: string) => `${venue}|${market}`;

/** r2-policy-02: re-send a missing hedge open, with backoff. `filled` = it was seen open before: then flat means the
 *  short was closed outside the agent (the user, a liquidation), and the rule stops holding it instead of re-forcing it. */
/** Marks a hedge seen open (`filled`), so a later flat read is read as closed outside, never re-forced. */
function markFilled(v: MarketView, s: RuleState, venue: PerpVenue, market: string): RuleState {
  return s.filled !== true && hedgeCheck(v, venue, market) === "open" ? { ...s, filled: true, retries: 0, retryAt: 0 } : s;
}

function reopen(v: MarketView, s: RuleState, venue: PerpVenue, market: string, usd: number, extra: RuleState): { intents: Intent[]; next: RuleState } | "gone" | null {
  const c = hedgeCheck(v, venue, market);
  if (c !== "missing") return null;
  if (s.filled === true) return "gone";
  const at = typeof s.retryAt === "number" ? s.retryAt : 0;
  if (v.nowMs < at || !(usd > 0)) return { intents: [], next: { ...s, ...extra } };
  const n = typeof s.retries === "number" ? s.retries : 0;
  return { intents: [open(venue, market, "short", usd)], next: { ...s, ...extra, retries: n + 1, retryAt: v.nowMs + reopenDelay(n) } };
}

/** r2-policy-02: a refused re-send still moves the backoff on (it is retried later, never every tick); a refused first
 *  open keeps the previous state, so it is retried on the next tick (RC5). Everything else: the default settle. */
function settleReopen(prev: RuleState, out: { intents: Intent[]; next: RuleState }, accepted: boolean[]): RuleState {
  if (out.intents.every((i, k) => i.reduceOnly || accepted[k])) return out.next;
  const n = out.next.retries, p = prev.retries;
  const resend = typeof n === "number" && n > (typeof p === "number" ? p : 0);
  return resend ? { ...prev, retries: n, retryAt: out.next.retryAt ?? 0 } : prev;
}

/** RC5: a close is level-triggered. While `closing`, the rule re-emits the reduce-only close every tick the view still
 *  shows the short on its venue, and clears `closing` only once that position reads flat. A refused, failed or dropped
 *  close is therefore retried until done. Returns null once flat (the caller then evaluates normally). */
function stillClosing(v: MarketView, s: RuleState, venue: PerpVenue, market: string): Intent | null {
  if (s.closing !== true) return null;
  const held = heldOn(v.positions, venue, market);
  return held < 0 ? closeShort(venue, market, held, 0) : null;
}

function weekendHedge(id: string, p: WeekendHedgeParams): Rule {
  return {
    id,
    initial: () => ({ openDate: null, doneDate: null, notional: 0 }),
    obligations: (s) => (s.openDate !== null || s.closing === true ? [{ venue: p.venue, market: p.index }] : []),
    settle: settleReopen,
    evaluate(v, s0) {
      const again = stillClosing(v, s0, p.venue, p.index);
      if (again) return { intents: [again], next: s0 };
      const s1: RuleState = s0.closing === true ? { ...s0, closing: false } : s0;
      const s = s1.openDate !== null ? markFilled(v, s1, p.venue, p.index) : s1;
      const t = nyTime(v.nowMs);
      const openDate = s.openDate as string | null;
      if (openDate !== null) {
        // first tick of the next trading day's pre-market (04:00 ET) or later
        if (t.date > openDate && isTradingDay(t.date) && t.minutes >= 4 * 60) {
          // r2-policy-02: a hedge that never opened (nothing read, nothing in flight) is not "taken off"
          if (hedgeCheck(v, p.venue, p.index) === "missing") return { intents: [], next: { openDate: null, doneDate: s.doneDate, notional: 0 } };
          return { intents: [closeShort(p.venue, p.index, heldOn(v.positions, p.venue, p.index), s.notional as number)], next: { openDate: null, doneDate: s.doneDate, notional: 0, closing: true } };
        }
        // r2-policy-02: until then a failed, dropped or unfilled open is re-sent (backoff); closed outside = done
        const r = reopen(v, s, p.venue, p.index, s.notional as number, {});
        if (r === "gone") return { intents: [], next: { openDate: null, doneDate: s.doneDate, notional: 0 } };
        return r ?? { intents: [], next: s };
      }
      if (s.doneDate !== t.date && isLastTradingDayOfWeek(t.date) && t.minutes >= closeMinutes(t.date)) {
        const exposure = Object.values(v.stockExposureUsd).filter(finitePos).reduce((a, b) => a + b, 0);
        const usd = cents(p.hedgeRatio * exposure);
        if (usd > 0) return { intents: [open(p.venue, p.index, "short", usd)], next: { openDate: t.date, doneDate: t.date, notional: usd, retryAt: v.nowMs + REOPEN_BASE_MS } };
      }
      return { intents: [], next: s };
    },
  };
}

function protect(id: string, p: ProtectParams, stock: string, venue: PerpVenue): Rule {
  return {
    id,
    initial: () => ({ high: 0, hedged: false, notional: 0 }),
    obligations: (s) => (s.hedged === true || s.closing === true ? [{ venue, market: stock }] : []),
    settle: settleReopen,
    evaluate(v, s0) {
      const again = stillClosing(v, s0, venue, stock);
      if (again) return { intents: [again], next: s0 };
      const s1: RuleState = s0.closing === true ? { ...s0, closing: false } : s0;
      const s = s1.hedged === true ? markFilled(v, s1, venue, stock) : s1;
      const price = v.prices[stock];
      if (!finitePos(price)) return { intents: [], next: s };
      // D32: a split or reverse split changes the uiMultiplier; the high-water mark moves to the new share basis
      // (high x old/new), so a 2:1 split never reads as a 50% crash and a reverse split never hides a real drop.
      const mult = v.multipliers?.[stock];
      let high0 = s.high as number;
      const seen: RuleState = finitePos(mult) ? { mult } : finitePos(s.mult) ? { mult: s.mult } : {};
      if (finitePos(mult) && finitePos(s.mult) && mult !== s.mult) high0 = high0 * (s.mult / mult);
      // the reference is the higher of the high since the mandate started and the feed's 20-day high (current basis)
      const h20 = v.highs20d?.[stock];
      const high = Math.max(high0, price, finitePos(h20) ? h20 : 0);
      const known = typeof v.stockExposureUsd[stock] === "number" && Number.isFinite(v.stockExposureUsd[stock]);
      const exposure = finitePos(v.stockExposureUsd[stock]) ? v.stockExposureUsd[stock] : 0;
      // fail closed (strict view): nothing new without a 20-day high, a holding and a multiplier for this stock
      const complete = !v.strict || (finitePos(h20) && known && finitePos(mult));
      if (s.hedged) {
        const recovered = price * 200 > high * (200 - p.dropPct) || (exposure <= 0 && (known || !v.strict));
        // r2-policy-02: a hedge that never opened is never "taken off"; while still needed it is re-sent (backoff)
        if (hedgeCheck(v, venue, stock) === "missing") {
          if (recovered) return { intents: [], next: { high, hedged: false, notional: 0, ...seen } };
          // closed outside the agent while still down: held as hedged (no re-force, no close) until it recovers
          if (s.filled === true) return { intents: [], next: { ...s, high, ...seen } };
        }
        if (!recovered) {
          const r = reopen(v, s, venue, stock, s.notional as number, { high, ...seen });
          if (r !== null && r !== "gone") return r;
        }
        // recovered above high x (1 - drop/2), or nothing left to protect (a holding that could not be read is not zero)
        if (price * 200 > high * (200 - p.dropPct) || (exposure <= 0 && (known || !v.strict))) {
          return { intents: [closeShort(venue, stock, heldOn(v.positions, venue, stock), s.notional as number)], next: { high, hedged: false, notional: 0, closing: true, ...seen } };
        }
        return { intents: [], next: { ...s, high, ...seen } };
      }
      if (complete && exposure > 0 && price * 100 <= high * (100 - p.dropPct)) {
        const usd = cents(p.coverRatio * exposure);
        if (usd > 0) return { intents: [open(venue, stock, "short", usd)], next: { high, hedged: true, notional: usd, retryAt: v.nowMs + REOPEN_BASE_MS, ...seen } };
      }
      return { intents: [], next: { ...s, high, ...seen } };
    },
  };
}

function quietDip(id: string, p: QuietDipParams): Rule {
  const venue = p.venue as PerpVenue; // rhc-spot is refused at parse time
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
        if (v.strict && !finitePos(v.multipliers?.[stock])) continue; // fail closed: basis of the high unknown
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
  const tag = m.hash.slice(0, 10);
  switch (m.template) {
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
