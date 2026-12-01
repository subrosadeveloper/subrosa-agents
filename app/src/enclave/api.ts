// HTTP API (hono). One admission step decides everything about a /v1/masters/:master request from one lookup: does
// this master have a seat (seats.ts)?
//
//   Owner (a seat exists): every route. Authenticated by the request MAC alone, never by a signature recovery:
//     x-subrosa-mac = HMAC-SHA256(reqKey, "subrosa-req-v2\n" + method + "\n" + path + "\n" + sha256(body) + "\n" +
//     ts + "\n" + epoch), with headers x-subrosa-ts and x-subrosa-epoch. Checks, in order: the MAC; the epoch (this
//     boot and this seat); |now - ts| <= 60 s; ts above the start-time floor and the seat's ring floor; the replay
//     ring; the body schema; the seat's own bucket. A request with a correct MAC that fails a freshness check gets
//     401 stale_ts carrying the enclave time, the epoch and the floor, and succeeds on its next try. The epoch is
//     "<boot>.<seat nonce>.<generation>": nothing sent under another boot, to an earlier seat of the same master, or
//     refused for a timestamp ahead of the window can be accepted later.
//   Newcomer (no seat; every stranger): POST /agents and POST /agents/active only, each paid from the global
//     newcomer bucket before anything else, then parsed, then authenticated by an EIP-191 signature of the master
//     over `${method}\n${path}\n${sha256(body)}\n${tsMs}` (headers x-subrosa-ts, x-subrosa-sig). Any other route: 401.
//
// Asking for an agent key stores nothing: the key is derived and the reply carries a ticket. A seat is written at
// one point only, after the venue confirmed the approval (VenueConfirmer; there is no venue without a confirm).
// No route returns key bytes (R1); errors are generic. The enclave has no withdraw, transfer or revoke route: exits
// go wallet -> relayer or chain directly (R7), and nothing here can gate or delay one.
import { sentenceParserFromEnv, type SentenceParser } from "../mandate/sentence";
import { PROVIDER_UNSET } from "../mandate/proposer";
import type { PlanGate, TagBook } from "./subscription";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { isAddress, recoverMessageAddress, verifyTypedData } from "viem";
import { splitSig } from "../../../sdk/src/sig";
import type { Network } from "../mandate/markets";
import { buildApprovalAt, MAX_AGENT_DAYS } from "../venues/hyperliquid";
import { sha256Hex } from "./canon";
import { AUTH_WINDOW_MS, DEFAULT_LIMITS, NEWCOMER_UNITS, type ApiLimits } from "./limits";
import { regionMiddleware, type RegionConfig } from "../region";
import { EXPIRY_WARN_MS, type Runner } from "./runner";
import { cors } from "../cors";
import { parseBody, ROUTES, type Bodies, type Route } from "./schema";
import { fromUtf8, utf8, type Sealer } from "./sealer";
import { Bucket, TICKET_SKEW_MS, TICKET_TTL_MS, type Seat } from "./seats";
import { AGENT_VENUES, type AgentVenue, type KeyVault } from "./vault";

export { AUTH_WINDOW_MS };
export const LINK_CODE_MS = 10 * 60_000;
export const LINK_CODE_LEN = 10;
/** r2-enclave-05: a few bot reads per link per hour, each served from a snapshot at most an hour old. */
export const LINK_STATUS_PER_HOUR = 6;
export const LINK_SNAPSHOT_MS = 3_600_000;
export type PositionsBucket = "none" | "1-3" | "4+";
export type DrawdownBucket = "none" | "under 1%" | "1-5%" | "over 5%";
export type KeyState = "ok" | "this week" | "expired";
export const positionsBucket = (n: number): PositionsBucket => (n <= 0 ? "none" : n <= 3 ? "1-3" : "4+");
export function drawdownBucket(peak: number, last: number): DrawdownBucket {
  if (!(peak > 0) || !(last < peak)) return "none";
  const dd = (peak - last) / peak;
  return dd < 0.01 ? "under 1%" : dd <= 0.05 ? "1-5%" : "over 5%";
}
const DAY_MS = 86_400_000;
/** r3-enclave-02: the bot's key state is judged once per UTC day, at the day's start, against a per-key threshold fixed
 *  by a sealed secret: "this week" from a point uniform in [validUntil - 8 d, validUntil - 6 d], "expired" from a point
 *  uniform in [validUntil, validUntil + 1 d]. A flip lands on a UTC midnight and moves the key's public valid_until by
 *  days, never hours. `jitter` gives two fractions in [0, 1). The website shows the exact expiry. */
