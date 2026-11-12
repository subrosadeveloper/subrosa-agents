// KeyVault: the only holder of private key bytes. Keys are generated here, sealed at once, and only ever exposed as
// signing closures. There is no method, property or toJSON that yields key bytes (R1). Every address ever issued is
// kept in a sealed set and never re-issued (R2). The reporter key is derived under `reporter/v1`, is type-tagged
// "reporter" and can never be used as a venue signer (R8).
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { arcusKeyFromSeed, newArcusKey } from "../venues/arcus";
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

/** `pending`: a requested key not yet approved on its venue. r2-enclave-02: it never replaces the active key until
 *  activate(), so a renewal that fails (or is refused) leaves the working agent in place. */
interface Index { agents: Record<string, AgentRecord>; pending?: Record<string, AgentRecord>; used: string[]; seq: number }

const keyOf = (masterId: string, venue: string) => `${masterId.toLowerCase()}|${venue}`;
const blobName = (r: AgentRecord) => `key/${r.masterId.toLowerCase()}/${r.venue}/${r.seq}`;

export class VaultError extends Error {}

export function assertVenueSigner(s: unknown, venue?: string): asserts s is VenueSigner | ArcusVenueSigner {
  const role = (s as { role?: unknown } | null)?.role;
  if (role !== "venue") throw new VaultError("not a venue signer");
  if (venue && (s as { venue?: unknown }).venue !== venue) throw new VaultError("signer is for another venue");
}

export class KeyVault {
  private idx: Index = { agents: {}, used: [], seq: 0 };
  private used = new Set<string>();
  private cache = new Map<string, VenueSigner | ArcusVenueSigner>();
  private rep: ReporterSigner | null = null;

  private constructor(private sealer: Sealer) {}

  static async open(sealer: Sealer): Promise<KeyVault> {
    const v = new KeyVault(sealer);
    if (await sealer.has("vault/index")) v.idx = JSON.parse(fromUtf8(await sealer.unseal("vault/index")));
    v.used = new Set(v.idx.used);
    const rep = await v.reporter();
    if (!v.used.has(rep.address.toLowerCase())) { v.used.add(rep.address.toLowerCase()); await v.persist(); }
    return v;
  }

  /** Counts every change to the index (todo 30: the API re-checks its key slots only after one). */
  version = 0;
  private async persist(): Promise<void> {
    this.version++;
    this.idx.used = [...this.used];
    await this.sealer.seal("vault/index", utf8(JSON.stringify(this.idx)));
  }

  /** Lowercased set of every address issued, approved or seen as a master (read-only view). */
  isUsed(addr: string): boolean { return this.used.has(addr.toLowerCase()); }
  async markUsed(addr: string): Promise<void> { if (!this.used.has(addr.toLowerCase())) { this.used.add(addr.toLowerCase()); await this.persist(); } }

  /** The active (or last approved) record; a pending request shows only where no approved record exists. */
  record(masterId: string, venue: string): AgentRecord | undefined {
    const k = keyOf(masterId, venue);
    const r = this.idx.agents[k] ?? this.idx.pending?.[k];
    return r ? { ...r } : undefined;
  }
  records(masterId: string): AgentRecord[] {
    // r3-enclave-01: direct index lookups by (master, venue), never a scan of every record in the vault
    const out: AgentRecord[] = [], pend: AgentRecord[] = [];
    for (const v of AGENT_VENUES) {
      const k = keyOf(masterId, v), a = this.idx.agents[k];
      if (a) out.push(a);
      else { const p = this.idx.pending?.[k]; if (p) pend.push(p); }
    }
    return [...out, ...pend].map((r) => ({ ...r }));
  }
  /** True when this master has an approved, active agent on any venue (O(venues)). */
  hasActive(masterId: string): boolean {
    for (const v of AGENT_VENUES) if (this.idx.agents[keyOf(masterId, v)]?.active) return true;
    return false;
  }
  /** Todo 30: the latest expiry among this master's approved, unexpired agents on `venues`; 0 when it has none. */
  liveUntil(masterId: string, venues: readonly AgentVenue[], nowMs: number): number {
    let until = 0;
    for (const v of venues) {
      const r = this.idx.agents[keyOf(masterId, v)];
      if (r?.active && r.validUntilMs !== null && r.validUntilMs > nowMs && r.validUntilMs > until) until = r.validUntilMs;
    }
    return until;
  }
  /** The pending (not yet approved) request for this venue, if any. */
  pendingRecord(masterId: string, venue: string): AgentRecord | undefined {
    const r = this.idx.pending?.[keyOf(masterId, venue)];
    return r ? { ...r } : undefined;
  }

