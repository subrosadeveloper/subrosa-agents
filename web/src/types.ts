export type VenueName = "Hyperliquid (trade.xyz)" | "Arcus";

export interface Account { index: number; label: string; master: string; vault: string; opened?: boolean; balances: { token: string; amount: string }[] }
export type RequestKeyState = "armed" | "pending" | "not-armed" | "none";
export interface VenueKey { id: string; venue: VenueName; account: number; scope: string; expiresAtMs: number | null; status: "active" | "expired" | "pending" | "none"; expiresSoon?: boolean;
  /** The enclave's own word for this account's request key (todo 30); shown as it is. */
  requestKey?: RequestKeyState }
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
}
