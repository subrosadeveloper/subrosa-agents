// Shared venue interface (owned by todo 07; used by 08, 16, 17 and consumed by 09). Other lanes never edit this file.

export interface VenueOrder {
  market: string;
  side: "buy" | "sell";
  usd: number;
  leverage: number;
  reduceOnly: boolean;
  limitPx?: number;
  tif: "Ioc" | "Gtc" | "Alo";
  clientId: `0x${string}`; // 16-byte cloid
}

export interface VenuePosition { market: string; sizeUsd: number; entryPx: number; liqPx: number | null; marginUsd: number }

export interface VenueFill { market: string; side: "buy" | "sell"; usd: number; px: number; atMs: number; fee: number; clientId?: string }

export type VenueId = "hl-core" | "hl-tradexyz" | "hl-kinetiq";

export type PlaceResult = { ok: true; orderId: string } | { ok: false; code: string; raw: unknown };

export interface VenueAdapter {
  id: VenueId;
  place(o: VenueOrder): Promise<PlaceResult>;
  cancel(market: string, clientId: string): Promise<{ ok: boolean; code?: string }>;
  cancelAll(): Promise<number>;
  positions(): Promise<VenuePosition[]>;
  fills(sinceMs: number): Promise<VenueFill[]>;
  equityUsd(): Promise<number>;
}

/** Enclave-held signer. The private key is never exported through this interface. */
export interface Signer { address: `0x${string}`; signTypedData(td: unknown): Promise<`0x${string}`> }
/** P-G-01: a trading key that signs Hyperliquid L1 actions only. It has no general signTypedData: the 4-action
 *  allow-list and the builder scan run inside the key object, so no future call site can reach the raw key. */
export interface L1Signer {
  address: `0x${string}`;
  signL1Action(action: unknown, nonce: number, net: "mainnet" | "testnet", vault?: `0x${string}` | null): Promise<{ r: string; s: string; v: number }>;
}
/** What a venue adapter trades with: the enclave's L1Signer, or a plain signer (tests, read-only tools). */
export type AgentSigner = Signer | L1Signer;
