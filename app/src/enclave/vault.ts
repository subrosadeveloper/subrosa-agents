// KeyVault: the only holder of private key bytes. Keys are generated here, sealed at once, and only ever exposed as
// signing closures. There is no method, property or toJSON that yields key bytes (R1). Every address that was ever
// approved is kept in a sealed set and never re-issued; a requested one is refused for as long as its request lives
// (R2; see "The used set" below). The reporter key is derived under `reporter/v1`, is type-tagged
// "reporter" and can never be used as a venue signer (R8).
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { arcusKeyFromSeed, assertAccountIndex, newArcusKey } from "../venues/arcus";
import type { ArcusKeySigner } from "../venues/arcus";
import type { Signer } from "../venues/types";
import { type Sealer, fromUtf8, utf8 } from "./sealer";

export type EvmVenue = "hl-tradexyz" | "rhc-spot";
export type AgentVenue = EvmVenue | "arcus";
export const AGENT_VENUES: readonly AgentVenue[] = ["hl-tradexyz", "rhc-spot", "arcus"];
export const REPORTER_PATH = "reporter/v1";

export interface VenueSigner extends Signer { readonly role: "venue"; readonly venue: EvmVenue; readonly masterId: string }
export interface ArcusVenueSigner extends ArcusKeySigner { readonly role: "venue"; readonly venue: "arcus"; readonly masterId: string }
export interface ReporterSigner extends Signer {
  readonly role: "reporter"; signMessage(msg: string): Promise<`0x${string}`>;
  /** ReceiptBoard posts only (todo 12): signs a serialisable tx request; the statements job checks the target. */
  signTransaction(tx: unknown): Promise<`0x${string}`>;
}

export interface AgentRecord {
  masterId: string; venue: AgentVenue; seq: number;
  address?: `0x${string}`; publicKeyHex?: string;
  createdMs: number; validUntilMs: number | null; active: boolean; accountIndex?: number;
}

/** Sealed layout (todo 32, IND7-1). There is no whole-index blob: every write is O(change).
 *   vault/m/<master>   one small blob per master: its approved and pending records, and when it was first seen. A
 *                      change writes only this.
 *   vault/used/<n>     the permanent used set, append-only, USED_SHARD entries a shard. An append re-seals only the
 *                      last shard (at most ~45 KB).
 *   vault/index        the old whole index; read once, split into the layout above and removed (KeyVault.open).
 *  `pending`: a requested key not yet approved on its venue. r2-enclave-02: it never replaces the active key until
 *  activate(), so a renewal that fails (or is refused) leaves the working agent in place.
 *
 *  The used set (R2), restated. An address is refused for re-issue while it is in `perm` or `soft`.
 *   perm (sealed, never shrinks): every address or public key that was ever approved (activate), every one removed by
 *     forget(), the masters of both, the reporter, and everything the old index listed as used. These are the keys
 *     that may have signed something, so a replay could exist; they stay refused for good, across restarts.
 *   soft (memory, rebuilt from the records on open): the address of every pending request and every master that has
 *     a record. A pending request that is never approved expires (sweep): its sealed key is deleted and its address
 *     leaves `soft`. That key never signed anything (signer() serves approved keys only) and no longer exists, so
 *     there is nothing to replay. A stranger can therefore add nothing to `perm` for free. */
interface LegacyIndex { agents: Record<string, AgentRecord>; pending?: Record<string, AgentRecord>; used: string[]; seq: number }
interface MasterBlob { agents: Record<string, AgentRecord>; pending: Record<string, AgentRecord>; seenMs?: number }
/** A master with no record left stays known (not "brand-new" to the API's new-master limits) until this long after
 *  it was FIRST seen. Asking again does not extend it, so nobody can keep a recordless master known for longer. */
export const MASTER_FORGET_GRACE_MS = 86_400_000;

