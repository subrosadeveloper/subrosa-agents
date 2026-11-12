import { nyTime } from "../../../../sdk/src/calendar";
import type { Intent } from "../../../../sdk/src/policy";
import type { MarketView, OwnFills, Rule } from "../rules";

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

/** Simplification 2: a test venue for pure rule runs. Every open fills at once and is credited to the rule that sent
 *  it (MarketView.own, by rule id, as the runner reads fills back by clientId); every close is reduce-only, clipped to
 *  the short held. `positions`/`own` are what the next view should carry. */
export class SimVenue {
  positions: Record<string, number> = {};
  own: Record<string, OwnFills> = {};
  constructor(private rules: Rule[]) {}
  ruleOf(i: Intent): string {
    const r = this.rules.find((x) => x.id.endsWith(`:protect:${i.market}`)) ?? this.rules.find((x) => x.id.endsWith(":weekend-hedge")) ?? this.rules[0]!;
    return r.id;
  }
  fill(intents: Intent[]): void {
    for (const i of intents) {
      const k = `${i.venue}|${i.market}`;
      const held = this.positions[k] ?? 0;
      const o = (this.own[this.ruleOf(i)] ??= { opened: 0, closed: 0, inFlight: false });
      if (i.reduceOnly) {
        const n = held < 0 && i.side === "long" ? Math.min(i.notionalUsd, -held) : 0;
        o.closed += n;
        this.positions[k] = held + n;
        if (this.positions[k] === 0) delete this.positions[k];
      } else {
        o.opened += i.notionalUsd;
        this.positions[k] = held + (i.side === "short" ? -1 : 1) * i.notionalUsd;
      }
    }
  }
  view(): Pick<MarketView, "positions" | "own"> {
    return { positions: { ...this.positions }, own: Object.fromEntries(Object.entries(this.own).map(([k, v]) => [k, { ...v }])) };
  }
}