export function keyState(validUntilMs: number, t: number, jitter: [number, number] = [0.5, 0]): KeyState {
  const day = Math.floor(t / DAY_MS) * DAY_MS;
  const warnAt = validUntilMs - 8 * DAY_MS + jitter[0] * 2 * DAY_MS, expiredAt = validUntilMs + jitter[1] * DAY_MS;
  return day >= expiredAt ? "expired" : day >= warnAt ? "this week" : "ok";
}
/** No 0/O, 1/I/l: a code read off a screen and typed into Telegram must not be misread. */
export const LINK_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const newLinkCode = (): string => Array.from({ length: LINK_CODE_LEN }, () => LINK_CODE_ALPHABET[randomInt(LINK_CODE_ALPHABET.length)]).join("");

/** What the master signed for its agent on a venue, as the venue wants it. */
export interface Approval { body: unknown; signature: `0x${string}`; validUntilMs: number }
/** Every venue confirms an approval before a seat exists: Hyperliquid accepted the master's signed approveAgent for
 *  this agent (one agent per HL venue). */
export interface VenueConfirmer {
  confirm(venue: AgentVenue, master: `0x${string}`, agentId: string, approval: Approval): Promise<{ ok: boolean; code?: string }>;
}
export interface AdmissionStats { newcomerUnits: number; relayTokens: number; epochBoot: string }

export interface ApiDeps {
  /** Exact web origins allowed to call this API from a browser (todo 29 gap 6); none when unset. */
  corsOrigins?: readonly string[];
  vault: KeyVault; runner: Runner; sealer: Sealer; network: Network; version: string;
  composeHash: () => Promise<string>; confirm: VenueConfirmer;
  /** The only clock the API reads (main.ts injects the process clock; tests inject a fixed one). */
  now: () => number;
  allowedVenues?: AgentVenue[];
  limits?: Partial<ApiLimits>;
  /** RC17: the region gate for new strategies (agents, mandate). Required: an ungated build cannot be wired by accident.
   *  Never mounted on reduce-only, status, tg-link or the bot link routes; the enclave has no exit route at all. */
  region: RegionConfig;
  /** Counting hooks: every signature recovery, typed-data verification and derivation in a request goes through
   *  these, so a test counts the work instead of inferring it. Defaults: viem, and no counter. */
  recover?: (a: { message: string; signature: `0x${string}` }) => Promise<string>;
  verifyTyped?: (a: Parameters<typeof verifyTypedData>[0]) => Promise<boolean>;
  work?: (kind: "derive" | "loop", n: number) => void;
  /** This boot's half of the epoch every owner request names (random by default; tests fix it). */
  bootId?: string;
  /** Called once with a reader of the global counters (tests and metrics; never a key or a master). */
  onStats?: (read: () => AdmissionStats) => void;
  /** Alert lines (console.log by default). Never given a key, a signature or a master address. */
  logLine?: (s: string) => void;
  /** Plan limits (Solo / Plus) where an account or a mandate is opened; absent until the router is live and read. */
  plans?: PlanGate;
  /** Sealed master -> subscription tag (D79). A tag is sealed only once its master has a seat; unset = no tag kept. */
  tags?: TagBook;
  /** The plain-language mandate parser (the enclave LLM); unset = no provider, the route answers llm_provider_unset. */
  sentence?: SentenceParser;
}

/** Sealed: linkId -> master only. r2-enclave-06: link codes live in memory (10 minutes; a restart just drops them). */
interface Links { links: Record<string, string> }