const keyOf = (masterId: string, venue: string) => `${masterId.toLowerCase()}|${venue}`;
const blobName = (r: AgentRecord) => `key/${r.masterId.toLowerCase()}/${r.venue}/${r.seq}`;
const MASTER_PREFIX = "vault/m/";
const masterBlob = (m: string) => `${MASTER_PREFIX}${m}`;
const usedBlob = (n: number) => `vault/used/${n}`;
const LEGACY_INDEX = "vault/index";
export const USED_SHARD = 1024;
const idOf = (r: AgentRecord): string | undefined => (r.address ?? r.publicKeyHex)?.toLowerCase();

export class VaultError extends Error {}

export function assertVenueSigner(s: unknown, venue?: string): asserts s is VenueSigner | ArcusVenueSigner {
  const role = (s as { role?: unknown } | null)?.role;
  if (role !== "venue") throw new VaultError("not a venue signer");
  if (venue && (s as { venue?: unknown }).venue !== venue) throw new VaultError("signer is for another venue");
}

export interface VaultOpenOpts { /** With both set, pending requests already older than the TTL are dropped while opening. */ nowMs?: number; pendingTtlMs?: number }

export class KeyVault {
  private agents = new Map<string, AgentRecord>();
  /** Insertion order is creation order (a replacement goes to the back), so the sweep reads only the front. */
  private pending = new Map<string, AgentRecord>();
  private seq = 0;
  private perm = new Set<string>();
  private soft = new Set<string>();
  /** Todo 33: how many pending records carry each id, kept in step with `pending` by pendSet/pendDel (the only two
   *  places that write it), so "does a live request still carry this address" is one lookup, never a scan. */
  private carried = new Map<string, number>();
  /** Addresses of pending requests that were replaced before approval: refused until their own TTL passes. */
  private retired = new Map<string, number>();
  /** Masters first seen within MASTER_FORGET_GRACE_MS, oldest first: master -> first seen. */
  private seen = new Map<string, number>();
  private tail: string[] = [];
  private tailNo = 0;
  private cache = new Map<string, VenueSigner | ArcusVenueSigner>();
  private rep: ReporterSigner | null = null;
  /** One sealed write at a time, each of the state at the moment it runs. */
  private q: Promise<void> = Promise.resolve();

  private constructor(private sealer: Sealer) {}

  static async open(sealer: Sealer, opts: VaultOpenOpts = {}): Promise<KeyVault> {
    const v = new KeyVault(sealer);
    const stale = (r: AgentRecord) => opts.nowMs !== undefined && opts.pendingTtlMs !== undefined && r.createdMs + opts.pendingTtlMs <= opts.nowMs;
    for (let n = 0; await sealer.has(usedBlob(n)); n++) {
      v.tail = JSON.parse(fromUtf8(await sealer.unseal(usedBlob(n)))) as string[];
      v.tailNo = n;
      for (const a of v.tail) v.perm.add(a);
    }
    if (v.tail.length >= USED_SHARD) { v.tail = []; v.tailNo++; }
    const seenAt: [string, number][] = [];
    for (const name of await sealer.list(MASTER_PREFIX)) {
      const b = JSON.parse(fromUtf8(await sealer.unseal(name))) as MasterBlob;
      for (const r of Object.values(b.agents ?? {})) v.agents.set(keyOf(r.masterId, r.venue), r);
      for (const r of Object.values(b.pending ?? {})) v.pending.set(keyOf(r.masterId, r.venue), r);
      if (typeof b.seenMs === "number") seenAt.push([name.slice(MASTER_PREFIX.length), b.seenMs]);
    }
    for (const [m, at] of seenAt.sort((x, y) => x[1] - y[1])) { v.seen.set(m, at); v.soft.add(m); }
    if (await sealer.has(LEGACY_INDEX)) await v.migrate(JSON.parse(fromUtf8(await sealer.unseal(LEGACY_INDEX))) as LegacyIndex, stale);
    v.pending = new Map([...v.pending].sort((x, y) => x[1].createdMs - y[1].createdMs));
    for (const r of v.pending.values()) v.carry(r, 1);
    for (const r of [...v.agents.values(), ...v.pending.values()]) { v.soft.add(r.masterId); const id = idOf(r); if (id) v.soft.add(id); if (r.seq > v.seq) v.seq = r.seq; }
    if (opts.nowMs !== undefined && opts.pendingTtlMs !== undefined) while ((await v.sweep(opts.nowMs, opts.pendingTtlMs, 4096)) > 0);
    const rep = await v.reporter();
    await v.addUsed([rep.address]);
    return v;
  }

