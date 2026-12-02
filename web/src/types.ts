export type VenueName = "Hyperliquid";

export interface Account { index: number; label: string; master: string; vault: string; opened?: boolean; balances: { token: string; amount: string }[]; /** the vault names this account's own HyperCore account (bindHyperCoreAccount) */ bound?: boolean }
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
  /** False until the first read of the chain and services has finished; absent = finished (mocks, tests). */
  loaded?: boolean;
  /** True when reading the vaults on the chain failed, so accounts may be missing: not the same as having none. */
  chainUnread?: boolean;
  /** False when the browser reports no network; absent = online. */
  online?: boolean;
  wallet: { connected: boolean; address?: string };
  relayer: "up" | "down";
  /** True when this build has no relayer URL: Status says "Not configured", and the exit treats it as down. */
  relayerUnset?: boolean;
  killSwitch: boolean;
  accounts: Account[];
  keys: VenueKey[];
  statements: Statement[];
  positions: Position[];
  /** The selected account's mandate. The limits are the ones saved in this browser for its vault (absent: none saved). */
  mandate: { template: string; summary: string; perOrderUsd?: number; dayUsd?: number } | null;
  nextRun: string | null;
  exitSteps: ExitStep[];
  /** Absent in states that never asked the service. */
  service?: ServiceState;
  /** The account the pages act on (index into the derived accounts); absent = account 1. */
  selected?: number;
  /** How many strategy accounts the paid plan allows (Solo 1, Plus 3); absent = not known, treated as 1. */
  planAccounts?: number;
  /** Limits saved in this browser for the selected account, before or after a mandate. */
  limits?: { perOrderUsd: number; dayUsd: number };
}
