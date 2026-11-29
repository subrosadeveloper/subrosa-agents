// What the pages can do. Without a provider (the mock states used by the 14a tests) every action is absent and the
// buttons render as before; with LiveProvider they call the wiring modules.
import { createContext, useContext } from "react";
import type { ExitStep } from "./exit";
import type { Eip1193 } from "./wallet";

export interface Actions {
  /** Connect an installed browser wallet: the provider the picker chose (EIP-6963), else window.ethereum. */
  connect(provider?: Eip1193): Promise<void>;
  /** Connect over WalletConnect (needs VITE_WC_PROJECT_ID); the wallet then follows the same path as connect(). */
  connectWalletConnect(): Promise<void>;
  derive(): Promise<void>;
  /** Seal the derived root on this device under a passkey (WebAuthn PRF); "no_prf" = nothing saved. */
  savePasskey(): Promise<"saved" | "no_prf">;
  /** Unlock with this device's passkey instead of a new wallet signature; "none"/"no_prf" = sign with the wallet. */
  unlockPasskey(): Promise<"unlocked" | "no_prf" | "none">;
  /** Pay a plan in USDC on Elysium from the connected wallet (never a strategy master). */
  payPlan(planId: number, periods: number): Promise<void>;
  /** Unix seconds the plan is paid until (0 = never paid). */
  paidUntil(): Promise<number>;
  lock(): void;
  approve(venue: "hl", accountIndex: number): Promise<void>;
  /** Per-order and gross limits (USDC); they go into the vault policy when the vault opens. */
  saveLimits(perOrderUsd: number, grossUsd: number): Promise<void>;
  /** Open account i's vault: by the relayer (selfSubmit false, the vault must hold funds) or from the wallet. */
  openVault(accountIndex: number, selfSubmit: boolean): Promise<void>;
  saveMandate(template: "weekend-hedge" | "protect" | "quiet-dip", params: unknown): Promise<void>;
  runExit(o: { destination: string; confirmed: string; selfSubmit: boolean; signal?: AbortSignal }, onStep: (s: ExitStep) => void): Promise<void>;
  telegramCode(accountIndex: number): Promise<string>;
  /** The user's reduce-only brake: on stops new risk, off lifts it. Exits and reductions never wait on it. */
  brake(on: boolean): Promise<void>;
  decrypt(epoch: number): Promise<{ statement: unknown; proofOk: boolean; day?: string }>;
}

export const ActionsContext = createContext<Actions | null>(null);
export const useActions = (): Actions | null => useContext(ActionsContext);

export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.length > 200 ? "That did not work. Try again." : m;
}
