// HTTP API (hono). Every /v1/masters/* request is signed by the user's master: EIP-191 over
// `${method}\n${path}\n${sha256(body)}\n${tsMs}` (sha256 as 0x-hex of the raw body), headers x-subrosa-ts and
// x-subrosa-sig, 60 s window, each signature accepted once (R9). No route returns key bytes (R1); errors are generic.
// The enclave has no withdraw, transfer or revoke route: exits go wallet -> relayer or chain directly (R7).
// Todo 25: a master that sent a request key (inside its signed /agents call) must also send x-subrosa-mac, an
// HMAC-SHA256 under that key of `${method}\n${path}\n${sha256(body)}\n${tsMs}\n${sig}` (lowercase hex). It is checked
// before any queueing or recovery and only decides cost and order; the signature is still verified on every request.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { isAddress, recoverMessageAddress, verifyTypedData } from "viem";
import { splitSig } from "../../../sdk/src/venues/arcus";
import { ParseError, parseMandate, TEMPLATE_IDS, type TemplateId } from "../mandate/parse";
import type { Network } from "../mandate/markets";
import { buildApproval, MAX_AGENT_DAYS } from "../venues/hyperliquid";
import { assertAccountIndex, keyRequest } from "../venues/arcus";
import { sha256Hex } from "./canon";
import { clientIp, DEFAULT_LIMITS, net48, PENDING_SWEEP_GRACE_MS, PRUNE_BATCH, Windows, type ApiLimits } from "./limits";
import { regionMiddleware, type RegionConfig } from "../region";
import { EXPIRY_WARN_MS, type Runner } from "./runner";
import { cors } from "../cors";
import { fromUtf8, utf8, type Sealer } from "./sealer";
import { AGENT_VENUES, type AgentVenue, type KeyVault } from "./vault";

export const AUTH_WINDOW_MS = 60_000;

// EV-3: only canonical secp256k1 signatures: 0 < r < n, 0 < s <= n/2 (low-s) and v in {27, 28}. Every other spelling
// of the same signature (v as 0/1, the high-s twin) is refused, so the replay set keyed on the signature holds.
const SECP256K1_N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"); // not-a-key: the public secp256k1 curve order n
export function canonicalSig(sig: string): boolean {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) return false;
  const r = BigInt(`0x${sig.slice(2, 66)}`), s = BigInt(`0x${sig.slice(66, 130)}`), v = parseInt(sig.slice(130), 16);
  return r > 0n && r < SECP256K1_N && s > 0n && s <= SECP256K1_N >> 1n && (v === 27 || v === 28);
}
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

/** Posts the user's signed approval to the venue (09 posts it; never the enclave's own signature). */
export interface VenuePoster {
  post(venue: AgentVenue, master: `0x${string}`, pending: unknown, signature: `0x${string}`): Promise<{ ok: boolean; code?: string }>;
}

export interface ApiDeps {
  /** Exact web origins allowed to call this API from a browser (todo 29 gap 6); none when unset. */
  corsOrigins?: readonly string[];
  vault: KeyVault; runner: Runner; sealer: Sealer; network: Network; version: string;
  composeHash: () => Promise<string>; poster: VenuePoster;
  /** The only clock the API reads (main.ts injects the process clock; tests inject a fixed one). */
  now: () => number;
  allowedVenues?: AgentVenue[];
  /** RC3: request bounds (defaults in limits.ts) and the proxies allowed to name the client in X-Forwarded-For. */
  limits?: Partial<ApiLimits>;
  trustedProxies?: string[];
  /** RC17: the region gate for new strategies (agents, mandate). Required: an ungated build cannot be wired by accident.
   *  Never mounted on reduce-only, status, tg-link or the bot link routes; the enclave has no exit route at all. */
  region: RegionConfig;
  /** The slow lane's timer (setTimeout by default); tests inject a manual one so pacing never depends on wall time. */
  schedule?: (fn: () => void, ms: number) => void;
  /** EIP-191 recovery (viem by default); tests inject a counting wrapper to prove junk never reaches it. */
  recover?: (a: { message: string; signature: `0x${string}` }) => Promise<string>;
  /** Todo 30: alert lines (console.log by default). Never given a key, a signature or a master address. */
  logLine?: (s: string) => void;
}
/** Todo 30: the venues whose live agent earns a key slot: the venue itself accepted the user's signed approval.
 *  rhc-spot is left out on purpose: its activation is posted nowhere, so it would cost a stranger nothing. */
export const SLOT_VENUES: readonly AgentVenue[] = ["hl-tradexyz", "arcus"];
export type RequestKeyState = "armed" | "pending" | "not-armed";

/** Todo 25: the request MAC, constant-time. `key` is the master's request key, `mac` the header (64 lowercase hex). */
export function macOk(key: Buffer, msg: string, mac: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(mac)) return false;
  const want = createHmac("sha256", key).update(msg).digest();
  return timingSafeEqual(want, Buffer.from(mac, "hex"));
}
const REQ_KEYS = "reqkeys/index";
const REQ_KEY_RE = /^0x[0-9a-fA-F]{64}$/;

/** Sealed: linkId -> master only. r2-enclave-06: link codes live in memory (10 minutes; a restart just drops them). */
interface Links { links: Record<string, string> }
export const MAX_LIVE_LINK_CODES = 100_000;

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