const json = (o: unknown) => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
const hashOk = (token: string | undefined, sealedHex: string | null): boolean => {
  if (!token || !sealedHex) return false;
  const a = Buffer.from(sha256Hex(token).slice(2), "hex"), b = Buffer.from(sealedHex, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
};

export async function sealTokenHashes(sealer: Sealer, env: { operator?: string; bot?: string }): Promise<void> {
  if (env.operator && !(await sealer.has("config/operator-token"))) await sealer.seal("config/operator-token", utf8(env.operator));
  if (env.bot && !(await sealer.has("config/bot-token"))) await sealer.seal("config/bot-token", utf8(env.bot));
}

const SIG_RE = /^0x[0-9a-fA-F]{130}$/;
const MAC_RE = /^[0-9a-f]{64}$/;
const TS_RE = /^[0-9]{1,16}$/;
const EPOCH_RE = /^[0-9a-f]{1,32}\.[0-9a-f]{8}\.[0-9a-f]{1,13}$/;
const MASTERS_PREFIX = "/v1/masters/";
const ROUTE_METHOD: Record<Route, "GET" | "POST"> = { agents: "POST", "agents/active": "POST", mandate: "POST", "mandate/parse": "POST", "reduce-only": "POST", "tg-link": "POST", status: "GET" };

/** What the admission step hands a handler: the class, the seat (owners), and the parsed body. Never a raw field. */
/** keyless: a seated master whose owner check failed, served on the stranger's path and refused at its end (ADM-2). */
interface Admitted<R extends Route = Route> { cls: "owner" | "newcomer"; seat: Seat | null; keyless: boolean; master: `0x${string}`; route: R; path: string; raw: string; t: number; body: Bodies[R] }

export function buildApi(d: ApiDeps): Hono {
  const now = d.now;
  const lim: ApiLimits = { ...DEFAULT_LIMITS, ...d.limits };
  const seats = d.vault.seats;
  const logLine = d.logLine ?? ((x: string) => console.log(x));
  const recover = d.recover ?? ((a: { message: string; signature: `0x${string}` }) => recoverMessageAddress(a));
  const verifyTyped = d.verifyTyped ?? ((a: Parameters<typeof verifyTypedData>[0]) => verifyTypedData(a));
  const work = d.work ?? (() => {});
  // The global counters. All are read on the newcomer path only (and by a request that failed an owner's MAC on the
  // two agents routes, so the answer never says whether an address has a seat).
  const t0 = now();
  const newcomer = new Bucket(lim.newcomerBurst, lim.newcomerUnitsPerMin / 60_000, t0);
  const relay = new Bucket(lim.relaysPerMin, lim.relaysPerMin / 60_000, t0);
  let lastRefusedAlertMs = Number.NEGATIVE_INFINITY, refusedSince = 0;
  const boot = d.bootId ?? randomBytes(8).toString("hex");
  /** Nothing an owner sent at or before the start is accepted after it (and nothing sent under another boot at all). */
  const startFloor = t0;
  /** The epoch an owner's request must name: this boot, this seat, and the seat's generation (below). */
  const epochOf = (s: Seat): string => `${boot}.${s.nonce}.${s.gen.toString(16)}`;
  d.onStats?.(() => ({ newcomerUnits: newcomer.units(now()), relayTokens: relay.units(now()), epochBoot: boot }));
  /** Masters with an activation's venue call in flight (newcomers only; an entry lives for that one call). */
  const activating = new Set<string>();

  const limited = (c: Context, waitMs = 1_000) => c.json({ error: "rate_limited" }, 429, { "retry-after": String(Math.max(1, Math.ceil(waitMs / 1_000))) });
  const unauthorized = (c: Context) => c.json({ error: "unauthorized" }, 401);
  /** D39: a newcomer is refused with retry-after, and one alert line a minute says how many were. */
  const refuseNewcomer = (c: Context, t: number, why: "newcomer_bucket" | "relay_bucket", waitMs: number) => {
    refusedSince++;
    if (t - lastRefusedAlertMs >= 60_000 || t < lastRefusedAlertMs) { logLine(`ALERT newcomers_refused: ${why} is spent (${refusedSince} refused since the last line)`); lastRefusedAlertMs = t; refusedSince = 0; }
    return limited(c, waitMs);
  };

  let links: Links | null = null;
  const loadLinks = async (): Promise<Links> => (links ??= (await d.sealer.has("links/index")) ? { links: JSON.parse(fromUtf8(await d.sealer.unseal("links/index"))).links ?? {} } : { links: {} });
  // one live code per seat (seat.linkCode), so this map holds at most one entry per seat plus codes of reaped seats
  // until they expire; all live LINK_CODE_MS, so insertion order is expiry order
  const codes = new Map<string, { master: string; expMs: number }>();
  const snapshots = new Map<string, { atMs: number; body: Record<string, unknown> }>();
  const linkReads = new Map<string, { hour: number; n: number }>();
  // r3-enclave-02: key states per link, computed once per UTC day
  const keyDays = new Map<string, { day: number; keys: { venue: string; state: KeyState }[] }>();
  let keySalt: Buffer | null = null;
  const loadKeySalt = async (): Promise<Buffer> => {
    if (keySalt) return keySalt;
    if (!(await d.sealer.has("config/key-state-salt"))) await d.sealer.seal("config/key-state-salt", new Uint8Array(randomBytes(32)));
    return (keySalt = Buffer.from(await d.sealer.unseal("config/key-state-salt")));
  };
  const jitterOf = (salt: Buffer, master: string, venue: string, validUntilMs: number): [number, number] => {
    const h = createHmac("sha256", salt).update(`${master}|${venue}|${validUntilMs}`).digest();
    return [h.readUInt32BE(0) / 2 ** 32, h.readUInt32BE(4) / 2 ** 32];
  };
  const dropCode = (code: string) => { const e = codes.get(code); if (e) { codes.delete(code); const s = seats.get(e.master); if (s && s.linkCode === code) s.linkCode = null; } };
  const saveLinks = async () => d.sealer.seal("links/index", utf8(JSON.stringify(links)));
  const sealedHash = async (name: string) => ((await d.sealer.has(name)) ? fromUtf8(await d.sealer.unseal(name)) : null);
  const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "");

  const app = new Hono();
  app.use("*", cors(d.corsOrigins ?? [])); // first: a preflight is answered before any auth or limit runs
  app.onError((_e, c) => c.json({ error: "internal" }, 500));
  app.notFound((c) => c.json({ error: "not_found" }, 404));

  app.get("/v1/health", async (c) => c.json({ ok: true, version: d.version, composeHash: await d.composeHash().catch(() => ""), now: now() }));

  /** The owner check: one HMAC, then freshness, then the ring. Synchronous: nothing can interleave with it. */
  const ownerAuth = (seat: Seat, c: Context, path: string, raw: string, t: number): "ok" | "no" | "stale" => {
    const mac = c.req.header("x-subrosa-mac") ?? "", tsH = c.req.header("x-subrosa-ts") ?? "", ep = c.req.header("x-subrosa-epoch") ?? "";
    if (!MAC_RE.test(mac) || !TS_RE.test(tsH) || !EPOCH_RE.test(ep)) return "no";
    const ts = Number(tsH);
    const want = createHmac("sha256", seat.reqKey).update(`subrosa-req-v2\n${c.req.method}\n${path}\n${sha256Hex(raw)}\n${ts}\n${ep}`).digest();
    if (!timingSafeEqual(want, Buffer.from(mac, "hex"))) return "no";
    // only the key holder gets past here
    if (ep !== epochOf(seat)) return "stale";
    // Stamped ahead of the window: it would become acceptable by itself once the clock reaches it, after its sender
    // has already retried. The seat's generation moves on, so this request (it names the old one) never passes.
    if (ts - t > AUTH_WINDOW_MS) { seat.gen++; return "stale"; }
    if (t - ts > AUTH_WINDOW_MS || ts <= startFloor || ts <= seat.floor) return "stale";
    work("loop", seat.ringN);
    // the tag is the MAC's first 32 bits; the ring holds numbers, not strings
    return seat.once(ts, parseInt(mac.slice(0, 8), 16)) ? "ok" : "no";
  };

  // ---- admission: the one step in front of every master route ----
  app.use(`${MASTERS_PREFIX}:master/*`, async (c, next) => {
    const path = new URL(c.req.url).pathname;
    const rest = path.slice(MASTERS_PREFIX.length), cut = rest.indexOf("/");
    const master = (cut < 0 ? rest : rest.slice(0, cut)).toLowerCase() as `0x${string}`;
    const route = (cut < 0 ? "" : rest.slice(cut + 1)) as Route;
    if (!ROUTES.includes(route) || ROUTE_METHOD[route] !== c.req.method) return c.json({ error: "not_found" }, 404);
    if (!/^0x[0-9a-f]{40}$/.test(master) || !isAddress(master, { strict: false })) return unauthorized(c);
    // size bound, before anything is authenticated; a body is read at most bodyMaxBytes + one chunk
    const len = Number(c.req.header("content-length") ?? "0");
    if (!Number.isFinite(len) || len > lim.bodyMaxBytes) return c.json({ error: "body_too_large" }, 413);
    let raw = "";
    if (c.req.method !== "GET" && c.req.raw.body) {
      const reader = c.req.raw.body.getReader(), parts: Uint8Array[] = [];
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.byteLength;
        if (n > lim.bodyMaxBytes) { await reader.cancel().catch(() => {}); return c.json({ error: "body_too_large" }, 413); }
        parts.push(value);
      }
      raw = Buffer.concat(parts).toString("utf8");
    }
    const t = now();
    const agentsRoute = route === "agents" || route === "agents/active";
    const units = route === "agents" ? NEWCOMER_UNITS.agents : NEWCOMER_UNITS.active;
    let keyless = false;
    const seat = seats.get(master) ?? null; // the class: nothing in the body or the headers can change it
    if (seat) {
      const a = ownerAuth(seat, c, path, raw, t);
      if (a === "stale") return c.json({ error: "stale_ts", now: t, epoch: epochOf(seat), after: Math.max(startFloor, seat.floor) }, 401);
      if (a === "no") {
        // not the key holder. On the agents routes it takes the stranger's whole path (the same units, body parse,
        // region gate, ticket checks and signature recovery) and is refused only where a stranger with a valid
        // signature would go on, so nothing a keyless caller sees says whether this address has a seat (ADM-2)
        if (!agentsRoute) return unauthorized(c);
        if (!newcomer.take(units, t)) return refuseNewcomer(c, t, "newcomer_bucket", newcomer.waitMs(units, t));
        keyless = true;
      }
    } else {
      if (!agentsRoute) return unauthorized(c);
      if (!newcomer.take(units, t)) return refuseNewcomer(c, t, "newcomer_bucket", newcomer.waitMs(units, t));
    }
    const p = parseBody(route, raw, { nowMs: t, network: d.network, allowedVenues: d.allowedVenues });
    if (!p.ok) return c.json(p.detail ? { error: p.error, detail: p.detail } : { error: p.error }, 400);
    const adm: Admitted = { cls: seat && !keyless ? "owner" : "newcomer", seat: keyless ? null : seat, keyless, master, route, path, raw, t, body: p.value };
    c.set("adm" as never, adm as never);
    await next();
  });
  const admitted = <R extends Route>(c: Context): Admitted<R> => c.get("adm" as never) as Admitted<R>;

  /** A newcomer's request signature: one recovery. The body hash is signed, so it binds every field (reqKey too). */
  const signedByMaster = async (c: Context, a: Admitted): Promise<boolean> => {
    const tsH = c.req.header("x-subrosa-ts") ?? "", sig = c.req.header("x-subrosa-sig") ?? "";
    if (!TS_RE.test(tsH) || !SIG_RE.test(sig) || Math.abs(a.t - Number(tsH)) > AUTH_WINDOW_MS) return false;
    let who = "";
    try { who = await recover({ message: `${c.req.method}\n${a.path}\n${sha256Hex(a.raw)}\n${Number(tsH)}`, signature: sig.toLowerCase() as `0x${string}` }); } catch { who = ""; }
    return who.toLowerCase() === a.master;
  };

  /** The agent and its approval for (master, venue, t): a pure function of its inputs and the enclave root (one derivation). */
  /** Seals a seated master's subscription tag (only called once a seat exists). A repeat of the sealed tag seals
   *  nothing (D81: it only re-writes the reporter's copy if that is missing); a failed seal is one alert line and the
   *  request goes on: the plan check then reads what is sealed. */
  const keepTag = async (master: `0x${string}`, tag: `0x${string}`): Promise<void> => {
    if (!d.tags) return;
    try { if ((await d.tags.get(master)) !== tag) await d.tags.put(master, tag); else await d.tags.mirror?.(master, tag); }
    catch { logLine("ALERT sub_tag_seal_failed"); }
  };

  const approvalFor = (master: `0x${string}`, venue: AgentVenue, t: number, accountIndex: number | undefined) => {
    work("derive", 1);
    const id = seats.agentId(master, venue, t);
    const ap = buildApprovalAt(master, id as `0x${string}`, t, seats.approvalEntropy(master, venue, t), d.network);
    return { id, body: ap.action, typedData: ap.typedData, validUntilMs: ap.validUntilMs };
  };

  // Asks for an agent key. Stores nothing: the reply is a pure function of the request, the clock and the root.
  app.post(`${MASTERS_PREFIX}:master/agents`, regionMiddleware("agents", d.region), async (c) => {
    const a = admitted<"agents">(c), { venue, accountIndex, subTag } = a.body;
    let t = a.t;
    if (a.seat) {
      if (!a.seat.ask.take(1, a.t)) return limited(c, a.seat.ask.waitMs(1, a.t));
      const cur = a.seat.venues[venue];
      if (cur && cur.t >= t) t = cur.t + 1; // a renewal's agent is always newer than the one it replaces
      if (subTag) await keepTag(a.master, subTag); // an owner: a seat exists, so the tag may be sealed
    } else if (!(await signedByMaster(c, a)) || a.keyless) return unauthorized(c);
    const ap = approvalFor(a.master, venue, t, accountIndex);
    // a newcomer's tag rides in the HMAC-bound ticket to the activation's plan check; nothing is sealed before a seat
    const ticket = seats.issueTicket(!a.seat && subTag ? { master: a.master, venue, t, subTag } : { master: a.master, venue, t, accountIndex });
    return c.json(json({ agentAddress: ap.id, typedData: ap.typedData, ticket, validUntilMs: ap.validUntilMs }));
  });

  // Activates what a ticket names. The seat is written only after the venue confirmed the approval.
  app.post(`${MASTERS_PREFIX}:master/agents/active`, regionMiddleware("agents", d.region), async (c) => {
    const a = admitted<"agents/active">(c), t = a.t, master = a.master;
    const tk = seats.readTicket(a.body.ticket);
    if (!tk || tk.master !== master || (d.allowedVenues && !d.allowedVenues.includes(tk.venue))) return c.json({ error: "bad_ticket" }, 400);
    if (tk.t < t - TICKET_TTL_MS || tk.t > t + TICKET_SKEW_MS) return c.json({ error: "ticket_expired" }, 400);
    const venue = tk.venue, seat = a.seat;
    if (seat) {
      const cur = seat.venues[venue];
      if (cur && tk.t <= cur.t) return c.json({ error: "ticket_used" }, 409);
      if (seat.busy) return c.json({ error: "busy" }, 409);
      if (!seat.act.take(1, t)) return limited(c, seat.act.waitMs(1, t));
    } else if (!(await signedByMaster(c, a)) || a.keyless) return unauthorized(c);
    const ap = approvalFor(master, venue, tk.t, tk.accountIndex);
    if (ap.typedData) {
      const ok = await verifyTyped({ ...(ap.typedData as Parameters<typeof verifyTypedData>[0]), address: master, signature: a.body.signature }).catch(() => false);
      if (!ok) return c.json({ error: "bad_signature" }, 400);
    }
    // Overview §7: opening a strategy account needs a plan with room for it (only after the caller is authenticated)
    if (!seat && d.plans) {
      const why = await d.plans.gate(master, t, { kind: "account" }, tk.subTag);
      if (why) return c.json({ error: why }, 402);
    }
    // an opening the plan let in that stops before its seat exists no longer counts against the plan
    const unplan = () => { if (!seat) d.plans?.release?.(master); };
    // from here to the venue call there is no await: the checks and the reservation are one turn
    const t1 = now();
    if (seat) {
      if (seats.get(master) !== seat || seat.busy) return c.json({ error: "busy" }, 409);
      seat.busy = true;
    } else {
      if (seats.has(master) || activating.has(master)) { unplan(); return c.json({ error: "busy" }, 409); }
      if (!relay.take(1, t1)) { unplan(); return refuseNewcomer(c, t1, "relay_bucket", relay.waitMs(1, t1)); }
      if (!seats.reserve(t1)) { unplan(); return c.json({ error: "at_capacity" }, 503, { "retry-after": "60" }); }
      activating.add(master);
    }
    let r: { ok: boolean; code?: string };
    try { r = await d.confirm.confirm(venue, master, ap.id, { body: ap.body, signature: a.body.signature, validUntilMs: ap.validUntilMs }); }
    catch { r = { ok: false, code: "venue_error" }; }
    // one turn again: the outcome and the seat change
    if (seat) seat.busy = false; else activating.delete(master);
    if (!r.ok) {
      if (!seat) { seats.release(); unplan(); }
      return c.json({ error: "venue_rejected", code: typeof r.code === "string" ? r.code.slice(0, 40) : "venue_error" }, 502);
    }
    const s = seats.admit(master, venue, tk.accountIndex === undefined ? { t: tk.t, id: ap.id, validUntilMs: ap.validUntilMs } : { t: tk.t, id: ap.id, validUntilMs: ap.validUntilMs, accountIndex: tk.accountIndex },
      Buffer.from(a.body.reqKey.slice(2), "hex"), now(), !seat);
    const fresh = !d.runner.master(master);
    d.runner.ensureMaster(master);
    await Promise.all(fresh ? [seats.save(master), d.runner.save(master)] : [seats.save(master)]);
    if (!seat) {
      // the seat exists now: seal the plan's account set (DRV-L2) and the tag the newcomer named
      if (d.plans?.commit) await d.plans.commit(master).catch(() => logLine("ALERT plan_accounts_seal_failed"));
      if (tk.subTag) await keepTag(master, tk.subTag as `0x${string}`);
    }
    return c.json({ ok: true, epoch: epochOf(s), validUntilMs: ap.validUntilMs });
  });

  // ---- owner routes: a newcomer never gets here (admission answered 401) ----
  app.post(`${MASTERS_PREFIX}:master/mandate`, regionMiddleware("mandate", d.region), async (c) => {
    const a = admitted<"mandate">(c), s = a.seat!;
    if (!s.req.take(1, a.t)) return limited(c, s.req.waitMs(1, a.t));
    if (!s.write.take(1, a.t)) return limited(c, s.write.waitMs(1, a.t));
    if (a.body.subTag) await keepTag(a.master, a.body.subTag);
    if (d.plans) {
      const why = await d.plans.gate(a.master, a.t, { kind: "mandate", template: a.body.mandate.template });
      if (why) return c.json({ error: why }, 402);
    } else if (a.body.mandate.template === "custom") {
      // custom mandates are a Plus feature (Overview 149): with no plan gate to read, fail closed
      return c.json({ error: "plan_custom_mandate" }, 402);
    }
    await d.runner.setMandate(a.master, a.body.mandate);
    return c.json({ mandateHash: a.body.mandate.hash });
  });

  // The plain-language mandate (Overview 34): one sentence -> the parsed rules, for the user to read and confirm. It
  // saves nothing; the confirmed object goes through the mandate route above (strict parser and plan gate again).
  app.post(`${MASTERS_PREFIX}:master/mandate/parse`, regionMiddleware("mandate", d.region), async (c) => {
    const a = admitted<"mandate/parse">(c), s = a.seat!;
    if (!s.req.take(1, a.t)) return limited(c, s.req.waitMs(1, a.t));
    if (!s.write.take(1, a.t)) return limited(c, s.write.waitMs(1, a.t));
    const r = await (d.sentence ?? sentenceParserFromEnv({})).parse(a.body.text, d.network, a.t);
    if (!r.ok) return c.json({ error: r.error, ...(r.field ? { field: r.field } : {}) }, r.error === PROVIDER_UNSET ? 503 : 422);
    return c.json(r.preview);
  });

  // The user's own brake: on by default; {on:false} lifts it, and only this owner can. Engaging it is never counted
  // or refused; a repeat of the current value seals nothing; lifting it (new risk) counts as a state change.
  app.post(`${MASTERS_PREFIX}:master/reduce-only`, async (c) => {
    const a = admitted<"reduce-only">(c), s = a.seat!, on = a.body.on;
    if (!on) {
      if (!s.req.take(1, a.t)) return limited(c, s.req.waitMs(1, a.t));
      if (!s.write.take(1, a.t)) return limited(c, s.write.waitMs(1, a.t));
    }
    const m = d.runner.master(a.master);
    if (m && m.userBrake === on) return c.json({ ok: true });
    await d.runner.setUserBrake(a.master, on);
    return c.json({ ok: true });
  });

  const expiries = (master: string, t: number) => d.vault.records(master).filter((r) => r.validUntilMs !== null).map((r) => ({
    venue: r.venue, validUntilMs: r.validUntilMs!, expired: r.validUntilMs! <= t, expiresSoon: r.validUntilMs! - t <= EXPIRY_WARN_MS,
  }));
  const keysOf = (master: string, t: number) => d.vault.records(master).map((r) => ({
    venue: r.venue, validUntilMs: r.validUntilMs,
    state: r.validUntilMs !== null && r.validUntilMs <= t ? "expired" : "active",
    expiresSoon: r.validUntilMs !== null && r.validUntilMs - t <= EXPIRY_WARN_MS,
  }));
  const positionsOf = (master: string) => {
    const m = d.runner.master(master);
    const out: Record<string, number> = {};
    for (const byV of Object.values(m?.posByVenue ?? {})) for (const [s, u] of Object.entries(byV)) out[s] = (out[s] ?? 0) + u;
    return out;
  };

  app.get(`${MASTERS_PREFIX}:master/status`, async (c) => {
    const a = admitted<"status">(c), s = a.seat!, t = a.t;
    if (!s.req.take(1, t)) return limited(c, s.req.waitMs(1, t));
    const m = d.runner.master(a.master);
    return c.json({ mandateHash: m?.mandate?.hash ?? null, positions: positionsOf(a.master), killed: d.runner.killed(a.master),
      nextRunAt: d.runner.nextRunAt(t), keyExpiries: expiries(a.master, t).filter((k) => k.expiresSoon), keys: keysOf(a.master, t) });
  });

  // r2-enclave-06: a few per seat, one live code per seat (a new one replaces the old), held in memory: a mint seals nothing.
  app.post(`${MASTERS_PREFIX}:master/tg-link`, async (c) => {
    const a = admitted<"tg-link">(c), s = a.seat!, t = a.t;
    if (!s.req.take(1, t)) return limited(c, s.req.waitMs(1, t));
    if (!s.tg.take(1, t)) return limited(c, s.tg.waitMs(1, t));
    if (s.linkCode) dropCode(s.linkCode);
    let cut = 0;
    for (const [k, v] of codes) { if (cut++ >= 4 || v.expMs >= t) break; dropCode(k); }
    const code = newLinkCode();
    codes.set(code, { master: a.master, expMs: t + LINK_CODE_MS });
    s.linkCode = code;
    return c.json({ code });
  });

  // ---- bot routes (bot token, sha256 sealed) ----
  app.use("/v1/links/*", async (c, next) => {
    if (!hashOk(bearer(c), await sealedHash("config/bot-token"))) return c.json({ error: "unauthorized" }, 401);
    await next();
  });
  app.post("/v1/links/redeem", async (c) => {
    const l = await loadLinks(), t = now();
    const code = (await c.req.json().catch(() => ({})))?.code;
    const e = typeof code === "string" ? codes.get(code) : undefined;
    if (!e || e.expMs < t) { if (e) dropCode(code); return c.json({ error: "bad_code" }, 400); }
    dropCode(code);
    const linkId = randomBytes(16).toString("hex");
    l.links[linkId] = e.master;
    await saveLinks();
    return c.json({ linkId });
  });
  app.get("/v1/links/:linkId/status", async (c) => {
    const master = (await loadLinks()).links[c.req.param("linkId")];
    if (!master) return c.json({ error: "not_found" }, 404);
    const linkId = c.req.param("linkId"), t = now();
    // r2-enclave-05: a few reads per link per hour, and only coarse buckets from a snapshot at most an hour old, so the
    // bot host cannot build a series to match against a public venue account. r3-enclave-02: the snapshot belongs to a
    // fixed UTC hour (served until the hour ends, whenever the first read came), key states to a UTC day with a
    // per-key threshold, and the brake state is not sent at all: it would date the user's public exit withdrawal.
    const hourNow = Math.floor(t / LINK_SNAPSHOT_MS), lr = linkReads.get(linkId);
    if (!lr || lr.hour !== hourNow) linkReads.set(linkId, { hour: hourNow, n: 1 });
    else if (lr.n >= LINK_STATUS_PER_HOUR) return limited(c, LINK_SNAPSHOT_MS - (t % LINK_SNAPSHOT_MS));
    else lr.n++;
    const hour = Math.floor(t / LINK_SNAPSHOT_MS) * LINK_SNAPSHOT_MS, day = Math.floor(t / DAY_MS) * DAY_MS;
    let kd = keyDays.get(linkId);
    if (!kd || kd.day !== day) {
      const salt = await loadKeySalt();
      kd = { day, keys: expiries(master, t).map((k) => ({ venue: k.venue, state: keyState(k.validUntilMs, t, jitterOf(salt, master, k.venue, k.validUntilMs)) })) };
      keyDays.set(linkId, kd);
    }
    let snap = snapshots.get(linkId);
    if (!snap || snap.atMs !== hour) {
      const m = d.runner.master(master);
      let open = 0;
      for (const byV of Object.values(m?.posByVenue ?? {})) for (const u of Object.values(byV)) if (Math.abs(u) > 0) open++;
      snap = { atMs: hour, body: { mandate: m?.mandate?.template ?? null, positions: positionsBucket(open),
        drawdown: drawdownBucket(m?.peakEquityUsd ?? 0, m?.lastEquityUsd ?? 0) } };
      snapshots.set(linkId, snap);
    }
    return c.json({ ...snap.body, keys: kd.keys });
  });
  app.delete("/v1/links/:linkId", async (c) => {
    const l = await loadLinks();
    delete l.links[c.req.param("linkId")];
    snapshots.delete(c.req.param("linkId")); keyDays.delete(c.req.param("linkId")); linkReads.delete(c.req.param("linkId"));
    await saveLinks();
    return c.json({ ok: true });
  });

  // ---- operator (D17): reduce-only switch only; it can never touch exits ----
  app.post("/v1/admin/kill", async (c) => {
    if (!hashOk(bearer(c), await sealedHash("config/operator-token"))) return c.json({ error: "unauthorized" }, 401);
    const b = await c.req.json().catch(() => null);
    if (!b || typeof b.on !== "boolean" || typeof b.scope !== "string") return c.json({ error: "bad_request" }, 400);
    const k = d.runner.killSwitch;
    if (b.scope === "global") k.global = b.on;
    else if (isAddress(b.scope)) { if (b.on) k.masters.add(b.scope.toLowerCase()); else k.masters.delete(b.scope.toLowerCase()); }
    else return c.json({ error: "bad_scope" }, 400);
    await d.sealer.seal("config/kill", utf8(JSON.stringify({ global: k.global, masters: [...k.masters] })));
    return c.json({ ok: true });
  });

  return app;
}

/** The real confirmer: approveAgent via Hyperliquid /exchange, confirmed only by the venue's "ok". Every HL venue
 *  (core, trade.xyz, Kinetiq) approves through the same endpoint; the agent is per venue. Never run against a live
 *  venue in tests. */
export function httpConfirmer(net: Network, o: { fetch?: typeof fetch } = {}): VenueConfirmer {
  const f = o.fetch ?? fetch;
  const hl = net === "mainnet" ? "https://api.hyperliquid.xyz" : "https://api.hyperliquid-testnet.xyz";
  return {
    async confirm(venue, _master, _agentId, approval) {
      if (!(AGENT_VENUES as readonly string[]).includes(venue)) return { ok: false, code: "unknown_venue" };
      const sig = splitSig(approval.signature);
      const body = { action: approval.body, nonce: (approval.body as { nonce: number }).nonce, signature: { r: sig.r, s: sig.s, v: parseInt(sig.v, 16) } };
      try {
        const r = await f(`${hl}/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
        const j: any = await r.json().catch(() => null);
        return r.ok && j?.status === "ok" ? { ok: true } : { ok: false, code: `http_${r.status}` };
      } catch { return { ok: false, code: "network" }; }
    },
  };
}
