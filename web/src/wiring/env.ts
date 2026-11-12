// Service URLs come from VITE_* env, validated on use. None of these URLs ever carries a key or the wallet address.
export interface Api { enclave: string; relayer: string; statements: string; region: string }

const NAMES = { enclave: "VITE_ENCLAVE_URL", relayer: "VITE_RELAYER_URL", statements: "VITE_STATEMENTS_URL", region: "VITE_REGION_URL" } as const;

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
    statements: clean(NAMES.statements, e[NAMES.statements]), region: clean(NAMES.region, e[NAMES.region]),
  };
}

/** One service, validated alone: a missing URL for a service the exit does not need must never break the exit. */
export function service(k: keyof Api): string {
  return clean(NAMES[k], (import.meta.env as Record<string, unknown>)[NAMES[k]]);
}

export const rpcUrl = (): string => clean("VITE_RPC_URL", (import.meta.env as Record<string, unknown>).VITE_RPC_URL);
export const hlApi = (): string => ((import.meta.env as Record<string, unknown>).VITE_HL_API as string | undefined) ?? "https://api.hyperliquid.xyz";
export const hlMainnet = (): boolean => (import.meta.env as Record<string, unknown>).VITE_HL_NETWORK !== "testnet";