  /** A new request replaces an older pending one only; the active key is kept until activate(). */
  private async replace(masterId: string, venue: AgentVenue, rec: AgentRecord): Promise<void> {
    const k = keyOf(masterId, venue);
    this.idx.pending ??= {};
    const old = this.idx.pending[k];
    if (old) await this.sealer.remove(blobName(old));
    this.idx.pending[k] = rec;
  }

  async newEvmAgent(masterId: string, venue: EvmVenue, nowMs: number): Promise<{ address: `0x${string}` }> {
    if (venue !== "hl-tradexyz" && venue !== "rhc-spot") throw new VaultError("unknown evm venue");
    await this.markUsed(masterId);
    for (let tries = 0; tries < 8; tries++) {
      let pk: `0x${string}` | null = generatePrivateKey();
      const address = privateKeyToAccount(pk).address;
      if (this.used.has(address.toLowerCase())) { pk = null; continue; }
      const rec: AgentRecord = { masterId: masterId.toLowerCase(), venue, seq: ++this.idx.seq, address, createdMs: nowMs, validUntilMs: null, active: false };
      const bytes = utf8(pk);
      pk = null;
      try { await this.sealer.seal(blobName(rec), bytes); } finally { bytes.fill(0); }
      await this.replace(masterId, venue, rec);
      this.used.add(address.toLowerCase());
      await this.persist();
      return { address };
    }
    throw new VaultError("could not draw a fresh agent address");
  }

  async newEd25519Agent(masterId: string, venue: "arcus", nowMs: number, accountIndex = 1): Promise<{ publicKeyHex: string }> {
    if (venue !== "arcus") throw new VaultError("unknown ed25519 venue");
    await this.markUsed(masterId);
    const rec: AgentRecord = { masterId: masterId.toLowerCase(), venue, seq: ++this.idx.seq, createdMs: nowMs, validUntilMs: null, active: false, accountIndex };
    let sealedBytes: Uint8Array | null = null;
    const k = newArcusKey((seed) => { sealedBytes = seed; });
    try {
      if (this.used.has(k.publicKeyHex)) throw new VaultError("ed25519 key collision");
      await this.sealer.seal(blobName(rec), sealedBytes!);
    } finally { (sealedBytes as Uint8Array | null)?.fill(0); }
    rec.publicKeyHex = k.publicKeyHex;
    await this.replace(masterId, venue, rec);
    this.used.add(k.publicKeyHex);
    await this.persist();
    return { publicKeyHex: k.publicKeyHex };
  }

  /** Called once the user's approval for this key is posted: starts its validity window. */
  async activate(masterId: string, venue: AgentVenue, validUntilMs: number): Promise<void> {
    const k = keyOf(masterId, venue);
    const p = this.idx.pending?.[k];
    if (p) {
      // swap only now: the old approved key's blob goes, the new one takes its place
      const old = this.idx.agents[k];
      if (old) await this.sealer.remove(blobName(old));
      this.cache.delete(k);
      this.idx.agents[k] = p;
      delete this.idx.pending![k];
    }
    const r = this.idx.agents[k];
    if (!r) throw new VaultError("no agent for this master and venue");
    r.validUntilMs = validUntilMs; r.active = true;
    await this.persist();
  }
  async setPendingExpiry(masterId: string, venue: AgentVenue, validUntilMs: number): Promise<void> {
    const r = this.idx.pending?.[keyOf(masterId, venue)] ?? this.idx.agents[keyOf(masterId, venue)];
    if (!r) throw new VaultError("no agent for this master and venue");
    r.validUntilMs = validUntilMs;
    await this.persist();
  }

  /** A signing closure. Throws for an expired key: an expired key is never used (R3). No getter for bytes exists. */
  async signer(masterId: string, venue: AgentVenue, nowMs: number): Promise<VenueSigner | ArcusVenueSigner> {
    const k = keyOf(masterId, venue);
    const r = this.idx.agents[k];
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

  /** After revoke or expiry: delete the sealed key and stop using it. The address stays in the used set. */
  async forget(masterId: string, venue: string): Promise<void> {
    const k = keyOf(masterId, venue);
    const p = this.idx.pending?.[k];
    if (p) { await this.sealer.remove(blobName(p)); delete this.idx.pending![k]; }
    const r = this.idx.agents[k];
    if (!r) { if (p) await this.persist(); return; }
    await this.sealer.remove(blobName(r));
    delete this.idx.agents[k];
    this.cache.delete(k);
    await this.persist();
  }
}
