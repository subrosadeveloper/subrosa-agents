// Signers. The vault holds no state of its own any more: what a master has is its seat (seats.ts), and an agent key
// is derived from the enclave root for the (master, venue, t) the seat names, never drawn and never sealed (R1: no
// route and no log line ever carries key bytes; a signer serialises to its public side only).
// The reporter key (ReceiptBoard posts) is on its own derivation path and can never reach a venue adapter (R8).
// The keeper key (W1.5 intent signer, D47/D92) is on a third path: it signs keeper intents only, never a trade, an
// approval or a board post. W1 defines it and uses it nowhere.
import { privateKeyToAccount } from "viem/accounts";
import { HL_VENUES, type HlVenue } from "../../../sdk/src/policy";
import type { L1Signer, Signer } from "../venues/types";
import { signL1Action } from "../venues/hyperliquid/signing";
import type { Sealer } from "./sealer";
import { SeatStore, type SeatStoreOpts } from "./seats";

/** Seat venues: one Hyperliquid agent per HL venue (each its own approveAgent, name and key). */
export type EvmVenue = HlVenue;
export type AgentVenue = EvmVenue;
export const AGENT_VENUES: readonly AgentVenue[] = HL_VENUES;
export const REPORTER_PATH = "reporter/v1";
export const KEEPER_PATH = "keeper/v1";
/** The only typed data the keeper key signs: a keeper intent under its own domain name. */
export const KEEPER_DOMAIN_NAME = "Subrosa Keeper";
export const KEEPER_PRIMARY_TYPE = "KeeperIntent";

/** P-G-01: the trading key signs allow-listed Hyperliquid L1 actions only (no signTypedData, no signMessage). */
export interface VenueSigner extends L1Signer { readonly role: "venue"; readonly venue: EvmVenue; readonly masterId: string }
export interface ReporterSigner extends Signer {
  readonly role: "reporter"; signMessage(msg: string): Promise<`0x${string}`>;
  /** ReceiptBoard posts only (todo 12): signs a serialisable tx request; the statements job checks the target. */
  signTransaction(tx: unknown): Promise<`0x${string}`>;
}

/** A seat's agent on one venue, in the shape the runner reads. `seq` is the agent's `t`: it changes at a renewal. */
export interface AgentRecord {
  masterId: string; venue: AgentVenue; seq: number;
  address?: `0x${string}`;
  createdMs: number; validUntilMs: number | null; active: boolean; accountIndex?: number;
}

export class VaultError extends Error {}

export function assertVenueSigner(s: unknown, venue?: string): asserts s is VenueSigner {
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

/** Keeper intent signer (W1.5). No signMessage and no signTransaction, so it cannot post to the board or send a tx;
 *  signTypedData refuses anything but a KeeperIntent under the keeper domain, so it cannot sign an order, an
 *  approveAgent or a vault action; and its role is not "venue", so assertVenueSigner keeps it from every adapter. */
export interface KeeperSigner { readonly role: "keeper"; readonly address: `0x${string}`; signKeeperIntent(td: unknown): Promise<`0x${string}`> }

export async function keeperSigner(sealer: Sealer): Promise<KeeperSigner> {
  const seed = await sealer.deriveKey(KEEPER_PATH);
  const acct = privateKeyToAccount(`0x${Buffer.from(seed).toString("hex")}`);
  seed.fill(0);
  return Object.freeze({ role: "keeper", address: acct.address,
    signKeeperIntent: async (td: unknown) => {
      const t = td as { domain?: { name?: unknown }; primaryType?: unknown } | null;
      if (!t || t.domain?.name !== KEEPER_DOMAIN_NAME || t.primaryType !== KEEPER_PRIMARY_TYPE) throw new VaultError("keeper key signs keeper intents only");
      return acct.signTypedData(td as Parameters<typeof acct.signTypedData>[0]);
    },
    toJSON: () => ({ role: "keeper", address: acct.address }) }) as KeeperSigner;
}

export type VaultOpenOpts = SeatStoreOpts;

export class KeyVault {
  /** One built signer per (master, venue), replaced when the seat's `t` for that venue moves. */
  private cache = new Map<string, { t: number; s: VenueSigner }>();
  private rep: ReporterSigner | null = null;
  private keep: KeeperSigner | null = null;
  private constructor(private sealer: Sealer, readonly seats: SeatStore) {}

  static async open(sealer: Sealer, opts: VaultOpenOpts = {}): Promise<KeyVault> { return new KeyVault(sealer, await SeatStore.open(sealer, opts)); }

  stats(): { seats: number } { return { seats: this.seats.size }; }

  record(masterId: string, venue: string): AgentRecord | undefined {
    const m = masterId.toLowerCase(), v = this.seats.get(m)?.venues[venue as AgentVenue];
    if (!v || !(AGENT_VENUES as readonly string[]).includes(venue)) return undefined;
    const r: AgentRecord = { masterId: m, venue: venue as AgentVenue, seq: v.t, createdMs: v.t, validUntilMs: v.validUntilMs, active: true };
    r.address = v.id as `0x${string}`;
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

  async signer(masterId: string, venue: AgentVenue, nowMs: number): Promise<VenueSigner> {
    const m = masterId.toLowerCase(), v = this.seats.get(m)?.venues[venue];
    if (!v) throw new VaultError("no active agent for this master and venue");
    if (v.validUntilMs <= nowMs) throw new VaultError("agent key expired");
    const k = `${m}|${venue}`, hit = this.cache.get(k);
    if (hit && hit.t === v.t) return hit.s;
    const bytes = this.seats.agentKey(m, venue, v.t);
    let s: VenueSigner;
    try {
      {
        const acct = privateKeyToAccount(`0x${bytes.toString("hex")}`);
        // The account object stays inside this closure; only the allow-listed L1 path reaches it (P-G-01).
        const raw: Signer = { address: acct.address, signTypedData: (td: unknown) => acct.signTypedData(td as Parameters<typeof acct.signTypedData>[0]) };
        s = Object.freeze({ role: "venue", venue, masterId: m, address: acct.address,
          signL1Action: (action: unknown, nonce: number, net: "mainnet" | "testnet", vault: `0x${string}` | null = null) => signL1Action(raw, action, nonce, net, vault),
          toJSON: () => ({ role: "venue", venue, address: acct.address }) }) as VenueSigner;
      }
    } finally { bytes.fill(0); }
    this.cache.set(k, { t: v.t, s });
    return s;
  }
  /** The runner drops a reaped master: its built signers go too. */
  dropSigners(masterId: string): void { for (const v of AGENT_VENUES) this.cache.delete(`${masterId.toLowerCase()}|${v}`); }

  async reporter(): Promise<ReporterSigner> { return (this.rep ??= await reporterSigner(this.sealer)); }
  /** W1.5 keeper intent signer; nothing in W1 calls this. */
  async keeper(): Promise<KeeperSigner> { return (this.keep ??= await keeperSigner(this.sealer)); }
}
