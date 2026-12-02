// Seats: the only state the admission area keeps. One small sealed record per master, created at one point only:
// after a venue accepted that master's approval. A master with no seat owns nothing here, in memory or sealed.
//
//   seat/<master>   {reqKey, nonce, createdMs, per venue {t, id, validUntilMs, accountIndex?}}; at most
//                   SEAT_RECORD_MAX_BYTES sealed (records.ts throws above it). A change seals this one record.
//
// Agent keys are not stored. root = sealer.deriveKey("agent-root/v1") is read once at open and never sealed, and
// agentKey = HMAC-SHA512(root, "agent/v1|master|venue|t")[0..32]. A seat stores `t`. What a client brings back to
// activate is a ticket: {v, master, venue, t, accountIndex} with an HMAC under a key only the enclave has.
//
// Writes: a mutation changes the seat object in one synchronous turn, then save() seals it through a per-master
// write-behind that always writes the latest state. No code here reads, awaits and then writes what it read.
// Timers: reap() only. It never runs inside a request.
import { createHmac, timingSafeEqual } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { HL_VENUES, type HlVenue } from "../../../sdk/src/policy";
import { recordWriter, SEAT_RECORD_MAX_BYTES, type RecordWriter } from "./records";
import { fromUtf8, type Sealer } from "./sealer";

export type SeatVenue = HlVenue;
const VENUES: readonly SeatVenue[] = HL_VENUES;

export const N_MAX_DEFAULT = 10_000;
export const TICKET_TTL_MS = 10 * 60_000;
/** A renewal's `t` is one past the seat's current `t` when the clock has not moved since; a ticket may be this far ahead. */
export const TICKET_SKEW_MS = 1_000;
export const TICKET_MAX_CHARS = 512;
export const SEAT_REAP_GRACE_MS = 7 * 86_400_000;
export const REAP_MAX_PER_RUN = 256;
export const REAP_BATCH = 32;
export const RING_SIZE = 64;
export const CAPACITY_ALERT_FRACTION = 0.8;
export const SEAT_PREFIX = "seat/";
/** What the build before the seat layout sealed. open() refuses to start when any of it is present (no migration). */
export const OLD_LAYOUT = { prefixes: ["vault/", "key/"], names: ["reqkeys/index", "masters/index"] } as const;

export class OldLayoutError extends Error {
  constructor(readonly found: string[]) {
    super(`sealed state from the old layout is present (${found.join(", ")}). This build has no migration: it starts on an empty data directory only. Remove the old sealed files, or run the old build.`);
  }
}
export class SeatError extends Error {}

/** A token bucket read against the caller's clock. A clock that steps back restarts the refill from there. */
export class Bucket {
  private level: number;
  private last: number;
  constructor(readonly cap: number, private perMs: number, nowMs: number) { this.level = cap; this.last = nowMs; }
  private fill(nowMs: number): void {
    if (nowMs > this.last) this.level = Math.min(this.cap, this.level + (nowMs - this.last) * this.perMs);
    this.last = nowMs;
  }
  take(n: number, nowMs: number): boolean { this.fill(nowMs); if (this.level + 1e-9 < n) return false; this.level -= n; return true; }
  units(nowMs: number): number { this.fill(nowMs); return this.level; }
  /** Milliseconds until `n` units are there (0 when they are). */
  waitMs(n: number, nowMs: number): number { this.fill(nowMs); return this.level >= n ? 0 : Math.ceil((n - this.level) / this.perMs); }
}

export interface VenueSeat { t: number; id: string; validUntilMs: number; accountIndex?: number }
interface SeatRecord { v: 1; reqKey: string; nonce: string; createdMs: number; venues: Partial<Record<SeatVenue, VenueSeat>> }
export interface SeatLimits { ownerPerMin: number; ownerWritesPerMin: number; renewalsPerDay: number; tgLinksPerHour: number }
export const DEFAULT_SEAT_LIMITS: SeatLimits = { ownerPerMin: 20, ownerWritesPerMin: 6, renewalsPerDay: 4, tgLinksPerHour: 10 };

