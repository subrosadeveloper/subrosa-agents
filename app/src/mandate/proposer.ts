// Optional model proposer. "The model inside the enclave can suggest anything; this deterministic gate decides what
// is sent to a venue." A proposer only ever sees a redacted, rounded view, and its output goes through the same
// dispose() call as template intents. Off by default; no model SDK is bundled here.
import { dispose, type BookState, type Decision, type Intent, type PolicyConfig, type Side, type VenueId } from "../../../sdk/src/policy";
import type { Mandate } from "./parse";
import type { MarketView } from "./rules";

export interface Proposer { name: string; propose(ctx: { mandate: Mandate; view: MarketView }): Promise<Intent[]> }
export interface EnabledProposer extends Proposer { spendCapUsd: number }

/** Known proposers and the env var holding each one's key. */
export const PROPOSER_KEYS: Record<string, string> = { anthropic: "ANTHROPIC_API_KEY" };

export function proposerFromEnv(env: Record<string, string | undefined>): EnabledProposer | null {
  const v = env.LLM_PROPOSER;
  if (v === undefined || v === "" || v === "off") return null;
  if (!Object.prototype.hasOwnProperty.call(PROPOSER_KEYS, v)) throw new Error(`LLM_PROPOSER=${JSON.stringify(v)} is not a known proposer; refusing to start`);
  const keyVar = PROPOSER_KEYS[v];
  if (!env[keyVar]) throw new Error(`LLM_PROPOSER=${v} needs ${keyVar}; refusing to start`);
  const cap = env.LLM_SPEND_CAP_USD;
  if (cap === undefined || !/^\d+(\.\d+)?$/.test(cap) || !(Number(cap) > 0)) throw new Error("LLM_PROPOSER needs LLM_SPEND_CAP_USD > 0; refusing to start");
  return {
    name: v,
    spendCapUsd: Number(cap),
    async propose() { throw new Error(`proposer ${v}: no model client is wired in this build`); },
  };
}

// ---- redaction: what a proposer may see -------------------------------------------------------------------------

const SYMBOL = /^[A-Z0-9]{1,12}$/;
export const ROUND_USD = 100;
const roundUsd = (x: number) => Math.round(x / ROUND_USD) * ROUND_USD;

function cleanRecord(r: unknown, round: (x: number) => number): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof r !== "object" || r === null) return out;
  for (const [k, x] of Object.entries(r)) if (SYMBOL.test(k) && typeof x === "number" && Number.isFinite(x)) out[k] = round(x);
  return out;
}

/** Rebuilds the context from an allow-list of fields: symbols and rounded numbers only, no addresses or labels. */
export function redact(m: Mandate, v: MarketView): { mandate: Mandate; view: MarketView } {
  return {
    mandate: { template: m.template, params: m.params, createdMs: m.createdMs, hash: m.hash, network: m.network },
    view: {
      nowMs: Math.floor(v.nowMs / 60_000) * 60_000,
      prices: cleanRecord(v.prices, (x) => x),
      highs20d: cleanRecord(v.highs20d, (x) => x),
      stockExposureUsd: cleanRecord(v.stockExposureUsd, roundUsd),
      positions: cleanRecord(v.positions, roundUsd),
      weekSpentUsd: typeof v.weekSpentUsd === "number" && Number.isFinite(v.weekSpentUsd) ? roundUsd(v.weekSpentUsd) : 0,
    },
  };
}

// ---- the gate: one path for template and proposer intents -------------------------------------------------------

export interface Gated { intent: Intent; decision: Decision }

export function gate(intents: Intent[], book: BookState, policy: PolicyConfig, nowMs: number): Gated[] {
  return intents.map((intent) => ({ intent, decision: dispose(intent, book, policy, nowMs) }));
}

const VENUES: VenueId[] = ["hl-core", "hl-tradexyz", "hl-kinetiq", "elysium-spot"];
const SIDES: Side[] = ["long", "short"];

/** Copies only the Intent fields, with their types checked. Anything malformed becomes null and is rejected. */
export function sanitize(x: unknown): Intent | null {
  if (typeof x !== "object" || x === null) return null;
  const o = x as Record<string, unknown>;
  const n = (k: string) => (typeof o[k] === "number" && Number.isFinite(o[k]) ? (o[k] as number) : NaN);
  if (!VENUES.includes(o.venue as VenueId) || typeof o.market !== "string" || !SIDES.includes(o.side as Side) || typeof o.reduceOnly !== "boolean") return null;
  const i: Intent = { venue: o.venue as VenueId, market: o.market, side: o.side as Side, notionalUsd: n("notionalUsd"), leverage: n("leverage"), reduceOnly: o.reduceOnly, maintMarginFrac: n("maintMarginFrac") };
  if (Number.isNaN(i.notionalUsd) || Number.isNaN(i.leverage) || Number.isNaN(i.maintMarginFrac) || i.maintMarginFrac < 0) return null;
  return i;
}

/** Asks the proposer, then runs every suggestion through dispose(). Malformed suggestions are rejected outright. */
export async function proposeWithModel(p: Proposer, m: Mandate, v: MarketView, book: BookState, policy: PolicyConfig): Promise<{ gated: Gated[]; malformed: number }> {
  const raw: unknown = await p.propose(redact(m, v));
  const list = Array.isArray(raw) ? raw : [];
  const ok: Intent[] = [];
  let malformed = Array.isArray(raw) ? 0 : 1;
  for (const r of list) { const i = sanitize(r); if (i) ok.push(i); else malformed++; }
  return { gated: gate(ok, book, policy, v.nowMs), malformed };
}
