// Service URLs come from VITE_* env, validated on use. None of these URLs ever carries a key or the wallet address.
export interface Api { enclave: string; relayer: string; statements: string }

const NAMES = { enclave: "VITE_ENCLAVE_URL", relayer: "VITE_RELAYER_URL", statements: "VITE_STATEMENTS_URL" } as const;

function clean(name: string, v: unknown): string {
  if (typeof v !== "string" || !v) throw new Error(`${name} is not set`);
  let u: URL;
  try { u = new URL(v); } catch { throw new Error(`${name} is not a URL`); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`${name} must be http or https`);
  if (u.username || u.password || u.search || u.hash) throw new Error(`${name} must be a plain base URL`);
  return v.replace(/\/+$/, "");
}

export function api(): Api {
  const e = import.meta.env as Record<string, unknown>;
  return {
    enclave: clean(NAMES.enclave, e[NAMES.enclave]), relayer: clean(NAMES.relayer, e[NAMES.relayer]),
    statements: clean(NAMES.statements, e[NAMES.statements]),
  };
}

/** One service, validated alone: a missing URL for a service the exit does not need must never break the exit. */
export function service(k: keyof Api): string {
  return clean(NAMES[k], (import.meta.env as Record<string, unknown>)[NAMES[k]]);
}

export const rpcUrl = (): string => clean("VITE_RPC_URL", (import.meta.env as Record<string, unknown>).VITE_RPC_URL);
export const hlApi = (): string => ((import.meta.env as Record<string, unknown>).VITE_HL_API as string | undefined) ?? "https://api.hyperliquid.xyz";
export const hlMainnet = (): boolean => (import.meta.env as Record<string, unknown>).VITE_HL_NETWORK !== "testnet";

/** The Reown (WalletConnect) project id; empty when the build has none, and then only the browser wallet is offered. */
export const wcProjectId = (): string => String((import.meta.env as Record<string, unknown>).VITE_WC_PROJECT_ID ?? "").trim();
/** Said when the build has no Reown project id: the installed wallets still connect. */
export const WC_UNAVAILABLE = "WalletConnect is unavailable in this build. Pick an installed wallet instead.";