/** One master's seat. Everything an owner's request reads or writes in this area is a field of this object. */
export class Seat {
  venues: Partial<Record<SeatVenue, VenueSeat>> = {};
  // limits: heap only, made full at a restart
  readonly req: Bucket; readonly write: Bucket; readonly ask: Bucket; readonly act: Bucket; readonly tg: Bucket;
  /** Replay ring: the last RING_SIZE accepted (ts, tag) pairs, made on first use. One flat array of 3 x RING_SIZE
   *  32-bit words (ts high, ts low, tag: 768 bytes), never a list of strings: its size is fixed whatever the owner sends. */
  private ring: Uint32Array | null = null;
  private ringAt = 0;
  /** Pairs in the ring (at most RING_SIZE): what one replay check compares. */
  ringN = 0;
  /** No request with ts at or below this is accepted (the newest ts the ring has dropped). */
  floor = 0;
  /** Part of the epoch owner requests name; moves on when a correctly keyed request is refused for a timestamp ahead
   *  of the window (heap only: a restart changes the boot half of the epoch instead). */
  gen = 0;
  /** A renewal's venue call is in flight: a second one waits its turn, and the reaper leaves the seat alone. */
  busy = false;
  linkCode: string | null = null;
  constructor(readonly master: string, public reqKey: Buffer, readonly nonce: string, readonly createdMs: number, lim: SeatLimits, nowMs: number) {
    this.req = new Bucket(lim.ownerPerMin, lim.ownerPerMin / 60_000, nowMs);
    this.write = new Bucket(lim.ownerWritesPerMin, lim.ownerWritesPerMin / 60_000, nowMs);
    this.ask = new Bucket(lim.renewalsPerDay, lim.renewalsPerDay / 86_400_000, nowMs);
    this.act = new Bucket(lim.renewalsPerDay, lim.renewalsPerDay / 86_400_000, nowMs);
    this.tg = new Bucket(lim.tgLinksPerHour, lim.tgLinksPerHour / 3_600_000, nowMs);
  }
  /** Records an accepted request's (ts, tag). False when the pair is already in the ring: a replay, nothing changes.
   *  When the ring is full the oldest pair leaves and the floor rises to its ts. `tag` is 32 bits of the MAC. */
  once(ts: number, tag: number): boolean {
    const r = (this.ring ??= new Uint32Array(RING_SIZE * 3));
    const hi = Math.floor(ts / 0x1_0000_0000), lo = ts >>> 0, tg = tag >>> 0;
    for (let i = 0; i < this.ringN; i++) if (r[3 * i + 1] === lo && r[3 * i + 2] === tg && r[3 * i] === hi) return false;
    let i = this.ringN;
    if (i < RING_SIZE) this.ringN++;
    else {
      i = this.ringAt;
      const old = r[3 * i]! * 0x1_0000_0000 + r[3 * i + 1]!;
      if (old > this.floor) this.floor = old;
      this.ringAt = (i + 1) % RING_SIZE;
    }
    r[3 * i] = hi; r[3 * i + 1] = lo; r[3 * i + 2] = tg;
    return true;
  }
  /** A seat serialises to its public side only: never the request key. */
  toJSON(): unknown { return { master: this.master, createdMs: this.createdMs, venues: this.venues }; }
  newestT(): number { let t = 0; for (const v of VENUES) { const s = this.venues[v]; if (s && s.t > t) t = s.t; } return t; }
  lastExpiry(): number { let t = 0; for (const v of VENUES) { const s = this.venues[v]; if (s && s.validUntilMs > t) t = s.validUntilMs; } return t; }
}

/** `subTag`: the subscription tag the enclave computed from the subSecret a newcomer sent when it asked (GATE2-M1; HMAC-bound here; read by the plan check at activation). */
export interface Ticket { master: string; venue: SeatVenue; t: number; accountIndex?: number; subTag?: string }
export interface SeatStoreOpts { nowMs?: number; nMax?: number; limits?: Partial<SeatLimits>; logLine?: (s: string) => void }
export interface ReapOpts {
  /** D38, asked only while the enclave is full: true when the runner's venue read shows this master's accounts dead. */
  dead?: (master: string) => Promise<boolean>;
  /** Called in the turn a seat is removed (the runner drops its record for that master). */
  onRemoved?: (master: string) => void;
  pause?: () => Promise<void>;
}

const b64u = (b: Buffer | string): string => Buffer.from(b).toString("base64url");
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
const MASTER_RE = /^0x[0-9a-f]{40}$/;
const SUB_TAG_RE = /^0x[0-9a-f]{64}$/;
const isInt = (x: unknown, lo: number, hi: number): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= lo && x <= hi;

