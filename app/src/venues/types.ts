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

export type VenueId = "hl-tradexyz" | "arcus" | "lighter-rh" | "rhc-spot";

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
