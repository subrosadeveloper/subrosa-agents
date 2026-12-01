// The plain-language mandate (Overview 34: "You tell it what you want in a sentence. It turns that into rules the code
// enforces"; Backend B:6, B:17 "mandate -> LLM"). The enclave's model turns one sentence into a template and its
// params; nothing the model says is trusted: numbers are clamped into the same bounds the starter templates use, then
// the result goes through parseMandate, the strict parser every template goes through, and the policy gate still
// decides every order at run time. This only returns a preview: the user reads the rules and confirms, and the
// confirmed object is saved through the normal mandate route (nothing is saved here).
// Provider: the same provider and key as the proposer (proposer.ts modelClientFromEnv reads them). No provider is compiled into this build (owner's
// call, proposer.ts), so until one is chosen the parser answers `llm_provider_unset` and the user picks a template.
import { LIMITS, MANDATE_KINDS, ParseError, parseMandate, type CustomParams, type Mandate, type ProtectParams, type QuietDipParams, type TemplateId, type WeekendHedgeParams } from "./parse";
import type { Network } from "./markets";
import { MODEL_PROVIDERS, PROVIDER_UNSET, modelClientFromEnv, type ModelClient, type ModelProvider } from "./proposer";

export const SENTENCE_MAX_CHARS = 500;

export interface SentencePreview {
  template: TemplateId;
  /** Exactly what the confirm step sends to the mandate route as `params`. */
  params: unknown;
  /** The rules in plain words, shown before the user confirms. */
  rules: string[];
  /** Fields the model gave outside the template bounds, moved to the nearest bound (shown to the user). */
  clamped: string[];
  hash: `0x${string}`;
}
export type SentenceResult = { ok: true; preview: SentencePreview } | { ok: false; error: string; field?: string };

export interface SentenceParser { ready: boolean; parse(text: string, network: Network, nowMs: number): Promise<SentenceResult> }

/** What the model is told. Bounds come from LIMITS so the prompt and the parser never disagree. */
export const INSTRUCTIONS = [
  "Turn the user's sentence into one Subrosa mandate. Answer with JSON only: {\"template\": ..., \"params\": {...}}.",
  "Templates: weekend-hedge {hedgeRatio, index: SPX|NDX, venue}; protect {dropPct, coverRatio, stocks[]};",
  "quiet-dip {watchlist[], dipPct, weeklyLimitUsd, venue}; custom {rules: [{template, params}] of the three above}.",
  "Venues: hl-tradexyz, hl-kinetiq, hl-core, elysium-spot. Symbols are upper-case tickers. Bounds: " + JSON.stringify(LIMITS) + ".",
  "If the sentence asks for anything else (withdrawals, transfers, leverage above the policy), answer {\"template\": null}.",
].join(" ");

const NUMERIC: Record<string, readonly [number, number]> = {
  hedgeRatio: LIMITS.hedgeRatio, dropPct: LIMITS.dropPct, coverRatio: LIMITS.coverRatio, dipPct: LIMITS.dipPct, weeklyLimitUsd: LIMITS.weeklyLimitUsd,
};

const NUMERIC_BOUNDS = new Map(Object.entries(NUMERIC));

/** Clamps the known numeric fields into the template bounds; anything else is left for the strict parser to judge. */
function clampParams(params: unknown, path: string, clamped: string[]): unknown {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return params;
  // model output names the keys: look bounds up in a Map (no prototype) and rebuild with Object.fromEntries, which
  // makes a "__proto__" key an own property, never the object's prototype
  const pairs = Object.entries(params).map(([k, v]): [string, unknown] => {
    const b = NUMERIC_BOUNDS.get(k);
    if (b && typeof v === "number" && Number.isFinite(v) && (v < b[0] || v > b[1])) {
      clamped.push(path + k);
      return [k, Math.min(b[1], Math.max(b[0], v))];
    }
    if (k === "rules" && Array.isArray(v)) {
      return [k, v.map((r, i) => {
        if (typeof r !== "object" || r === null || Array.isArray(r)) return r;
        const { params: inner, ...rest } = r as { params?: unknown };
        return { ...rest, params: clampParams(inner, `rules[${i}].`, clamped) };
      })];
    }
    return [k, v];
  });
  return Object.fromEntries(pairs);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) => `${x.toLocaleString("en-US")} USDC`;

/** The rules in plain words, from the parsed (trusted) object only. */
export function describeMandate(m: Pick<Mandate, "template" | "params">): string[] {
  switch (m.template) {
    case "weekend-hedge": {
      const p = m.params as WeekendHedgeParams;
      return [`Weekend hedge: short ${p.index} on ${p.venue} for ${pct(p.hedgeRatio)} of your stock exposure while US markets are closed`];
    }
    case "protect": {
      const p = m.params as ProtectParams;
      return [`Protect ${p.stocks.join(", ")}: if one falls ${p.dropPct}% from its 20-day high, hedge ${pct(p.coverRatio)} of it`];
    }
    case "quiet-dip": {
      const p = m.params as QuietDipParams;
      return [`Quiet dip on ${p.venue}: buy ${p.watchlist.join(", ")} in small pieces after a ${p.dipPct}% dip, at most ${usd(p.weeklyLimitUsd)} a week`];
    }
    case "custom":
      return (m.params as CustomParams).rules.flatMap((r) => describeMandate(r));
  }
}

/** One sentence -> a preview, or a fixed error word. Never echoes the sentence or the model's text back. */
export async function parseSentence(client: ModelClient, text: string, network: Network, nowMs: number, signal?: AbortSignal): Promise<SentenceResult> {
  if (typeof text !== "string") return { ok: false, error: "bad_text" };
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (clean.length === 0 || clean.length > SENTENCE_MAX_CHARS) return { ok: false, error: "bad_text" };
  let answer: string;
  try { answer = await client.complete(JSON.stringify({ instructions: INSTRUCTIONS, sentence: clean }), signal); } catch { return { ok: false, error: "model_unavailable" }; }
  let raw: unknown;
  try { raw = JSON.parse(answer); } catch { return { ok: false, error: "not_understood" }; }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "not_understood" };
  const o = raw as Record<string, unknown>;
  if (typeof o.template !== "string" || !(MANDATE_KINDS as readonly string[]).includes(o.template)) return { ok: false, error: "not_understood" };
  const template = o.template as TemplateId, clamped: string[] = [];
  const params = clampParams(o.params, "", clamped);
  let m: Mandate;
  try { m = parseMandate(template, params, nowMs, network); } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: "bad_params", field: e.field };
    throw e;
  }
  return { ok: true, preview: { template, params: m.params, rules: describeMandate(m), clamped, hash: m.hash } };
}

export function sentenceParserFromEnv(env: Record<string, string | undefined>, providers: Readonly<Record<string, ModelProvider>> = MODEL_PROVIDERS): SentenceParser {
  const client = modelClientFromEnv(env, providers);
  if (!client) return { ready: false, async parse() { return { ok: false, error: PROVIDER_UNSET }; } };
  return { ready: true, parse: (t, n, now) => parseSentence(client, t, n, now) };
}