function venueSeatOf(v: SeatVenue, x: unknown): VenueSeat {
  const o = x as Record<string, unknown>;
  if (!o || typeof o !== "object" || !isInt(o.t, 1, Number.MAX_SAFE_INTEGER) || !isInt(o.validUntilMs, 1, Number.MAX_SAFE_INTEGER)) throw new SeatError("bad seat record");
  if (typeof o.id !== "string" || !/^0x[0-9a-f]{40}$/.test(o.id)) throw new SeatError("bad seat record");
  if (o.accountIndex !== undefined) throw new SeatError("bad seat record"); // no venue scopes a seat to a sub-account
  return o.accountIndex === undefined ? { t: o.t, id: o.id, validUntilMs: o.validUntilMs } : { t: o.t, id: o.id, validUntilMs: o.validUntilMs, accountIndex: o.accountIndex as number };
}

export class SeatStore {
  private seats = new Map<string, Seat>();
  private reserved = 0;
  private dirty = new Set<string>();
  private flushing = new Map<string, Promise<void>>();
  private cursor: IterableIterator<Seat> | null = null;
  private writer: RecordWriter<SeatRecord>;
  private lim: SeatLimits;
  private warned = false;
  private refusals = 0;
  private lastRefusalAlertMs = Number.NEGATIVE_INFINITY;
  readonly nMax: number;
  private logLine: (s: string) => void;
  /** The enclave root for agent keys and the ticket key: never sealed, never serialised (a # field has no JSON form). */
  #root: Buffer;
  #ticketKey: Buffer;
  private constructor(private sealer: Sealer, root: Buffer, ticketKey: Buffer, o: SeatStoreOpts) {
    this.#root = root; this.#ticketKey = ticketKey;
    this.writer = recordWriter<SeatRecord>(sealer, SEAT_PREFIX, SEAT_RECORD_MAX_BYTES);
    this.nMax = o.nMax ?? N_MAX_DEFAULT;
    if (!Number.isSafeInteger(this.nMax) || this.nMax < 1) throw new RangeError("bad seat capacity");
    this.lim = { ...DEFAULT_SEAT_LIMITS, ...o.limits };
    this.logLine = o.logLine ?? ((s) => console.log(s));
  }

  /** Lists and unseals the seat records and nothing else. Refuses the old sealed layout, naming what it found. */
  static async open(sealer: Sealer, o: SeatStoreOpts = {}): Promise<SeatStore> {
    const found: string[] = [];
    for (const p of OLD_LAYOUT.prefixes) { const n = (await sealer.list(p)).length; if (n > 0) found.push(`${p}* (${n})`); }
    for (const n of OLD_LAYOUT.names) if (await sealer.has(n)) found.push(n);
    if (found.length) throw new OldLayoutError(found);
    const root = Buffer.from(await sealer.deriveKey("agent-root/v1"));
    const st = new SeatStore(sealer, root, createHmac("sha256", root).update("ticket/v1").digest(), o);
    const nowMs = o.nowMs ?? 0;
    for (const name of await sealer.list(SEAT_PREFIX)) {
      const master = name.slice(SEAT_PREFIX.length);
      if (!MASTER_RE.test(master)) throw new SeatError("bad seat record name");
      const r = JSON.parse(fromUtf8(await sealer.unseal(name))) as SeatRecord;
      if (!r || r.v !== 1 || typeof r.reqKey !== "string" || !/^[0-9a-f]{64}$/.test(r.reqKey) || typeof r.nonce !== "string" || !/^[0-9a-f]{8}$/.test(r.nonce)
        || !isInt(r.createdMs, 1, Number.MAX_SAFE_INTEGER) || !r.venues || typeof r.venues !== "object") throw new SeatError("bad seat record");
      const s = new Seat(master, Buffer.from(r.reqKey, "hex"), r.nonce, r.createdMs, st.lim, nowMs);
      for (const k of Object.keys(r.venues)) {
        if (!(VENUES as readonly string[]).includes(k)) throw new SeatError("bad seat record");
        s.venues[k as SeatVenue] = venueSeatOf(k as SeatVenue, (r.venues as Record<string, unknown>)[k]);
      }
      if (s.newestT() === 0) throw new SeatError("bad seat record");
      st.seats.set(master, s);
    }
    return st;
  }

  get size(): number { return this.seats.size; }
  get(master: string): Seat | undefined { return this.seats.get(master); }
  has(master: string): boolean { return this.seats.has(master); }

