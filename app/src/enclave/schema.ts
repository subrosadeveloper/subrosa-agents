// Request bodies of the master routes: one place turns (route, raw body) into a closed, typed struct or a 400.
// A handler that takes its input from here never reads a raw field, so a body field cannot reach a count, a store,
// a seal or a venue call unchecked. Unknown fields are refused, never ignored. Nothing here reads a clock, a
// sealer or the network except through `ctx`, and nothing is stored.
import { SENTENCE_MAX_CHARS } from "../mandate/sentence";
import { MANDATE_KINDS, ParseError, parseMandate, type Mandate, type TemplateId } from "../mandate/parse";
import type { Network } from "../mandate/markets";
import { AGENT_VENUES, type AgentVenue } from "./vault";
import { subscriptionTagOf } from "../../../sdk/src/subscription";

export type Route = "agents" | "agents/active" | "mandate" | "mandate/parse" | "reduce-only" | "tg-link" | "status";
export const ROUTES: readonly Route[] = ["agents", "agents/active", "mandate", "mandate/parse", "reduce-only", "tg-link", "status"];

/** `subTag`: the user's subscription tag, computed HERE as keccak256(subSecret) from the `subSecret` the request carries
 *  (GATE2-M1: the device derives subSecret = keccak256("subscription-secret/v1" || root) and pays the router with this
 *  tag). The tag is public on chain (Paid event), so a request may never name it: a `subTag` field is refused. The secret
 *  is dropped here and never reaches a handler, a store or a log. A newcomer's tag is read for the plan check only; an
 *  owner's is sealed for its master. */
export interface AgentsBody { venue: AgentVenue; /** No W1 venue takes one; kept so an old field is refused by name. */ accountIndex?: number; subTag?: `0x${string}` }
export interface ActivateBody { ticket: string; signature: `0x${string}`; reqKey: `0x${string}` }
export interface MandateBody { template: TemplateId; mandate: Mandate; subTag?: `0x${string}` }
export interface BrakeBody { on: boolean }
/** The plain-language mandate: one sentence, parsed into a preview only (nothing saved). */
export interface SentenceBody { text: string }
export type Empty = Record<string, never>;
export interface Bodies { agents: AgentsBody; "agents/active": ActivateBody; mandate: MandateBody; "mandate/parse": SentenceBody; "reduce-only": BrakeBody; "tg-link": Empty; status: Empty }

export interface SchemaCtx { nowMs: number; network: Network; /** Venues this build serves; all of AGENT_VENUES when unset. */ allowedVenues?: readonly AgentVenue[] }
/** `detail` is a fixed reason word from the mandate parser, never a piece of the input. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; status: 400; error: string; detail?: string };

export const TICKET_MAX_CHARS = 512;
export const ACCOUNT_INDEX_MAX = 9;
const TICKET_RE = /^[A-Za-z0-9._-]+$/;
const SIG_RE = /^0x[0-9a-fA-F]{130}$/;
const KEY_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_KEY_RE = /^0x0+$/;

const bad = (error: string): { ok: false; status: 400; error: string } => ({ ok: false, status: 400, error });
const good = <T>(value: T): Parsed<T> => ({ ok: true, value });
/** The subscription tag from an optional `subSecret`: absent = undefined; a 32-byte non-zero hex secret gives
 *  keccak256(secret) (lowercase); anything else = null. Only the tag leaves this function. */
function subTagOf(v: unknown): `0x${string}` | undefined | null {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !KEY_RE.test(v) || ZERO_KEY_RE.test(v)) return null;
  return subscriptionTagOf(v.toLowerCase() as `0x${string}`).toLowerCase() as `0x${string}`;
}