  /** One time: split the old whole index into per-master blobs and used shards, then remove it. Everything the old
   *  index listed as used stays used for good, except the address (and master, when nothing else names it) of a
   *  pending request that has already expired: its key is deleted here and it was never approved. */
  private async migrate(old: LegacyIndex, stale: (r: AgentRecord) => boolean): Promise<void> {
    const drop = new Set<string>(), keep = new Set<string>(), gone: string[] = [];
    for (const r of Object.values(old.agents ?? {})) { this.agents.set(keyOf(r.masterId, r.venue), r); keep.add(r.masterId); }
    for (const r of Object.values(old.pending ?? {})) {
      if (stale(r)) { const id = idOf(r); if (id) drop.add(id); gone.push(r.masterId); await this.sealer.remove(blobName(r)); }
      else { this.pending.set(keyOf(r.masterId, r.venue), r); keep.add(r.masterId); }
    }
    for (const m of gone) if (!keep.has(m)) drop.add(m);
    if (old.seq > this.seq) this.seq = old.seq;
    const add: string[] = [];
    for (const a of old.used ?? []) { const x = a.toLowerCase(); if (!drop.has(x) && !this.perm.has(x)) { this.perm.add(x); add.push(x); } }
    for (let i = 0; i < add.length; ) {
      const room = USED_SHARD - this.tail.length, part = add.slice(i, i + room);
      this.tail.push(...part); i += part.length;
      await this.sealer.seal(usedBlob(this.tailNo), utf8(JSON.stringify(this.tail)));
      if (this.tail.length >= USED_SHARD) { this.tail = []; this.tailNo++; }
    }
    for (const m of keep) await this.writeMaster(m);
    await this.sealer.remove(LEGACY_INDEX);
  }

  private carry(r: AgentRecord, by: 1 | -1): void {
    const id = idOf(r);
    if (!id) return;
    const n = (this.carried.get(id) ?? 0) + by;
    if (n > 0) this.carried.set(id, n); else this.carried.delete(id);
  }
  /** Every write to `pending` after open goes through these two, so `carried` always matches it. */
  private pendSet(k: string, r: AgentRecord): void { this.pendDel(k); this.pending.set(k, r); this.carry(r, 1); }
  private pendDel(k: string): AgentRecord | undefined {
    const old = this.pending.get(k);
    if (old) { this.pending.delete(k); this.carry(old, -1); }
    return old;
  }

  /** Counts every change to the records (todo 30: the API re-checks its key slots only after one). */
  version = 0;
  private run(fn: () => Promise<void>): Promise<void> {
    const p = this.q.then(fn);
    this.q = p.catch(() => {});
    return p;
  }
  private async writeMaster(m: string): Promise<void> {
    const b: MasterBlob = { agents: {}, pending: {} };
    let n = 0;
    for (const v of AGENT_VENUES) {
      const a = this.agents.get(keyOf(m, v)), p = this.pending.get(keyOf(m, v));
      if (a) { b.agents[v] = a; n++; }
      if (p) { b.pending[v] = p; n++; }
    }
    const seenMs = this.seen.get(m);
    if (seenMs !== undefined) b.seenMs = seenMs;
    if (n === 0 && seenMs === undefined) { await this.sealer.remove(masterBlob(m)); if (!this.perm.has(m)) this.soft.delete(m); }
    else await this.sealer.seal(masterBlob(m), utf8(JSON.stringify(b)));
  }
  /** Seals this one master's records (O(1): a few hundred bytes), after any write already queued. */
  private saveMaster(masterId: string): Promise<void> {
    this.version++;
    const m = masterId.toLowerCase();
    return this.run(() => this.writeMaster(m));
  }
  /** Appends to the permanent used set: re-seals the last shard only. */
  private addUsed(addrs: (string | undefined)[]): Promise<void> {
    const add: string[] = [];
    for (const a of addrs) { const x = a?.toLowerCase(); if (x && !this.perm.has(x)) { this.perm.add(x); add.push(x); } }
    if (add.length === 0) return Promise.resolve();
    return this.run(async () => {
      this.tail.push(...add);
      await this.sealer.seal(usedBlob(this.tailNo), utf8(JSON.stringify(this.tail)));
      if (this.tail.length >= USED_SHARD) { this.tail = []; this.tailNo++; }
    });
  }

