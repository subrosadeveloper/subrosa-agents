// What the pages can do. Without a provider (the mock states used by the 14a tests) every action is absent and the
// buttons render as before; with LiveProvider they call the wiring modules.
import { createContext, useContext } from "react";
import type { ExitStep } from "./exit";

export interface Actions {
  connect(): Promise<void>;
  derive(): Promise<void>;
  lock(): void;
  approve(venue: "hl" | "arcus", accountIndex: number): Promise<void>;
  saveMandate(template: "weekend-hedge" | "protect" | "quiet-dip", params: unknown): Promise<void>;
  runExit(o: { destination: string; confirmed: string; selfSubmit: boolean; signal?: AbortSignal }, onStep: (s: ExitStep) => void): Promise<void>;
  telegramCode(accountIndex: number): Promise<string>;
  decrypt(epoch: number): Promise<{ statement: unknown; proofOk: boolean }>;
}

export const ActionsContext = createContext<Actions | null>(null);
export const useActions = (): Actions | null => useContext(ActionsContext);

export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.length > 200 ? "That did not work. Try again." : m;
}