export function buildApi(d: ApiDeps): Hono {
  const now = d.now;
  // Todo 33: every map below that a stranger's request can add to is kept in expiry order (an entry is written at
  // the back with a lifetime fixed for its map), and is pruned from the FRONT only, at most PRUNE_BATCH entries a
  // request, stopping at the first live one. A request adds at most one entry to each, so pruning always keeps up
  // and no request walks a map. The table of every such path is in limits.ts ("Complexity audit").
  const seen = new Map<string, number>(); // signature -> expiry; insertion order is expiry order
  type PendingApproval = { venue: AgentVenue; body: unknown; validUntilMs: number; typedData: unknown; atMs: number };
  const pending = new Map<string, PendingApproval>(); // insertion order is age order (a re-request moves to the back)
  const setPending = (k: string, v: PendingApproval) => { pending.delete(k); pending.set(k, v); };
  const lim: ApiLimits = { ...DEFAULT_LIMITS, ...d.limits };
  const win = new Windows();
  const ipOf = (c: Context): string => {
    let peer: string | undefined;
    try { peer = (c.env as any)?.requestIP?.(c.req.raw)?.address; } catch { peer = undefined; }
    return clientIp(c.req.raw, peer, d.trustedProxies ?? []);
  };
  const HOUR = 3_600_000;
  const limited = (c: Context) => c.json({ error: "rate_limited" }, 429);
  let links: Links | null = null;
  const loadLinks = async (): Promise<Links> => (links ??= (await d.sealer.has("links/index")) ? { links: JSON.parse(fromUtf8(await d.sealer.unseal("links/index"))).links ?? {} } : { links: {} });
  const codes = new Map<string, { master: string; expMs: number }>(), codeOf = new Map<string, string>();
  const snapshots = new Map<string, { atMs: number; body: Record<string, unknown> }>();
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
  const dropCode = (code: string) => { const e = codes.get(code); if (e) { codes.delete(code); if (codeOf.get(e.master) === code) codeOf.delete(e.master); } };
  const saveLinks = async () => d.sealer.seal("links/index", utf8(JSON.stringify(links)));
  const sealedHash = async (name: string) => ((await d.sealer.has(name)) ? fromUtf8(await d.sealer.unseal(name)) : null);
  const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "");

  const app = new Hono();
  app.use("*", cors(d.corsOrigins ?? [])); // first: a preflight is answered before any auth or limit runs
  app.onError((_e, c) => c.json({ error: "internal" }, 500));
  app.notFound((c) => c.json({ error: "not_found" }, 404));

  app.get("/v1/health", async (c) => c.json({ ok: true, version: d.version, composeHash: await d.composeHash().catch(() => "") }));

  // ---- r3-enclave-01: a cheap pre-recovery bound. A request naming a master with no live agent (no active key and
  // no runner state) draws on a per-/64, per-/48 and global budget before anything else runs, and is turned away when
  // it is spent. A request naming a live master always reaches its signature check (strangers behind the same gateway
  // address can never block the owner, r2-enclave-04); only its failures are counted, and a failure answers 429 once
  // the budget is spent, so the answer never tells a stranger whether an address is a live master.
  const live = (m: string): boolean => d.vault.hasActive(m) || !!d.runner.master(m);
  // Todo 25: request keys, sealed as one index (master -> key), loaded once and held in memory; never logged or returned.
  let reqKeysP: Promise<Map<string, Buffer>> | null = null;
  const reqKeys = (): Promise<Map<string, Buffer>> => (reqKeysP ??= (async () => {
    const out = new Map<string, Buffer>();
    if (await d.sealer.has(REQ_KEYS)) for (const [m, k] of Object.entries(JSON.parse(fromUtf8(await d.sealer.unseal(REQ_KEYS))) as Record<string, string>)) out.set(m, Buffer.from(k, "hex"));
    return out;
  })().catch((e) => { reqKeysP = null; throw e; }));
  // EV-1t (todo 30): key slots. `reqKeys()` (sealed) is the slot table: master -> key, at most keyedMastersMax.
  //   Who can hold a slot: only a master with a live agent on a SLOT_VENUES venue (approved there, not expired).
  //   What it costs: that funded, venue-approved account, for as long as the slot is held.
  //   Whose requests a held slot can delay: nobody's. A master without one keeps the unkeyed rules and is told so.
  //   What frees a slot: only its own master losing its live agent. There is no age and no reclaim by anyone else.
  // `staged` (memory): a key sent at /agents by a master with no live agent yet, kept for pendingTtlMs like the
  // pending approval it came with. It holds no slot, has no cap (so there is nothing to fill) and changes no request's
  // cost or order: such a master is unkeyed until its agent is live.
  // `inLine` (memory): live masters whose key found every slot held by another live agent, in arrival order.
  //   Who can enter: only a master with a live agent. Whose requests it delays: nobody's.
  const slotUntil = (m: string, t: number): number => d.vault.liveUntil(m, SLOT_VENUES, t);
  const staged = new Map<string, { key: Buffer; atMs: number }>(); // insertion order is age order (a re-send moves to the back)
  const inLine = new Map<string, Buffer>();
  const logLine = d.logLine ?? ((x: string) => console.log(x));
  // The slot table is sealed in the background, one write at a time and always the latest state. A request never
  // waits for it (only /agents and /agents/active do, for their own key), so who is keyed never depends on disk speed.
  let slotsDirty = false, sealing: Promise<void> | null = null;
  const sealSlots = (keys: Map<string, Buffer>): Promise<void> => {
    slotsDirty = true;
    return (sealing ??= (async () => {
      try {
        while (slotsDirty) {
          slotsDirty = false;
          const o: Record<string, string> = {};
          for (const [k, v] of keys) o[k] = v.toString("hex");
          await d.sealer.seal(REQ_KEYS, utf8(JSON.stringify(o)));
        }
      } catch { logLine("ALERT request_key_seal_failed: the key slot table was not saved; it is retried on the next change"); }
      finally { sealing = null; }
    })());
  };
  // A full table is re-checked only after the vault changed or the earliest slot expiry passed, so a request naming a
  // waiting master costs one comparison here, not a scan. Nothing is throttled: when a slot can be free, it is found.
  let sweptVersion = -1, sweptFrom = 0, sweptUntil = 0;
  const sweep = (keys: Map<string, Buffer>, t: number): boolean => {
    if (d.vault.version === sweptVersion && t >= sweptFrom && t < sweptUntil) return false;
    let freed = false, next = Infinity;
    for (const k of keys.keys()) {
      const u = slotUntil(k, t);
      if (u === 0) { keys.delete(k); freed = true; } else if (u < next) next = u;
    }
    for (const k of inLine.keys()) if (slotUntil(k, t) === 0) inLine.delete(k);
    sweptVersion = d.vault.version; sweptFrom = t; sweptUntil = next;
    return freed;
  };
  /** Gives free slots to waiting live masters, first come first served. Returns true when the table changed. */
  const settle = (keys: Map<string, Buffer>, t: number): boolean => {
    let changed = false;
    if (keys.size >= lim.keyedMastersMax && inLine.size > 0) changed = sweep(keys, t);
    while (keys.size < lim.keyedMastersMax && inLine.size > 0) {
      const [w, key] = inLine.entries().next().value as [string, Buffer];
      inLine.delete(w);
      if (slotUntil(w, t) === 0) continue;
      keys.set(w, key); changed = true; sweptVersion = -1;
    }
    return changed;
  };
  /** A live master's key asks for a slot (no await inside: two requests can never both take the last slot).
   *  "armed" when it holds one now; else it waits in line and one alert line is logged. */
  const arm = (keys: Map<string, Buffer>, m: string, key: Buffer, t: number): RequestKeyState => {
    staged.delete(m);
    if (keys.has(m)) { // a rotation: same slot
      if (!keys.get(m)!.equals(key)) { keys.set(m, key); void sealSlots(keys); }
      return "armed";
    }
    const wasWaiting = inLine.has(m);
    inLine.set(m, key); // a re-send keeps its place in line (Map.set on an existing key does not reorder)
    if (settle(keys, t)) void sealSlots(keys);
    if (keys.has(m)) return "armed";
    if (!wasWaiting) logLine(`ALERT request_key_not_armed: every key slot is held by a live agent (slots ${keys.size}/${lim.keyedMastersMax}, waiting ${inLine.size})`);
    return "not-armed";
  };
  /** The request key of a master that holds a slot now (O(1) unless a slot changes hands). */
  const slotKey = async (m: string, t: number): Promise<Buffer | undefined> => {
    const keys = await reqKeys();
    const k = keys.get(m);
    const liveNow = slotUntil(m, t) > 0;
    if (k) {
      if (liveNow) return k;
      keys.delete(m); settle(keys, t); void sealSlots(keys); // its agent is gone: the slot is free at once
      return undefined;
    }
    if (!liveNow) return undefined;
    const st = staged.get(m);
    if (st) return arm(keys, m, st.key, t) === "armed" ? keys.get(m) : undefined; // its agent just went live
    if (inLine.has(m) && settle(keys, t)) { void sealSlots(keys); return keys.get(m); }
    return undefined;
  };
  /** /agents: stores the key. Never refreshes anything a slot depends on. */
  const setReqKey = async (m: string, hex: string, t: number): Promise<RequestKeyState> => {
    const key = Buffer.from(hex.slice(2), "hex");
    const keys = await reqKeys();
    let cut = 0;
    for (const [k, v] of staged) { if (cut++ >= PRUNE_BATCH || t - v.atMs <= lim.pendingTtlMs) break; staged.delete(k); }
    if (slotUntil(m, t) > 0) { const r = arm(keys, m, key, t); await sealing; return r; }
    staged.delete(m); staged.set(m, { key, atMs: t });
    // no live agent yet: nothing is armed. Say now whether a slot would be free, so the page never has to guess.
    if (keys.size >= lim.keyedMastersMax && sweep(keys, t)) { settle(keys, t); void sealSlots(keys); }
    return keys.size + inLine.size >= lim.keyedMastersMax ? "not-armed" : "pending";
  };
  /** /agents/active: the agent is live now, so a staged key asks for its slot. */
  const armStaged = async (m: string, t: number): Promise<RequestKeyState | null> => {
    const keys = await reqKeys();
    const st = staged.get(m);
    if (!st || slotUntil(m, t) === 0) return null;
    const r = arm(keys, m, st.key, t);
    await sealing;
    return r;
  };
  const requestKeyState = async (m: string, t: number): Promise<RequestKeyState | "none"> =>
    (await slotKey(m, t)) ? "armed" : slotUntil(m, t) > 0 ? "not-armed" : staged.has(m) ? "pending" : "none";
  const recover = d.recover ?? ((a: { message: string; signature: `0x${string}` }) => recoverMessageAddress(a));
  const preAuthTake = (c: Context, t: number): boolean => {
    const ip = ipOf(c);
    return win.take(`pa-ip|${ip}`, lim.preAuthPerIpPerMin, 60_000, t)
      && win.take(`pa-48|${net48(ip)}`, lim.preAuthPerNet48PerMin, 60_000, t)
      && win.take("pa-all", lim.preAuthGlobalPerMin, 60_000, t);
  };
  const unauthorized = (c: Context) => {
    if (c.get("liveMaster" as never) && !preAuthTake(c, now())) return limited(c);
    return c.json({ error: "unauthorized" }, 401);
  };
  app.use("/v1/masters/:master/*", async (c, next) => {
    const master = (c.req.param("master") ?? "").toLowerCase();
    if (!isAddress(master)) return c.json({ error: "unauthorized" }, 401);
    // a master holding a key slot (todo 30: it has a live agent) is judged by its MAC (below), never by budgets
    // strangers can spend; a stored key with no live agent behind it changes nothing here
    const keyed = await slotKey(master, now());
    const isLive = live(master) || !!keyed;
    if (!isLive && !preAuthTake(c, now())) return limited(c);
    c.set("liveMaster" as never, isLive as never);
    c.set("reqKey" as never, keyed as never);
    await next();
  });

  // ---- RC3: size bound, before the signature is even recovered; a body is read at most bodyMaxBytes + one chunk ----
  app.use("/v1/masters/:master/*", async (c, next) => {
    const len = Number(c.req.header("content-length") ?? "0");
    if (!Number.isFinite(len) || len > lim.bodyMaxBytes) return c.json({ error: "body_too_large" }, 413);
    let body = "";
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
      body = Buffer.concat(parts).toString("utf8");
    }
    c.set("body" as never, body as never);
    await next();
  });

  // ---- EV-1 / R1: the slow lane, for masters WITHOUT a request key (keyed masters have their own ring, below).
  // Recoveries past the failure budget run one per slowLaneIntervalMs at most, so a flood
  // of strangers' signatures costs the event loop (shared with the runner) a bounded share. Nothing about the request
  // is trusted here: the body is unsigned until recovery, so a brake waits like any other request. Each source (client,
  // master) has its own queue of at most slowLanePerSource waiters, and the sources are served in turn, so one
  // source's flood delays another source by one interval per busy source, never by the length of the flood. A source
  // whose share is full drops its own oldest waiter (429); when the whole lane (slowLaneMax) is full, a newcomer
  // drops the oldest waiter of the longest queue if that queue is longer than the newcomer's own, else it is refused.
  // So the latest request of a source always gets a place, and a source's waiter is displaced by others only when
  // they hold fewer: a lone waiter only by a source with none waiting (a junk flood from more sources than the lane
  // holds, all one deep, is the one case where the owner can still be displaced, and then only by a later arrival).
  type Waiter = (ok: boolean) => void;
  const schedule = d.schedule ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms));
  const lanes = new Map<string, Waiter[]>(); // insertion order is the service order: a served source moves to the back
  const byLen: Map<string, true>[] = []; // byLen[n]: sources with n waiters
  let waiting = 0, pumping = false;
  const relen = (src: string, from: number, to: number) => {
    byLen[from]?.delete(src);
    if (to > 0) (byLen[to] ??= new Map()).set(src, true);
  };
  const dropOldest = (src: string) => {
    const q = lanes.get(src)!;
    const w = q.shift()!;
    waiting--; relen(src, q.length + 1, q.length);
    if (q.length === 0) lanes.delete(src);
    w(false);
  };
  // ---- EV-1s (todo 28): the keyed ring. A keyed master whose OWN failure budget is spent waits in its own queue,
  // keyed by master alone (no address in the key: behind the gateway every client may share one).
  //   Who can put a waiter in master M's queue: only a holder of M's key (the MAC is checked before this).
  //   Whose waiters a full queue drops: M's own oldest, never another master's; the ring has no total cap to displace
  //   anyone at (it holds at most `share` per keyed master, and keyed masters are capped by keyedMastersMax).
  //   How long M can wait: the masters are served in turn, one waiter each, and the pump alternates between this ring
  //   and the unkeyed lane, so M's turn comes within 2 x (keyed masters waiting) x slowLaneIntervalMs. Only masters
  //   that spent their own budget are ever here; a master with budget left never enters and never waits.
  // The pump still does one recovery per slowLaneIntervalMs in all, so both rings together cost what the lane did.
  const ring = new Map<string, Waiter[]>(); // insertion order is the service order: a served master moves to the back
  let keyedTurn = false;
  const pump = () => {
    const useRing = ring.size > 0 && (lanes.size === 0 || keyedTurn);
    if (useRing) {
      const [km, kq] = ring.entries().next().value as [string, Waiter[]];
      const w = kq.shift()!;
      ring.delete(km);
      if (kq.length > 0) ring.set(km, kq);
      keyedTurn = false;
      w(true);
      return void schedule(pump, lim.slowLaneIntervalMs);
    }
    const first = lanes.entries().next();
    if (first.done) { pumping = false; return; }
    keyedTurn = true;
    const [src, q] = first.value;
    const w = q.shift()!;
    waiting--; relen(src, q.length + 1, q.length);
    lanes.delete(src);
    if (q.length > 0) lanes.set(src, q);
    w(true);
    schedule(pump, lim.slowLaneIntervalMs);
  };
  const share = Math.max(1, Math.min(lim.slowLanePerSource, lim.slowLaneMax));
  const keyedLane = (m: string): Promise<boolean> => new Promise<boolean>((res) => {
    let q = ring.get(m);
    if (!q) ring.set(m, (q = []));
    if (q.length >= share) q.shift()!(false); // its own oldest gives way to its own newest
    q.push(res);
    if (!pumping) { pumping = true; schedule(pump, lim.slowLaneIntervalMs); }
  });
  const slowLane = (src: string): Promise<boolean> | null => {
    const mine = lanes.get(src)?.length ?? 0;
    if (mine >= share) dropOldest(src);
    else if (waiting >= lim.slowLaneMax) {
      let victim: string | null = null;
      for (let n = share; n >= 1 && n > mine; n--) {
        const b = byLen[n];
        if (b && b.size > 0) { victim = b.keys().next().value as string; break; }
      }
      if (!victim) return null;
      dropOldest(victim);
    }
    return new Promise<boolean>((res) => {
      const q = lanes.get(src) ?? [];
      const before = q.length;
      q.push(res); waiting++;
      if (before === 0) lanes.set(src, q);
      relen(src, before, before + 1);
      if (!pumping) { pumping = true; schedule(pump, lim.slowLaneIntervalMs); }
    });
  };
  // The budgets a live master's recovery reserves: the pre-auth tiers plus one per (client, master).
  const failKeys = (ip: string, m: string): [string, number][] => [
    [`pa-ip|${ip}`, lim.preAuthPerIpPerMin], [`pa-48|${net48(ip)}`, lim.preAuthPerNet48PerMin],
    ["pa-all", lim.preAuthGlobalPerMin], [`pf|${ip}|${m}`, lim.recoverFailsPerIpMasterPerMin],
  ];

  // EV-1s (todo 28): a keyed master past its MAC check reserves ONE budget, its own. The key is separate from the
  // unkeyed ones, so strangers' failures counted before the master was keyed never carry over. The per-client,
  // per-/48 and global keyed tiers of todo 27 are gone: each could be spent by one key holder's other masters and
  // then delayed every keyed owner (rescore 5).
  const keyedFailKey = (m: string): string => `kf|${m}`;

  // ---- master auth (R9) ----
  app.use("/v1/masters/:master/*", async (c, next) => {
    const master = c.req.param("master") ?? "";
    const m = master.toLowerCase();
    const ts = Number(c.req.header("x-subrosa-ts")), sig = (c.req.header("x-subrosa-sig") ?? "").toLowerCase();
    const t = now();
    if (!Number.isSafeInteger(ts) || Math.abs(t - ts) > AUTH_WINDOW_MS || !canonicalSig(sig)) return unauthorized(c);
    const body = c.req.method === "GET" ? "" : ((c.get("body" as never) as string) ?? "");
    const path = new URL(c.req.url).pathname;
    const msg = `${c.req.method}\n${path}\n${sha256Hex(body)}\n${ts}`;
    // Todo 25: a master with a request key: a missing or wrong MAC is refused here, before any queue or recovery (it
    // spends only the pre-auth budget, like an unknown master, and that only picks its answer, 401 or 429); a correct
    // one reserves only that master's own failure budget (EV-1s) and reads no budget anyone else can spend.
    const reqKey = c.get("reqKey" as never) as Buffer | undefined;
    if (reqKey && !macOk(reqKey, `${msg}\n${sig}`, c.req.header("x-subrosa-mac") ?? "")) return unauthorized(c);
    // r2-enclave-01, todo 33: no request is O(seen). Expired signatures leave from the front, a bounded number a
    // request; this request's own signature is checked by itself, so a stale entry never refuses it.
    let cut = 0;
    for (const [s, exp] of seen) { if (cut++ >= PRUNE_BATCH || exp >= t) break; seen.delete(s); }
    const e = seen.get(sig); if (e !== undefined && e < t) seen.delete(sig);
    // EV-3: a canonical signature has exactly one spelling, so this key cannot be dodged by rewriting v or s
    if (seen.has(sig)) return unauthorized(c);
    // r2-enclave-04: bounds count signed requests only, so unsigned junk cannot fill them. Behind the dstack gateway
    // every client may share one address, so a master with an active agent is bounded per master and never by an IP
    // bucket it shares with strangers. The brake (reduce-only, part of every exit) is never limited here.
    const brakeRoute = path.endsWith("/reduce-only");
    const post: [string, number] | null = brakeRoute ? null
      : isKnown(m) ? (c.req.method !== "GET" ? [`m|${m}`, lim.perMasterPerMin] : [`mg|${m}`, lim.getsPerMasterPerMin])
      : [`ip|${ipOf(c)}`, lim.perIpPerMin];
    // EV-1: a window that would refuse this request after auth refuses it before recovery (only the owner's own
    // successes fill a per-master window, so strangers cannot use this to block the owner)
    if (post && win.full(post[0], post[1], t)) return limited(c);
    const isLive = !!c.get("liveMaster" as never);
    let reserved: [string, number][] | null = null;
    if (isLive) {
      if (reqKey) {
        // EV-1s: budget left -> straight to recovery, whatever any other master or address is doing. Spent (by this
        // master's key holder alone) -> its own queue; never refused for the ring being busy, only its own overflow.
        // EV-5 (todo 30): every fast recovery, success or failure, also counts in this master's own window first.
        const kf = keyedFailKey(m);
        if (win.take(`kr|${m}`, lim.recoveriesPerKeyedMasterPerMin, 60_000, t) && win.take(kf, lim.recoverFailsPerKeyedMasterPerMin, 60_000, t)) reserved = [[kf, lim.recoverFailsPerKeyedMasterPerMin]];
        else {
          if (!(await keyedLane(m))) return limited(c);
          if (Math.abs(now() - ts) > AUTH_WINDOW_MS) return c.json({ error: "unauthorized" }, 401);
        }
      } else {
        // a live master without a request key (approved before todo 25, or past keyedMastersMax): the pre-auth tiers
        // and its (client, master) budget; past any of them, the slow lane.
        // No per-master recovery window here (EV-5 is for slot holders only): without a MAC a window could not tell
        // the owner from a stranger, so either a stranger could fill it or the owner's own successes would push its
        // next brake into the lane strangers share (the q3 EV-1 rule forbids that).
        const keys = failKeys(ipOf(c), m);
        if (keys.every(([k, max]) => !win.full(k, max, t))) { for (const [k, max] of keys) win.take(k, max, 60_000, t); reserved = keys; }
        else {
          // R1: nothing is read from the unsigned body here; the queue is per (client block, master) and always bounded
          // the source is the client's /48 (IPv6) or address (IPv4), so one cheap block of /64s counts once
          const wait = slowLane(`${net48(ipOf(c))}|${m}`);
          if (!wait || !(await wait)) return limited(c);
          if (Math.abs(now() - ts) > AUTH_WINDOW_MS) return c.json({ error: "unauthorized" }, 401);
        }
      }
    }
    if (seen.has(sig)) return reserved || reqKey ? c.json({ error: "unauthorized" }, 401) : (isLive ? limited(c) : unauthorized(c));
    // held across the recovery, so a concurrent copy cannot pass the check too. Kept until 2 windows from NOW: the
    // signature stops being accepted at ts + 1 window and ts is at most 1 window ahead, so this always outlasts it,
    // and expiry follows insertion order (todo 33)
    seen.set(sig, now() + 2 * AUTH_WINDOW_MS);
    let who = "";
    try { who = await recover({ message: msg, signature: sig as `0x${string}` }); } catch { who = ""; }
    if (who.toLowerCase() !== m) {
      // EV-1r: a failure behind a correct MAC keeps its signature in `seen` (only the key holder could have sent it, so
      // this cannot burn an owner's signature), and a repeat is refused without a recovery
      if (!reqKey) seen.delete(sig);
      // a live master's failure spent its reserved units (401); past the budget it answers 429, like an unknown master
      if (isLive) return reserved || reqKey ? c.json({ error: "unauthorized" }, 401) : limited(c);
      return unauthorized(c);
    }
    if (reserved) { const t2 = now(); for (const [k] of reserved) win.give(k, t2); }
    if (post && !win.take(post[0], post[1], 60_000, t)) return limited(c);
    await next();
  });
  function isKnown(master: string): boolean { return d.vault.hasActive(master); }
  const bodyOf = (c: Context): any => { try { return JSON.parse((c.get("body" as never) as string) || "{}"); } catch { return null; } };
  const venueOf = (v: unknown): AgentVenue | null =>
    typeof v === "string" && (AGENT_VENUES as readonly string[]).includes(v) && (!d.allowedVenues || d.allowedVenues.includes(v as AgentVenue)) ? (v as AgentVenue) : null;

  app.post("/v1/masters/:master/agents", regionMiddleware("agents", d.region), async (c) => {
    const master = c.req.param("master").toLowerCase() as `0x${string}`;
    const b = bodyOf(c);
    const venue = venueOf(b?.venue);
    if (!venue) return c.json({ error: "bad_venue" }, 400);
    // IND9-1: the arcus sub-account is checked before anything is counted, stored or sealed (an integer 0-9, never 255)
    if (venue === "arcus" && b.accountIndex !== undefined) { try { assertAccountIndex(b.accountIndex); } catch { return c.json({ error: "bad_account_index" }, 400); } }
    // todo 25: the request key rides inside this signed call (set, or rotated by a renewal); never echoed back
    if (b.reqKey !== undefined && (typeof b.reqKey !== "string" || !REQ_KEY_RE.test(b.reqKey) || /^0x0+$/.test(b.reqKey))) return c.json({ error: "bad_req_key" }, 400);
    const t = now(), ip = ipOf(c);
    let cut = 0; // todo 33: oldest first, a bounded number a request (was a walk of every pending approval)
    for (const [k, v] of pending) { if (cut++ >= PRUNE_BATCH || t - v.atMs <= lim.pendingTtlMs) break; pending.delete(k); }
    // todo 32: expired requests leave the vault here (a bounded number of small writes), before a new one is added.
    // What can be pending at once is bounded by the pre-auth budget every request of a master with no live agent
    // has already drawn on to get here (preAuthGlobalPerMin, limits.ts "Vault records").
    await d.vault.sweep(t, lim.pendingTtlMs + PENDING_SWEEP_GRACE_MS);
    // RC3: a few agent requests per master and per IP, and a bounded number of brand-new masters per IP and overall
    const known = isKnown(master); // r2-enclave-04: never behind a bucket shared with strangers
    if (win.full(`agents-m|${master}`, lim.agentsPerMasterPerHour, t) || (!known && win.full(`agents-ip|${ip}`, lim.agentsPerIpPerHour, t))) return limited(c);
    if (!d.vault.knows(master)) { // todo 32: no record, and not first seen inside the last day
      if (win.full(`new-ip|${ip}`, lim.newMastersPerIpPerDay, t) || win.full("new-all", lim.newMastersPerHour, t)) return limited(c);
      win.take(`new-ip|${ip}`, lim.newMastersPerIpPerDay, 86_400_000, t); win.take("new-all", lim.newMastersPerHour, HOUR, t);
    }
    win.take(`agents-m|${master}`, lim.agentsPerMasterPerHour, HOUR, t); if (!known) win.take(`agents-ip|${ip}`, lim.agentsPerIpPerHour, HOUR, t);
    // todo 30: the reply says plainly whether the key is in force ("armed"), waits for the approval ("pending") or
    // found every slot held by a live agent ("not-armed"); never silent, and the call succeeds either way
    const rk = typeof b.reqKey === "string" ? { requestKey: await setReqKey(master, b.reqKey.toLowerCase(), t) } : {};
    if (venue === "arcus") {
      const accountIndex = b.accountIndex === undefined ? 1 : b.accountIndex;
      const { publicKeyHex } = await d.vault.newEd25519Agent(master, "arcus", t, accountIndex);
      const req = keyRequest(master, publicKeyHex, accountIndex, t, MAX_AGENT_DAYS, d.network);
      setPending(`${master}|arcus`, { venue, body: req.body, validUntilMs: req.body.validUntil as number, typedData: req.typedData, atMs: t });
      await d.vault.setPendingExpiry(master, "arcus", req.body.validUntil as number);
      return c.json(json({ publicKeyHex, typedData: req.typedData, ...rk }));
    }
    const { address } = await d.vault.newEvmAgent(master, venue, t);
    if (venue === "rhc-spot") {
      // the vault policy that names this agent is opened by the user's own wallet on chain (sdk openTypedData)
      setPending(`${master}|rhc-spot`, { venue, body: null, validUntilMs: t + MAX_AGENT_DAYS * 86_400_000, typedData: null, atMs: t });
      return c.json({ agentAddress: address, typedData: null, ...rk });
    }
    // the vault already guaranteed freshness against its used set and holds this address as pending; the address and
    // the master join the permanent sealed set when the approval is accepted (vault.activate), not here (todo 32)
    const ap = buildApproval(master, address, t, MAX_AGENT_DAYS, { net: d.network, used: { has: () => false, add: () => {} } });
    setPending(`${master}|${venue}`, { venue, body: ap.action, validUntilMs: ap.validUntilMs, typedData: ap.typedData, atMs: t });
    await d.vault.setPendingExpiry(master, venue, ap.validUntilMs);
    return c.json(json({ agentAddress: address, typedData: ap.typedData, ...rk }));
  });

  app.post("/v1/masters/:master/agents/active", regionMiddleware("agents", d.region), async (c) => {
    const master = c.req.param("master").toLowerCase() as `0x${string}`;
    const b = bodyOf(c);
    const venue = venueOf(b?.venue);
    const t = now(), ip = ipOf(c);
    const key = `${master}|${venue}`;
    const p = venue ? pending.get(key) : undefined;
    if (p && t - p.atMs > lim.pendingTtlMs) pending.delete(key);
    if (!venue || !p || t - p.atMs > lim.pendingTtlMs) return c.json({ error: "no_pending_agent" }, 400);
    const known = isKnown(master);
    if (win.full(`agents-m|${master}`, lim.agentsPerMasterPerHour, t) || (!known && win.full(`agents-ip|${ip}`, lim.agentsPerIpPerHour, t))) return limited(c);
    if (typeof b.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(b.signature)) return c.json({ error: "bad_signature" }, 400);
    // RC3: a signature that does not recover to this master over the pending typed data never reaches a venue
    if (p.typedData) {
      const ok = await verifyTypedData({ ...(p.typedData as Parameters<typeof verifyTypedData>[0]), address: master, signature: b.signature as `0x${string}` }).catch(() => false);
      if (!ok) return c.json({ error: "bad_signature" }, 400);
    }
    // r2-enclave-02: the global relay bucket is for masters with no approved agent yet; a master renewing an active key
    // is bounded by its own bucket only, so strangers filling the global one cannot stop a renewal. A 429 here costs the
    // master nothing: its own tokens are taken only once the relay is admitted.
    if (venue !== "rhc-spot" && !known && !win.take("relay", lim.relaysPerMin, 60_000, t)) return limited(c);
    win.take(`agents-m|${master}`, lim.agentsPerMasterPerHour, HOUR, t); if (!known) win.take(`agents-ip|${ip}`, lim.agentsPerIpPerHour, HOUR, t);
    const r = await d.poster.post(venue, master, p.body, b.signature);
    if (!r.ok) { pending.delete(key); return c.json({ error: "venue_rejected", code: r.code ?? "venue_error" }, 502); }
    await d.vault.activate(master, venue, p.validUntilMs);
    pending.delete(`${master}|${venue}`);
    d.runner.ensureMaster(master);
    await d.runner.persist();
    // todo 30: the agent is live now, so a staged key asks for its slot here; the reply names the outcome
    const rk = await armStaged(master, t);
    return c.json(rk ? { ok: true, requestKey: rk } : { ok: true });
  });

  app.post("/v1/masters/:master/mandate", regionMiddleware("mandate", d.region), async (c) => {
    const master = c.req.param("master").toLowerCase();
    const b = bodyOf(c);
    if (!b || !TEMPLATE_IDS.includes(b.template)) return c.json({ error: "bad_template" }, 400);
    // RC3: runner state is kept only for a master with an activated agent (a throwaway key gets nothing iterated)
    if (!d.vault.hasActive(master)) return c.json({ error: "no_active_agent" }, 409);
    try {
      const m = parseMandate(b.template as TemplateId, b.params, now(), d.network);
      await d.runner.setMandate(master, m);
      return c.json({ mandateHash: m.hash });
    } catch (e) {
      if (e instanceof ParseError) return c.json({ error: "bad_params", message: e.message }, 400);
      throw e;
    }
  });

  // The user's own brake: on by default; {on:false} lifts it, and only this signed route (same master) can.
  // r2-enclave-01: a key with no runner state and no active agent has nothing to brake, so it gets {ok:true} and no state
  // or seal. Engaging the brake is never limited; a repeat of the current value seals nothing; only lifting it (new risk)
  // is bounded per master, after auth, so a real owner's brake can never be blocked.
  app.post("/v1/masters/:master/reduce-only", async (c) => {
    const b = bodyOf(c) ?? {};
    const master = c.req.param("master").toLowerCase();
    const on = b.on === undefined ? true : b.on === true;
    const m = d.runner.master(master);
    if (!m && !d.vault.hasActive(master)) return c.json({ ok: true });
    if (m && m.userBrake === on) return c.json({ ok: true });
    if (!on && !win.take(`brake-lift|${master}`, lim.brakeLiftsPerMasterPerMin, 60_000, now())) return limited(c);
    await d.runner.setUserBrake(master, on);
    return c.json({ ok: true });
  });

  const expiries = (master: string, t: number) => d.vault.records(master).filter((r) => r.validUntilMs !== null).map((r) => ({
    venue: r.venue, validUntilMs: r.validUntilMs!, expired: r.validUntilMs! <= t, expiresSoon: r.validUntilMs! - t <= EXPIRY_WARN_MS,
  }));
  // todo 29: every key this master has, so the page offers a requested key for approval and shows a new key's expiry
  const keysOf = (master: string, t: number) => d.vault.records(master).map((r) => ({
    venue: r.venue, validUntilMs: r.validUntilMs,
    state: !r.active ? "pending" : r.validUntilMs !== null && r.validUntilMs <= t ? "expired" : "active",
    expiresSoon: r.active && r.validUntilMs !== null && r.validUntilMs - t <= EXPIRY_WARN_MS,
  }));
  const positionsOf = (master: string) => {
    const m = d.runner.master(master);
    const out: Record<string, number> = {};
    for (const byV of Object.values(m?.posByVenue ?? {})) for (const [s, u] of Object.entries(byV)) out[s] = (out[s] ?? 0) + u;
    return out;
  };

  app.get("/v1/masters/:master/status", async (c) => {
    const master = c.req.param("master").toLowerCase(), t = now();
    const m = d.runner.master(master);
    return c.json({ mandateHash: m?.mandate?.hash ?? null, positions: positionsOf(master), killed: d.runner.killed(master),
      nextRunAt: d.runner.nextRunAt(t), keyExpiries: expiries(master, t).filter((k) => k.expiresSoon), keys: keysOf(master, t),
      requestKey: await requestKeyState(master, t) });
  });

  // r2-enclave-06: only a master with an active agent, a few per master, one live code per master (a new one replaces
  // the old), held in memory: a mint seals nothing.
  app.post("/v1/masters/:master/tg-link", async (c) => {
    const master = c.req.param("master").toLowerCase(), t = now();
    if (!d.vault.hasActive(master)) return c.json({ error: "no_active_agent" }, 409);
    if (!win.take(`tg-link|${master}`, lim.tgLinksPerMasterPerHour, HOUR, t)) return limited(c);
    const old = codeOf.get(master);
    if (old) dropCode(old);
    // todo 33: codes all live LINK_CODE_MS, so insertion order is expiry order: expired ones leave from the front
    if (codes.size >= MAX_LIVE_LINK_CODES) { let cut = 0; for (const [k, v] of codes) { if (cut++ >= PRUNE_BATCH || v.expMs >= t) break; dropCode(k); } }
    if (codes.size >= MAX_LIVE_LINK_CODES) return limited(c);
    const code = newLinkCode();
    codes.set(code, { master, expMs: t + LINK_CODE_MS });
    codeOf.set(master, code);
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
    if (!win.take(`link|${linkId}`, LINK_STATUS_PER_HOUR, LINK_SNAPSHOT_MS, t)) return limited(c);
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
    snapshots.delete(c.req.param("linkId")); keyDays.delete(c.req.param("linkId"));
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

/** Real poster: HL approveAgent via /exchange and Arcus /v1/createApiKey. Never exercised against a live venue in tests. */
export function httpPoster(net: Network, f: typeof fetch = fetch): VenuePoster {
  const hl = net === "mainnet" ? "https://api.hyperliquid.xyz" : "https://api.hyperliquid-testnet.xyz";
  const arcus = net === "mainnet" ? "https://api.arcus.xyz" : "https://api.testnet.arcus.xyz";
  return {
    async post(venue, _master, body, signature) {
      if (venue === "rhc-spot") return { ok: true };
      const sig = splitSig(signature);
      const req = venue === "hl-tradexyz"
        ? { url: `${hl}/exchange`, body: { action: body, nonce: (body as { nonce: number }).nonce, signature: { r: sig.r, s: sig.s, v: parseInt(sig.v, 16) } } }
        : { url: `${arcus}/v1/createApiKey`, body: { ...(body as object), signature: sig } };
      try {
        const r = await f(req.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req.body), signal: AbortSignal.timeout(10_000) });
        const j: any = await r.json().catch(() => null);
        return r.ok && (j?.status === "ok" || j?.success === true || venue === "arcus") ? { ok: true } : { ok: false, code: `http_${r.status}` };
      } catch { return { ok: false, code: "network" }; }
    },
  };
}
