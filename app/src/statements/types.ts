// Statement and bundle shapes for the daily statements job (todo 12).
import type { Sealed } from "../../../sdk/src/receipts";

export type Hex = `0x${string}`;
/** USD with cents, as a decimal string ("1234.50", "-3.07"). */
export type Usd = string;
/** A venue read failed: written into the statement rather than a guess (R9). */
export const UNAVAILABLE = "unavailable" as const;
export type Unavailable = typeof UNAVAILABLE;

export interface StatementFill { market: string; side: "buy" | "sell"; usd: Usd; px: string | Unavailable; atMs: number; clientId?: string }
export interface VenueStatement {
  venue: string;
  navUsd: Usd | Unavailable;
  pnlUsd: Usd | Unavailable;
  positions: { market: string; notionalUsd: Usd }[] | Unavailable;
  fills: StatementFill[];
}
/** What the holder decrypts. `account` is the holder's own label, known only to them and the enclave. */
export interface StatementV1 {
  v: 1; epoch: number; day: string; account: string;
  /** Weekly performance attestation (Plus): `day` is the week's first day and `to` its last; absent = daily. */
  kind?: "weekly"; to?: string;
  navUsd: Usd | Unavailable; pnlUsd: Usd | Unavailable;
  venues: VenueStatement[];
}

export interface EpochItem { tag: Hex; sealed: Sealed; payloadHash: Hex; proof: Hex[] }
export interface EpochBundle { bookId: Hex; epoch: number; day: string; root: Hex; dataHash: Hex; count: number; items: EpochItem[] }

export const usd = (n: number): Usd => {
  if (!Number.isFinite(n)) throw new Error("amount is not finite");
  const c = Math.round(n * 100);
  return (c / 100).toFixed(2).replace(/^-0\.00$/, "0.00");
};