  /** True for every address that may not be issued: see "The used set" above. */
  isUsed(addr: string): boolean { const a = addr.toLowerCase(); return this.perm.has(a) || this.soft.has(a); }
  /** Adds to the permanent, sealed used set. */
  async markUsed(addr: string): Promise<void> { await this.addUsed([addr]); }
  /** Sizes, for tests and the usage report: nothing here names a master. */
  stats(): { agents: number; pending: number; usedPermanent: number; usedSoft: number; masters: number } {
    return { agents: this.agents.size, pending: this.pending.size, usedPermanent: this.perm.size, usedSoft: this.soft.size + this.retired.size, masters: this.seen.size };
  }

  /** True when the vault holds anything for this master: a record, or a first sight inside the grace. */
  knows(masterId: string): boolean {
    const m = masterId.toLowerCase();
    if (this.seen.has(m)) return true;
    for (const v of AGENT_VENUES) if (this.agents.has(keyOf(m, v)) || this.pending.has(keyOf(m, v))) return true;
    return false;
  }

  /** Expires pending requests created at or before nowMs - ttlMs: the sealed key is deleted and the record goes. A
   *  master is forgotten (its blob removed) once it has no record left and was first seen more than graceMs ago. At
   *  most `max` of each per call, oldest first, so a caller pays O(max) small writes however large the backlog.
   *  Todo 33: that holds for the replaced addresses too (`retired`): at most `max` leave per call, each in O(1).
   *  Returns how many records and masters were removed. */
  async sweep(nowMs: number, ttlMs: number, max = 32, graceMs = MASTER_FORGET_GRACE_MS): Promise<number> {
    let gone = 0;
    for (const [a, at] of this.retired) {
      if (gone >= max || at + ttlMs > nowMs) break;
      this.retired.delete(a); gone++;
      if (!this.perm.has(a)) this.softDrop(a);
    }
    const out: AgentRecord[] = [];
    for (const [k, r] of this.pending) {
      if (out.length >= max || r.createdMs + ttlMs > nowMs) break;
      this.pendDel(k); out.push(r);
    }
    const masters = new Set<string>();
    let aged = 0;
    for (const [m, at] of this.seen) {
      if (aged >= max || at + graceMs > nowMs) break;
      this.seen.delete(m); masters.add(m); aged++;
    }
    if (out.length === 0 && aged === 0) return 0;
    for (const r of out) { const id = idOf(r); if (id && !this.perm.has(id)) this.softDrop(id); masters.add(r.masterId); }
    this.version++;
    await this.run(async () => {
      for (const r of out) await this.sealer.remove(blobName(r));
      for (const m of masters) await this.writeMaster(m);
    });
    return out.length + aged;
  }
  /** A retired or expired address leaves `soft` unless a live request still carries it. O(1) (todo 33). */
  private softDrop(a: string): void {
    if (!this.carried.has(a)) this.soft.delete(a);
  }
  /** True while something a sweep at nowMs would remove is left. */
  private due(nowMs: number, ttlMs: number, graceMs: number): boolean {
    const r = this.retired.values().next(), p = this.pending.values().next(), s = this.seen.values().next();
    return (!r.done && r.value + ttlMs <= nowMs) || (!p.done && p.value.createdMs + ttlMs <= nowMs) || (!s.done && s.value + graceMs <= nowMs);
  }
  /** The timer's sweep (todo 33): the whole backlog, `batch` at a time, giving the event loop back between batches
   *  (`pause`), so a request never waits behind more than one batch however much has expired. Never called from a
   *  request. Returns how many records and masters were removed. */
  async drain(nowMs: number, ttlMs: number, batch = 64, pause: () => Promise<void> = () => new Promise((r) => setTimeout(r, 0)), graceMs = MASTER_FORGET_GRACE_MS): Promise<number> {
    let n = 0;
    while (this.due(nowMs, ttlMs, graceMs)) { n += await this.sweep(nowMs, ttlMs, batch, graceMs); await pause(); }
    return n;
  }
  /** `forget` for approved agents that expired more than graceMs ago, skipping masters `keep` names (the caller
   *  passes the runner's: a master with runner state is never forgotten). O(approved agents): for a timer, never a
   *  request, and it gives the event loop back (`pause`) after every `batch` records it reads and every one it
   *  forgets. A record that changed after it was read (renewed, or a new request arrived) is left alone (todo 33).
   *  Returns how many were forgotten. */
  async forgetExpired(nowMs: number, graceMs: number, keep: (masterId: string) => boolean, batch = 1024, pause: () => Promise<void> = () => new Promise((r) => setTimeout(r, 0))): Promise<number> {
    const old = (r: AgentRecord) => r.validUntilMs !== null && r.validUntilMs + graceMs <= nowMs && !keep(r.masterId);
    let read = 0, n = 0;
    for (const r of this.agents.values()) { // a Map iterator stays valid while entries are added or removed
      if (++read % batch === 0) await pause();
      if (!old(r)) continue;
      if (await this.forget(r.masterId, r.venue, (now) => now === r && old(now))) n++;
      await pause();
    }
    return n;
  }