  // ---- derived agent keys
  private prf(label: string, master: string, venue: SeatVenue, t: number, alg: "sha256" | "sha512" = "sha256"): Buffer {
    return createHmac(alg, this.#root).update(`${label}|${master}|${venue}|${t}`).digest();
  }
  /** The agent key for (master, venue, t): 32 bytes, a secp256k1 scalar. The caller wipes it. */
  agentKey(master: string, venue: SeatVenue, t: number): Buffer { return Buffer.from(this.prf("agent/v1", master, venue, t, "sha512").subarray(0, 32)); }
  /** The public side of that key: the agent address (lowercase). */
  agentId(master: string, venue: SeatVenue, t: number): string {
    const k = this.agentKey(master, venue, t);
    try { return privateKeyToAccount(`0x${hex(k)}`).address.toLowerCase(); } finally { k.fill(0); }
  }
  /** Bytes that fix an approval's public name and validity for (master, venue, t); secret, so both look random. */
  approvalEntropy(master: string, venue: SeatVenue, t: number): Buffer { return this.prf("approval/v1", master, venue, t); }
  private nonceOf(master: string, venue: SeatVenue, t: number): string { return hex(this.prf("seat/v1", master, venue, t).subarray(0, 4)); }

  // ---- tickets: nothing is stored for one
  issueTicket(k: Ticket): string {
    const body = b64u(JSON.stringify(k.subTag !== undefined ? [2, k.master, k.venue, k.t, k.subTag]
      : k.accountIndex === undefined ? [1, k.master, k.venue, k.t] : [1, k.master, k.venue, k.t, k.accountIndex]));
    const s = `${body}.${b64u(createHmac("sha256", this.#ticketKey).update(body).digest())}`;
    if (s.length > TICKET_MAX_CHARS) throw new SeatError("ticket too long");
    return s;
  }
  /** The ticket's content when this enclave issued it (one HMAC), else null. Time and master are the caller's checks. */
  readTicket(s: string): Ticket | null {
    if (typeof s !== "string" || s.length > TICKET_MAX_CHARS) return null;
    const parts = s.split(".");
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]{1,400}$/.test(parts[0]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[1]!)) return null;
    const want = createHmac("sha256", this.#ticketKey).update(parts[0]!).digest(), got = Buffer.from(parts[1]!, "base64url");
    if (got.length !== want.length || !timingSafeEqual(want, got)) return null;
    let a: unknown;
    try { a = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")); } catch { return null; }
    if (!Array.isArray(a) || a.length < 4 || a.length > 5 || (a[0] !== 1 && a[0] !== 2)) return null;
    const [ver, master, venue, t, ai] = a as unknown[];
    if (typeof master !== "string" || !MASTER_RE.test(master) || typeof venue !== "string" || !(VENUES as readonly string[]).includes(venue) || !isInt(t, 1, Number.MAX_SAFE_INTEGER)) return null;
    if (ver === 2) return typeof ai === "string" && SUB_TAG_RE.test(ai) ? { master, venue: venue as SeatVenue, t, subTag: ai } : null;
    if (ai !== undefined) return null;
    return ai === undefined ? { master, venue: venue as SeatVenue, t } : { master, venue: venue as SeatVenue, t, accountIndex: ai as number };
  }

  // ---- capacity (new seats only)
  /** Holds one place for a seat that a venue is being asked about. False, with an alert line, when the enclave is full. */
  reserve(nowMs: number): boolean {
    if (this.seats.size + this.reserved < this.nMax) { this.reserved++; return true; }
    this.refusals++;
    if (nowMs - this.lastRefusalAlertMs >= 60_000 || nowMs < this.lastRefusalAlertMs) {
      this.logLine(`ALERT seats_at_capacity: a new master was refused (seats ${this.seats.size}/${this.nMax}, refusals since the last line ${this.refusals})`);
      this.lastRefusalAlertMs = nowMs; this.refusals = 0;
    }
    return false;
  }
  release(): void { if (this.reserved > 0) this.reserved--; }

  /** The one place a seat is made or changed: a venue accepted this master's approval for (venue, v.t). Synchronous;
   *  the caller then awaits save(master). `reserved`: the place held by reserve() becomes the seat. */
  admit(master: string, venue: SeatVenue, v: VenueSeat, reqKey: Buffer, nowMs: number, reserved = false): Seat {
    if (!MASTER_RE.test(master) || reqKey.length !== 32) throw new SeatError("bad seat");
    const vs = venueSeatOf(venue, v); // checked before anything changes: a refused record leaves no seat behind
    let s = this.seats.get(master);
    const cur = s?.venues[venue];
    if (cur && vs.t <= cur.t) throw new SeatError("a seat's agent only moves forward in time");
    if (reserved) this.release();
    if (!s) {
      s = new Seat(master, Buffer.from(reqKey), this.nonceOf(master, venue, v.t), nowMs, this.lim, nowMs);
      this.seats.set(master, s);
      const n = this.seats.size;
      if (!this.warned && n >= this.nMax * CAPACITY_ALERT_FRACTION) { this.warned = true; this.logLine(`ALERT seats_80_percent: seats ${n}/${this.nMax}`); }
    } else if (!s.reqKey.equals(reqKey)) s.reqKey = Buffer.from(reqKey);
    s.venues[venue] = vs;
    return s;
  }

  // ---- the per-master write-behind
  /** Seals this master's latest state (or removes its record when the seat is gone). Resolves once a write that
   *  started after this call has finished; rejects when that write failed (the state stays marked for the next try). */
  save(master: string): Promise<void> {
    this.dirty.add(master);
    let p = this.flushing.get(master);
    if (!p) {
      p = this.flush(master).finally(() => { if (this.flushing.get(master) === p) this.flushing.delete(master); });
      this.flushing.set(master, p);
    }
    return p;
  }
  private async flush(master: string): Promise<void> {
    await Promise.resolve(); // the caller's turn ends first, so the write carries every change it made
    while (this.dirty.has(master)) {
      this.dirty.delete(master);
      const s = this.seats.get(master);
      try {
        if (s) await this.writer.write(master, { v: 1, reqKey: hex(s.reqKey), nonce: s.nonce, createdMs: s.createdMs, venues: s.venues });
        else await this.sealer.remove(SEAT_PREFIX + master);
      } catch (e) { this.dirty.add(master); throw e; }
    }
  }

  // ---- the reaper
  private settled(s: Seat, nowMs: number): boolean { return !s.busy && nowMs - s.newestT() > TICKET_TTL_MS + TICKET_SKEW_MS; }
  private expired(s: Seat, nowMs: number): boolean { return this.settled(s, nowMs) && nowMs - s.lastExpiry() >= SEAT_REAP_GRACE_MS; }
  private drop(s: Seat, o: ReapOpts): void {
    this.seats.delete(s.master);
    if (this.seats.size < this.nMax * CAPACITY_ALERT_FRACTION) this.warned = false;
    o.onRemoved?.(s.master);
    void this.save(s.master).catch(() => this.logLine("ALERT seat_remove_failed: a reaped seat's record was not removed; it is retried"));
  }
  /** One run: at most REAP_MAX_PER_RUN seats from the saved cursor, the event loop given back between batches. A seat
   *  goes 7 days after its last agent expired; and, only while the enclave is full, when `dead` says its venue
   *  accounts hold nothing (D38). Never within TICKET_TTL of its newest `t`. Each removal re-checks its condition on
   *  the live seat object in the turn it removes it. `wrapped`: the cursor reached the end. */
  async reap(now: () => number, o: ReapOpts = {}): Promise<{ visited: number; removed: number; wrapped: boolean }> {
    const pause = o.pause ?? (() => new Promise<void>((r) => setImmediate(r)));
    let visited = 0, removed = 0, retried = 0;
    for (const m of this.dirty) { if (retried++ >= REAP_BATCH) break; if (!this.flushing.has(m)) void this.save(m).catch(() => {}); }
    for (;;) {
      for (let b = 0; b < REAP_BATCH && visited < REAP_MAX_PER_RUN; b++) {
        this.cursor ??= this.seats.values();
        const n = this.cursor.next();
        if (n.done) { this.cursor = null; return { visited, removed, wrapped: true }; }
        visited++;
        const s = n.value;
        if (this.expired(s, now())) { this.drop(s, o); removed++; continue; }
        const full = () => this.seats.size + this.reserved >= this.nMax;
        if (!o.dead || !full() || !this.settled(s, now())) continue;
        let dead = false;
        try { dead = await o.dead(s.master); } catch { dead = false; }
        if (dead && this.seats.get(s.master) === s && full() && this.settled(s, now())) { this.drop(s, o); removed++; }
      }
      if (visited >= REAP_MAX_PER_RUN) return { visited, removed, wrapped: false };
      await pause();
    }
  }
}
