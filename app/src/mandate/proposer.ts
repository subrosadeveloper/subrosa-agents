// The LLM mandate path (Backend B:17-19, row 66): "mandate -> LLM proposes Intent -> policy.dispose() (deterministic)".
// "The model inside the enclave can suggest anything; this deterministic gate decides what is sent to a venue." A
// proposer only ever sees a redacted, rounded view, and its output goes through the same dispose() call as template
// intents (the runner's decideOne). On by default (LLM_PROPOSER unset or "on"; "off" turns it off).
// Provider-agnostic: a proposer wraps any ModelClient from MODEL_PROVIDERS, picked by LLM_PROVIDER, with its key in
// LLM_API_KEY. Keys live only in the trading enclave's env (sealed by dstack), are read only here and never logged.
// No provider is chosen in this build (owner's call): MODEL_PROVIDERS is empty, so with LLM_PROVIDER unset the path is
// on but proposes nothing, and the runner logs `llm_provider_unset` once.
import { dispose, type BookState, type Decision, type Intent, type PolicyConfig, type Side, type VenueId } from "../../../sdk/src/policy";
import type { Mandate } from "./parse";
import type { MarketView } from "./rules";

export interface Proposer { name: string; propose(ctx: { mandate: Mandate; view: MarketView }): Promise<Intent[]> }
export interface EnabledProposer extends Proposer {
  spendCapUsd: number;
  /** False while no provider is set: the path runs, asks nothing and proposes nothing. */
  ready: boolean;
}

/** A model provider, whatever its wire format: given the redacted context as JSON text, returns the model's JSON text
 *  (an array of Intent-shaped objects). The key is closed over by `make` and never exposed. */
export interface ModelClient { complete(contextJson: string, signal?: AbortSignal): Promise<string> }
export interface ModelProvider { make(apiKey: string, model: string | undefined): ModelClient }
/** Providers compiled into this build. Empty on purpose: the provider is the owner's choice (open question). */
export const MODEL_PROVIDERS: Readonly<Record<string, ModelProvider>> = Object.freeze({});

export const PROVIDER_UNSET = "llm_provider_unset";

const unsetProposer = (): EnabledProposer => ({ name: "unset", spendCapUsd: 0, ready: false, async propose() { return []; } });

/** Wraps a client: the redacted context in, sanitized intents out (malformed answers propose nothing). */
export function modelProposer(name: string, client: ModelClient, spendCapUsd: number): EnabledProposer {
  return {
    name, spendCapUsd, ready: true,
    async propose(ctx) {
      const text = await client.complete(JSON.stringify(ctx));
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { return []; }
      return Array.isArray(raw) ? (raw as Intent[]) : [];
    },
  };
}

export function proposerFromEnv(env: Record<string, string | undefined>, providers: Readonly<Record<string, ModelProvider>> = MODEL_PROVIDERS): EnabledProposer | null {
  const v = env.LLM_PROPOSER;
  if (v === "off") return null;
  if (v !== undefined && v !== "" && v !== "on") throw new Error(`LLM_PROPOSER=${JSON.stringify(v)} must be on or off; refusing to start`);
  const prov = env.LLM_PROVIDER;
  if (prov === undefined || prov === "") return unsetProposer();
  if (!Object.prototype.hasOwnProperty.call(providers, prov)) throw new Error(`LLM_PROVIDER=${JSON.stringify(prov)} is not a provider in this build; refusing to start`);
  const key = env.LLM_API_KEY;
  if (!key) throw new Error(`LLM_PROVIDER=${prov} needs LLM_API_KEY; refusing to start`);
  const cap = env.LLM_SPEND_CAP_USD;
  if (cap === undefined || !/^\d+(\.\d+)?$/.test(cap) || !(Number(cap) > 0)) throw new Error("LLM_PROVIDER needs LLM_SPEND_CAP_USD > 0; refusing to start");
  return modelProposer(prov, providers[prov].make(key, env.LLM_MODEL || undefined), Number(cap));
}

/** The configured model client for the plain-language mandate parser (sentence.ts), or null when no provider is
 *  set or the path is off. The key is read here only, as for the proposer. */
export function modelClientFromEnv(env: Record<string, string | undefined>, providers: Readonly<Record<string, ModelProvider>> = MODEL_PROVIDERS): ModelClient | null {
  const prov = env.LLM_PROVIDER;
  if (env.LLM_PROPOSER === "off" || !prov || !Object.prototype.hasOwnProperty.call(providers, prov) || !env.LLM_API_KEY) return null;
  return providers[prov].make(env.LLM_API_KEY, env.LLM_MODEL || undefined);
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