  /** The active (or last approved) record; a pending request shows only where no approved record exists. */
  record(masterId: string, venue: string): AgentRecord | undefined {
    const k = keyOf(masterId, venue);
    const r = this.agents.get(k) ?? this.pending.get(k);
    return r ? { ...r } : undefined;
  }
  records(masterId: string): AgentRecord[] {
    // r3-enclave-01: direct index lookups by (master, venue), never a scan of every record in the vault
    const out: AgentRecord[] = [], pend: AgentRecord[] = [];
    for (const v of AGENT_VENUES) {
      const k = keyOf(masterId, v), a = this.agents.get(k);
      if (a) out.push(a);
      else { const p = this.pending.get(k); if (p) pend.push(p); }
    }
    return [...out, ...pend].map((r) => ({ ...r }));
  }
  /** True when this master has an approved, active agent on any venue (O(venues)). */
  hasActive(masterId: string): boolean {
    for (const v of AGENT_VENUES) if (this.agents.get(keyOf(masterId, v))?.active) return true;
    return false;
  }
  /** Todo 30: the latest expiry among this master's approved, unexpired agents on `venues`; 0 when it has none. */
  liveUntil(masterId: string, venues: readonly AgentVenue[], nowMs: number): number {
    let until = 0;
    for (const v of venues) {
      const r = this.agents.get(keyOf(masterId, v));
      if (r?.active && r.validUntilMs !== null && r.validUntilMs > nowMs && r.validUntilMs > until) until = r.validUntilMs;
    }
    return until;
  }
  /** The pending (not yet approved) request for this venue, if any. */
  pendingRecord(masterId: string, venue: string): AgentRecord | undefined {
    const r = this.pending.get(keyOf(masterId, venue));
    return r ? { ...r } : undefined;
  }