/** Own keys of `o` are a subset of `allowed` (a null-prototype view: "__proto__" and "constructor" are just names). */
function onlyKeys(o: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(o);
  if (keys.length > allowed.length) return false;
  for (const k of keys) if (!allowed.includes(k)) return false;
  return true;
}
const own = (o: Record<string, unknown>, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** The raw body as a plain JSON object, or null. `emptyOk`: an empty body counts as `{}` (routes with no required field). */
function objectOf(raw: string, emptyOk: boolean): Record<string, unknown> | null {
  if (raw === "") return emptyOk ? {} : null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function venueOf(v: unknown, ctx: SchemaCtx): AgentVenue | null {
  if (typeof v !== "string" || !(AGENT_VENUES as readonly string[]).includes(v)) return null;
  if (ctx.allowedVenues && !ctx.allowedVenues.includes(v as AgentVenue)) return null;
  return v as AgentVenue;
}

function agents(raw: string, ctx: SchemaCtx): Parsed<AgentsBody> {
  const o = objectOf(raw, false);
  if (!o) return bad("bad_body");
  if (!onlyKeys(o, ["venue", "accountIndex", "subSecret", "subTag"])) return bad("unknown_field");
  if (own(o, "subTag") !== undefined) return bad("sub_tag_refused");
  const venue = venueOf(own(o, "venue"), ctx);
  if (!venue) return bad("bad_venue");
  const ai = own(o, "accountIndex");
  if (ai !== undefined) return bad("bad_account_index");
  const tag = subTagOf(own(o, "subSecret"));
  if (tag === null) return bad("bad_sub_secret");
  return good(tag === undefined ? { venue } : { venue, subTag: tag });
}

function activate(raw: string): Parsed<ActivateBody> {
  const o = objectOf(raw, false);
  if (!o) return bad("bad_body");
  if (!onlyKeys(o, ["ticket", "signature", "reqKey"])) return bad("unknown_field");
  const ticket = own(o, "ticket"), signature = own(o, "signature"), reqKey = own(o, "reqKey");
  if (typeof ticket !== "string" || ticket.length === 0 || ticket.length > TICKET_MAX_CHARS || !TICKET_RE.test(ticket)) return bad("bad_ticket");
  if (typeof signature !== "string" || !SIG_RE.test(signature)) return bad("bad_signature");
  if (typeof reqKey !== "string" || !KEY_RE.test(reqKey) || ZERO_KEY_RE.test(reqKey)) return bad("bad_req_key");
  return good({ ticket, signature: signature as `0x${string}`, reqKey: reqKey.toLowerCase() as `0x${string}` });
}

function mandate(raw: string, ctx: SchemaCtx): Parsed<MandateBody> {
  const o = objectOf(raw, false);
  if (!o) return bad("bad_body");
  if (!onlyKeys(o, ["template", "params", "subSecret", "subTag"])) return bad("unknown_field");
  if (own(o, "subTag") !== undefined) return bad("sub_tag_refused");
  const template = own(o, "template");
  if (typeof template !== "string" || !(MANDATE_KINDS as readonly string[]).includes(template)) return bad("bad_template");
  const tag = subTagOf(own(o, "subSecret"));
  if (tag === null) return bad("bad_sub_secret");
  try {
    const m = parseMandate(template as TemplateId, own(o, "params"), ctx.nowMs, ctx.network);
    return good(tag === undefined ? { template: template as TemplateId, mandate: m } : { template: template as TemplateId, mandate: m, subTag: tag });
  } catch (e) {
    if (e instanceof ParseError) return { ...bad("bad_params"), detail: e.reason };
    throw e;
  }
}

function sentence(raw: string): Parsed<SentenceBody> {
  const o = objectOf(raw, false);
  if (!o) return bad("bad_body");
  if (!onlyKeys(o, ["text"])) return bad("unknown_field");
  const text = own(o, "text");
  if (typeof text !== "string" || text.trim().length === 0 || text.length > SENTENCE_MAX_CHARS) return bad("bad_text");
  return good({ text });
}

function brake(raw: string): Parsed<BrakeBody> {
  const o = objectOf(raw, true);
  if (!o) return bad("bad_body");
  if (!onlyKeys(o, ["on"])) return bad("unknown_field");
  const on = own(o, "on");
  if (on === undefined) return good({ on: true }); // the brake is on unless the owner says otherwise
  if (typeof on !== "boolean") return bad("bad_on");
  return good({ on });
}

function empty(raw: string): Parsed<Empty> {
  const o = objectOf(raw, true);
  if (!o) return bad("bad_body");
  if (Object.keys(o).length !== 0) return bad("unknown_field");
  return good({});
}

/** (route, raw body) -> the route's closed struct, or a 400 with a fixed error word (never an echo of the input). */
export function parseBody<R extends Route>(route: R, raw: string, ctx: SchemaCtx): Parsed<Bodies[R]> {
  let r: Parsed<unknown>;
  switch (route as Route) {
    case "agents": r = agents(raw, ctx); break;
    case "agents/active": r = activate(raw); break;
    case "mandate": r = mandate(raw, ctx); break;
    case "mandate/parse": r = sentence(raw); break;
    case "reduce-only": r = brake(raw); break;
    case "tg-link": r = empty(raw); break;
    case "status": r = raw === "" ? good({}) : bad("bad_body"); break;
    default: r = bad("bad_route");
  }
  return r as Parsed<Bodies[R]>;
}
