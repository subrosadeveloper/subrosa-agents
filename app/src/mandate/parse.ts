// Strict, total parsing of the three W1 templates. Every field is checked for type and bounds, unknown fields are
// refused, numbers given as strings are refused, and markets outside the brand allow-list or the venue mapping are
// refused here, before any rule exists. The error names the field.
import { keccakUtf8 } from "./keccak";
import { KIND, firstVenueListing, isAllowedMarket, isAllowedVenue, venueMarketId, type Network, type PerpVenue } from "./markets";

export type TemplateId = "weekend-hedge" | "protect" | "quiet-dip";
export const TEMPLATE_IDS: readonly TemplateId[] = ["weekend-hedge", "protect", "quiet-dip"];

export interface WeekendHedgeParams { hedgeRatio: number; index: "SPX" | "NDX"; venue: PerpVenue }
export interface ProtectParams { dropPct: number; coverRatio: number; stocks: string[] }
export interface QuietDipParams { watchlist: string[]; dipPct: number; weeklyLimitUsd: number; venue: PerpVenue }

/** Venue names a mandate may give: the W1 perp venues, and Elysium spot, which is named so it can be refused (D46). */
const PERP_VENUES = ["hl-tradexyz", "hl-kinetiq", "hl-core"] as const;
const NAMED_VENUES = [...PERP_VENUES, "elysium-spot"] as const;

export interface Mandate { template: TemplateId; params: unknown; createdMs: number; hash: `0x${string}`; network: Network }

export class ParseError extends Error {
  constructor(public readonly field: string, public readonly reason: string) {
    super(`${field}: ${reason}`);
    this.name = "ParseError";
  }
}

export const LIMITS = {
  hedgeRatio: [0.25, 1],
  dropPct: [3, 50],
  coverRatio: [0.1, 1],
  dipPct: [2, 30],
  weeklyLimitUsd: [50, 50_000],
  listLen: [1, 10],
} as const;

const isPlainObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;

function object(x: unknown, allowed: string[], field = "params"): Record<string, unknown> {
  if (!isPlainObject(x)) throw new ParseError(field, "not_an_object");
  for (const k of Object.keys(x)) if (!allowed.includes(k)) throw new ParseError(k, "unknown_field");
  return x;
}

function num(o: Record<string, unknown>, f: string, [lo, hi]: readonly [number, number], dflt?: number): number {
  const v = o[f] === undefined ? dflt : o[f];
  if (v === undefined) throw new ParseError(f, "required");
  if (typeof v !== "number") throw new ParseError(f, "not_a_number");
  if (!Number.isFinite(v)) throw new ParseError(f, "not_finite");
  if (v < lo || v > hi) throw new ParseError(f, `out_of_range_${lo}_${hi}`);
  return v;
}

function oneOf<T extends string>(o: Record<string, unknown>, f: string, values: readonly T[]): T {
  const v = o[f];
  if (v === undefined) throw new ParseError(f, "required");
  if (typeof v !== "string") throw new ParseError(f, "not_a_string");
  if (!values.includes(v as T)) throw new ParseError(f, "not_one_of_" + values.join("|"));
  return v as T;
}

function symbols(o: Record<string, unknown>, f: string, check: (sym: string, field: string) => void): string[] {
  const v = o[f];
  if (v === undefined) throw new ParseError(f, "required");
  if (!Array.isArray(v)) throw new ParseError(f, "not_an_array");
  const [lo, hi] = LIMITS.listLen;
  if (v.length < lo || v.length > hi) throw new ParseError(f, `length_out_of_range_${lo}_${hi}`);
  const seen = new Set<string>();
  v.forEach((s, i) => {
    const field = `${f}[${i}]`;
    if (typeof s !== "string") throw new ParseError(field, "not_a_string");
    if (!/^[A-Z]{1,6}$/.test(s)) throw new ParseError(field, "bad_symbol");
    if (seen.has(s)) throw new ParseError(field, "duplicate");
    seen.add(s);
    if (!isAllowedMarket(s)) throw new ParseError(field, "market_not_allowed");
    if (KIND[s] !== "stock") throw new ParseError(field, "not_a_stock");
    check(s, field);
  });
  return [...v].sort() as string[];
}

function parseParams(template: TemplateId, params: unknown, network: Network): unknown {
  switch (template) {
    case "weekend-hedge": {
      const o = object(params, ["hedgeRatio", "index", "venue"]);
      const hedgeRatio = num(o, "hedgeRatio", LIMITS.hedgeRatio);
      const index = oneOf(o, "index", ["SPX", "NDX"] as const);
      const venue = oneOf(o, "venue", PERP_VENUES);
      if (!isAllowedMarket(index)) throw new ParseError("index", "market_not_allowed");
      if (!isAllowedVenue(venue)) throw new ParseError("venue", "venue_not_allowed");
      if (venueMarketId(network, venue, index) === undefined) throw new ParseError("venue", "index_not_listed_on_venue");
      return { hedgeRatio, index, venue } satisfies WeekendHedgeParams;
    }
    case "protect": {
      const o = object(params, ["dropPct", "coverRatio", "stocks"]);
      const dropPct = num(o, "dropPct", LIMITS.dropPct);
      const coverRatio = num(o, "coverRatio", LIMITS.coverRatio, 0.5);
      const stocks = symbols(o, "stocks", (s, field) => {
        if (firstVenueListing(network, s) === undefined) throw new ParseError(field, "no_venue_lists_market");
      });
      return { dropPct, coverRatio, stocks } satisfies ProtectParams;
    }
    case "quiet-dip": {
      const o = object(params, ["watchlist", "dipPct", "weeklyLimitUsd", "venue"]);
      const named = oneOf(o, "venue", NAMED_VENUES);
      // Elysium spot is W2: it needs the vault path and an on-chain price (D45); until both exist it is refused here.
      if (named === "elysium-spot") throw new ParseError("venue", "elysium_spot_not_available_yet");
      const venue: PerpVenue = named;
      if (!isAllowedVenue(venue)) throw new ParseError("venue", "venue_not_allowed");
      const dipPct = num(o, "dipPct", LIMITS.dipPct);
      const weeklyLimitUsd = num(o, "weeklyLimitUsd", LIMITS.weeklyLimitUsd);
      const watchlist = symbols(o, "watchlist", (s, field) => {
        if (venueMarketId(network, venue, s) === undefined) throw new ParseError(field, "market_not_listed_on_venue");
      });
      return { watchlist, dipPct, weeklyLimitUsd, venue } satisfies QuietDipParams;
    }
  }
}

/** Canonical JSON: sorted keys, no whitespace. Only plain data reaches here (parsing rebuilt every object). */
export function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(",")}]`;
  if (isPlainObject(x)) return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(x[k])}`).join(",")}}`;
  return JSON.stringify(x);
}

export function parseMandate(template: TemplateId, params: unknown, nowMs: number, network: Network = "mainnet"): Mandate {
  if (typeof template !== "string" || !TEMPLATE_IDS.includes(template)) throw new ParseError("template", "unknown_template");
  if (typeof nowMs !== "number" || !Number.isSafeInteger(nowMs) || nowMs < 0) throw new ParseError("createdMs", "bad_timestamp");
  if (network !== "mainnet" && network !== "testnet") throw new ParseError("network", "unknown_network");
  const p = parseParams(template, params, network);
  const body = { template, params: p, createdMs: nowMs, network };
  return { ...body, hash: keccakUtf8(canonicalJson(body)) };
}