  /** A new request replaces an older pending one only; the active key is kept until activate(). The replaced
   *  request's key is deleted; its address stays refused until its own TTL passes (`retired`). */
  private async replace(masterId: string, venue: AgentVenue, rec: AgentRecord): Promise<void> {
    const k = keyOf(masterId, venue);
    const old = this.pending.get(k);
    if (old) {
      await this.sealer.remove(blobName(old));
      const id = idOf(old);
      if (id && !this.perm.has(id)) this.retired.set(id, old.createdMs);
      this.pendDel(k); // so the new record goes to the back: insertion order stays creation order
    }
    if (!this.knows(rec.masterId)) this.seen.set(rec.masterId, rec.createdMs);
    this.pendSet(k, rec);
    this.soft.add(rec.masterId);
    const id = idOf(rec);
    if (id) this.soft.add(id);
  }

  async newEvmAgent(masterId: string, venue: EvmVenue, nowMs: number): Promise<{ address: `0x${string}` }> {
    if (venue !== "hl-tradexyz" && venue !== "rhc-spot") throw new VaultError("unknown evm venue");
    for (let tries = 0; tries < 8; tries++) {
      let pk: `0x${string}` | null = generatePrivateKey();
      const address = privateKeyToAccount(pk).address;
      if (this.isUsed(address) || address.toLowerCase() === masterId.toLowerCase()) { pk = null; continue; }
      const rec: AgentRecord = { masterId: masterId.toLowerCase(), venue, seq: ++this.seq, address, createdMs: nowMs, validUntilMs: null, active: false };
      const bytes = utf8(pk);
      pk = null;
      try { await this.sealer.seal(blobName(rec), bytes); } finally { bytes.fill(0); }
      await this.replace(masterId, venue, rec);
      await this.saveMaster(masterId);
      return { address };
    }
    throw new VaultError("could not draw a fresh agent address");
  }

  async newEd25519Agent(masterId: string, venue: "arcus", nowMs: number, accountIndex = 1): Promise<{ publicKeyHex: string }> {
    assertAccountIndex(accountIndex); // IND9-1: never store a record the venue request would refuse
    if (venue !== "arcus") throw new VaultError("unknown ed25519 venue");
    const rec: AgentRecord = { masterId: masterId.toLowerCase(), venue, seq: ++this.seq, createdMs: nowMs, validUntilMs: null, active: false, accountIndex };
    let sealedBytes: Uint8Array | null = null;
    const k = newArcusKey((seed) => { sealedBytes = seed; });
    try {
      if (this.isUsed(k.publicKeyHex)) throw new VaultError("ed25519 key collision");
      await this.sealer.seal(blobName(rec), sealedBytes!);
    } finally { (sealedBytes as Uint8Array | null)?.fill(0); }
    rec.publicKeyHex = k.publicKeyHex;
    await this.replace(masterId, venue, rec);
    await this.saveMaster(masterId);
    return { publicKeyHex: k.publicKeyHex };
  }

  /** Called once the user's approval for this key is posted: starts its validity window. From here the key may sign,
   *  so its address and its master join the permanent used set BEFORE the record says it is active. */
  async activate(masterId: string, venue: AgentVenue, validUntilMs: number): Promise<void> {
    const k = keyOf(masterId, venue);
    const p = this.pending.get(k);
    const r = p ?? this.agents.get(k);
    if (!r) throw new VaultError("no agent for this master and venue");
    await this.addUsed([idOf(r), r.masterId]);
    if (p && this.pending.get(k) === p) {
      // swap only now: the old approved key's blob goes, the new one takes its place
      const old = this.agents.get(k);
      if (old) await this.sealer.remove(blobName(old));
      this.cache.delete(k);
      this.agents.set(k, p);
      this.pendDel(k);
    }
    const cur = this.agents.get(k);
    if (!cur) throw new VaultError("no agent for this master and venue");
    cur.validUntilMs = validUntilMs; cur.active = true;
    await this.saveMaster(masterId);
  }
  async setPendingExpiry(masterId: string, venue: AgentVenue, validUntilMs: number): Promise<void> {
    const r = this.pending.get(keyOf(masterId, venue)) ?? this.agents.get(keyOf(masterId, venue));
    if (!r) throw new VaultError("no agent for this master and venue");
    r.validUntilMs = validUntilMs;
    await this.saveMaster(masterId);
  }

