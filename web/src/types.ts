export type VenueName = "Hyperliquid (trade.xyz)" | "Arcus";

export interface Account { index: number; label: string; master: string; vault: string; opened?: boolean; balances: { token: string; amount: string }[] }
/** What the service says about an account's place there: "seat" (a venue accepted an agent key; the account's own
 *  allowance answers its requests), "none" (no key approved yet), "full" (no place for a new account right now),
 *  "busy" (new accounts are held back for a moment), "down" (not reachable). */
export type ServiceState = "seat" | "none" | "full" | "busy" | "down";
export interface VenueKey { id: string; venue: VenueName; account: number; scope: string; expiresAtMs: number | null; status: "active" | "expired" | "pending" | "none"; expiresSoon?: boolean }
export interface Statement { epoch: number; period: string; proof: "verified" | "pending" | "failed"; encrypted: boolean }
export interface Position { market: string; side: "long" | "short"; notional: string; venue: VenueName }
export interface ExitStep { id: string; group: "vault" | "venue" | "revoke"; label: string }

export interface AppState {
  nowMs: number;
  wallet: { connected: boolean; address?: string };
  region: "open" | "closed";
  relayer: "up" | "down";
  killSwitch: boolean;
  accounts: Account[];
  keys: VenueKey[];
  statements: Statement[];
  positions: Position[];
  mandate: { template: string; summary: string; perOrderUsd: number; grossUsd: number } | null;
  nextRun: string | null;
  exitSteps: ExitStep[];
  /** Absent in states that never asked the service. */
  service?: ServiceState;
}
