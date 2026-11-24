// Signers. The vault holds no state of its own any more: what a master has is its seat (seats.ts), and an agent key
// is derived from the enclave root for the (master, venue, t) the seat names, never drawn and never sealed (R1: no
// route and no log line ever carries key bytes; a signer serialises to its public side only).
// The reporter key (ReceiptBoard posts) is on its own derivation path and can never reach a venue adapter (R8).
import { privateKeyToAccount } from "viem/accounts";
import { arcusKeyFromSeed } from "../venues/arcus";
import type { ArcusKeySigner } from "../venues/arcus";
import type { Signer } from "../venues/types";
import type { Sealer } from "./sealer";
import { SeatStore, type SeatStoreOpts } from "./seats";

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

/** A seat's agent on one venue, in the shape the runner reads. `seq` is the agent's `t`: it changes at a renewal. */
export interface AgentRecord {
  masterId: string; venue: AgentVenue; seq: number;
  address?: `0x${string}`; publicKeyHex?: string;
  createdMs: number; validUntilMs: number | null; active: boolean; accountIndex?: number;
}

export class VaultError extends Error {}

export function assertVenueSigner(s: unknown, venue?: string): asserts s is VenueSigner | ArcusVenueSigner {
  const role = (s as { role?: unknown } | null)?.role;
  if (role !== "venue") throw new VaultError("not a venue signer");
  if (venue && (s as { venue?: unknown }).venue !== venue) throw new VaultError("signer is for another venue");
}

/** ReceiptBoard reporter. Deterministic from the app measurement; separate path from every trading key (R8). */
export async function reporterSigner(sealer: Sealer): Promise<ReporterSigner> {
  const seed = await sealer.deriveKey(REPORTER_PATH);
  const acct = privateKeyToAccount(`0x${Buffer.from(seed).toString("hex")}`);
  seed.fill(0);
  return Object.freeze({ role: "reporter", address: acct.address,
    signTypedData: (td: unknown) => acct.signTypedData(td as Parameters<typeof acct.signTypedData>[0]),
    signMessage: (msg: string) => acct.signMessage({ message: msg }),
    signTransaction: (tx: unknown) => acct.signTransaction(tx as Parameters<typeof acct.signTransaction>[0]),
    toJSON: () => ({ role: "reporter", address: acct.address }) }) as ReporterSigner;
}

export type VaultOpenOpts = SeatStoreOpts;

export class KeyVault {
  /** One built signer per (master, venue), replaced when the seat's `t` for that venue moves. */
  private cache = new Map<string, { t: number; s: VenueSigner | ArcusVenueSigner }>();
  private rep: ReporterSigner | null = null;
  private constructor(private sealer: Sealer, readonly seats: SeatStore) {}

  static async open(sealer: Sealer, opts: VaultOpenOpts = {}): Promise<KeyVault> { return new KeyVault(sealer, await SeatStore.open(sealer, opts)); }

  stats(): { seats: number } { return { seats: this.seats.size }; }

  record(masterId: string, venue: string): AgentRecord | undefined {
    const m = masterId.toLowerCase(), v = this.seats.get(m)?.venues[venue as AgentVenue];
    if (!v || !(AGENT_VENUES as readonly string[]).includes(venue)) return undefined;
    const r: AgentRecord = { masterId: m, venue: venue as AgentVenue, seq: v.t, createdMs: v.t, validUntilMs: v.validUntilMs, active: true };
    if (venue === "arcus") r.publicKeyHex = v.id; else r.address = v.id as `0x${string}`;
    if (v.accountIndex !== undefined) r.accountIndex = v.accountIndex;
    return r;
  }
  /** This master's agents: at most one per venue (O(venues), never a scan). */
  records(masterId: string): AgentRecord[] {
    const out: AgentRecord[] = [];
    for (const v of AGENT_VENUES) { const r = this.record(masterId, v); if (r) out.push(r); }
    return out;
  }
  /** True when this master has a seat (a venue accepted its approval and the seat was not reaped). */
  hasActive(masterId: string): boolean { return this.seats.has(masterId.toLowerCase()); }

  async signer(masterId: string, venue: AgentVenue, nowMs: number): Promise<VenueSigner | ArcusVenueSigner> {
    const m = masterId.toLowerCase(), v = this.seats.get(m)?.venues[venue];
    if (!v) throw new VaultError("no active agent for this master and venue");
    if (v.validUntilMs <= nowMs) throw new VaultError("agent key expired");
    const k = `${m}|${venue}`, hit = this.cache.get(k);
    if (hit && hit.t === v.t) return hit.s;
    const bytes = this.seats.agentKey(m, venue, v.t);
    let s: VenueSigner | ArcusVenueSigner;
    try {
      if (venue === "arcus") {
        const a = arcusKeyFromSeed(bytes);
        s = Object.freeze({ role: "venue", venue: "arcus", masterId: m, publicKeyHex: a.publicKeyHex, sign: a.sign,
          toJSON: () => ({ role: "venue", venue: "arcus", publicKeyHex: a.publicKeyHex }) }) as ArcusVenueSigner;
      } else {
        const acct = privateKeyToAccount(`0x${bytes.toString("hex")}`);
        s = Object.freeze({ role: "venue", venue, masterId: m, address: acct.address,
          signTypedData: (td: unknown) => acct.signTypedData(td as Parameters<typeof acct.signTypedData>[0]),
          toJSON: () => ({ role: "venue", venue, address: acct.address }) }) as VenueSigner;
      }
    } finally { bytes.fill(0); }
    this.cache.set(k, { t: v.t, s });
    return s;
  }
  /** The runner drops a reaped master: its built signers go too. */
  dropSigners(masterId: string): void { for (const v of AGENT_VENUES) this.cache.delete(`${masterId.toLowerCase()}|${v}`); }

  async reporter(): Promise<ReporterSigner> { return (this.rep ??= await reporterSigner(this.sealer)); }
}