  /** A signing closure. Throws for an expired key: an expired key is never used (R3). No getter for bytes exists. */
  async signer(masterId: string, venue: AgentVenue, nowMs: number): Promise<VenueSigner | ArcusVenueSigner> {
    const k = keyOf(masterId, venue);
    const r = this.agents.get(k);
    if (!r || !r.active) throw new VaultError("no active agent for this master and venue");
    if (r.validUntilMs === null || r.validUntilMs <= nowMs) throw new VaultError("agent key expired");
    const hit = this.cache.get(k);
    if (hit) return hit;
    const bytes = await this.sealer.unseal(blobName(r));
    let s: VenueSigner | ArcusVenueSigner;
    try {
      if (r.venue === "arcus") {
        const a = arcusKeyFromSeed(bytes);
        s = Object.freeze({ role: "venue", venue: "arcus", masterId: r.masterId, publicKeyHex: a.publicKeyHex, sign: a.sign,
          toJSON: () => ({ role: "venue", venue: "arcus", publicKeyHex: a.publicKeyHex }) }) as ArcusVenueSigner;
      } else {
        const acct = privateKeyToAccount(fromUtf8(bytes) as `0x${string}`);
        const venue = r.venue;
        s = Object.freeze({ role: "venue", venue, masterId: r.masterId, address: acct.address,
          signTypedData: (td: unknown) => acct.signTypedData(td as Parameters<typeof acct.signTypedData>[0]),
          toJSON: () => ({ role: "venue", venue, address: acct.address }) }) as VenueSigner;
      }
    } finally { bytes.fill(0); }
    this.cache.set(k, s);
    return s;
  }

  /** ReceiptBoard reporter. Deterministic from the app measurement; separate path from every trading key (R8). */
  async reporter(): Promise<ReporterSigner> {
    if (this.rep) return this.rep;
    const seed = await this.sealer.deriveKey(REPORTER_PATH);
    const acct = privateKeyToAccount(`0x${Buffer.from(seed).toString("hex")}`);
    seed.fill(0);
    this.rep = Object.freeze({ role: "reporter", address: acct.address,
      signTypedData: (td: unknown) => acct.signTypedData(td as Parameters<typeof acct.signTypedData>[0]),
      signMessage: (msg: string) => acct.signMessage({ message: msg }),
      signTransaction: (tx: unknown) => acct.signTransaction(tx as Parameters<typeof acct.signTransaction>[0]),
      toJSON: () => ({ role: "reporter", address: acct.address }) }) as ReporterSigner;
    return this.rep;
  }

  /** After revoke or expiry: delete the sealed key and stop using it. The address stays in the used set for good.
   *  Todo 33: only the records read at the start are removed, and they leave the maps in one step with no await in
   *  between, so a renewal that lands while this waits on a write is never deleted with the old key. `only` (the
   *  timer's): asked again after the wait with the approved record as it is then; false, or a request that arrived
   *  meanwhile, leaves everything in place. Returns true when something was removed. */
  async forget(masterId: string, venue: string, only?: (approved: AgentRecord | undefined) => boolean): Promise<boolean> {
    const k = keyOf(masterId, venue);
    const p = this.pending.get(k), r = this.agents.get(k);
    if (!p && !r) return false;
    if (only && (p || !only(r))) return false;
    await this.addUsed([p && idOf(p), r && idOf(r), masterId]);
    if (only && (this.pending.has(k) || !only(this.agents.get(k)))) return false;
    const gone: AgentRecord[] = [];
    for (const x of [p, r]) {
      if (!x) continue;
      if (this.pending.get(k) === x) { this.pendDel(k); gone.push(x); }
      else if (this.agents.get(k) === x) { this.agents.delete(k); this.cache.delete(k); gone.push(x); }
    }
    for (const x of gone) await this.sealer.remove(blobName(x));
    await this.saveMaster(masterId);
    return gone.length > 0;
  }
}
