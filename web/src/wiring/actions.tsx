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
  lock(): void;
  /** Seal the derived root on this device under a passkey (WebAuthn PRF); "no_prf" = nothing saved. */
  savePasskey(): Promise<"saved" | "no_prf">;
  /** Unlock with this device's passkey instead of a new wallet signature; "none"/"no_prf" = sign with the wallet. */
  unlockPasskey(): Promise<"unlocked" | "no_prf" | "none">;
  /** Pay a plan in USDC on Elysium from the connected wallet (never a strategy master). */
  payPlan(planId: number, periods: number): Promise<void>;
  /** Unix seconds the plan is paid until (0 = never paid). */
  paidUntil(): Promise<number>;
  approve(venue: "hl", accountIndex: number): Promise<void>;
  /** Per-trade and daily limits (USDC) for the selected account; they go into the vault policy (maxTrade, dayCap)
   *  when the vault opens, and are kept with the account's mandate in this browser. */
  saveLimits(perOrderUsd: number, dayUsd: number): Promise<void>;
  /** The user's reduce-only brake for the selected account: on stops new risk, off lifts it. Exits never wait on it. */
  brake(on: boolean): Promise<void>;
  /** Pick the account the pages act on. */
  selectAccount(accountIndex: number): void;
  /** Add the next derived account, up to the plan's count. */
  addAccount(): void;
  /** Vault setup step (a): the vault names the account's own HyperCore account and the keeper as registrar. */
  bindHyperCore(accountIndex: number, selfSubmit: boolean): Promise<void>;
  /** Vault setup: where venue margin lands for the listed HyperCore gateway (the account's own HyperCore account). */
  setVenueAccount(accountIndex: number, selfSubmit: boolean): Promise<void>;
  /** Open account i's vault: by the relayer (selfSubmit false, the vault must hold funds) or from the wallet. */
  openVault(accountIndex: number, selfSubmit: boolean): Promise<void>;
  /** A starter template, or "custom" (Plus: the enclave's plan gate refuses it on other plans). */
  saveMandate(template: "weekend-hedge" | "protect" | "quiet-dip" | "custom", params: unknown): Promise<void>;
  /** The plain-language mandate: the enclave reads one sentence into rules; nothing is saved until saveMandate. */
  previewMandate(text: string): Promise<import("./approvals").MandatePreview>;
  runExit(o: { destination: string; confirmed: string; selfSubmit: boolean; signal?: AbortSignal }, onStep: (s: ExitStep) => void): Promise<void>;
  telegramCode(accountIndex: number): Promise<string>;
  /** Decrypts the selected account's statement for an epoch. */
  decrypt(epoch: number): Promise<{ statement: unknown; proofOk: boolean; day?: string }>;
  /** The Plus weekly performance attestation for week `week` (its own book, /v1/weekly), decrypted in this browser. */
  decryptWeekly?(week: number): Promise<{ statement: unknown; proofOk: boolean; day?: string }>;
  /** Opt in to statements for the selected account: registers its tag and statement public key, once. */
  optInStatements?(): Promise<void>;
}

export const ActionsContext = createContext<Actions | null>(null);
export const useActions = (): Actions | null => useContext(ActionsContext);

/** The enclave's mandate error words, in plain words. */
const MANDATE_ERRORS: Record<string, string> = {
  plan_custom_mandate: "Custom mandates come with the Plus plan.",
  llm_provider_unset: "Reading a sentence is not switched on yet. Pick a template below.",
  not_understood: "That sentence could not be read as a mandate. Try a template below.",
  bad_params: "That reads as rules outside the limits. Try different numbers.",
};

export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const code = typeof e === "object" && e !== null && typeof (e as { code?: unknown }).code === "string" ? (e as { code: string }).code : "";
  if (Object.prototype.hasOwnProperty.call(MANDATE_ERRORS, code)) return MANDATE_ERRORS[code];
  return m.length > 200 ? "That did not work. Try again." : m;
}
