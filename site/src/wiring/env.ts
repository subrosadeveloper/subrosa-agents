// Service URLs come from VITE_* env (inlined by next.config.ts `env`, the same names the old app used), validated on use. None of these URLs ever carries a key or the wallet address.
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

// Every value is read by its full static name: a dynamic read (import.meta.env[name]) makes Vite inline the WHOLE env
// object, which on Vercel carried the build's VERCEL_GIT_* values (private repo owner and name) into the public bundle.
// Read at call time (tests change env between calls), always by full static name.
function raw(k: keyof Api): unknown {
  if (k === "enclave") return process.env.VITE_ENCLAVE_URL;
  if (k === "relayer") return process.env.VITE_RELAYER_URL;
  return process.env.VITE_STATEMENTS_URL;
}

export function api(): Api {
  return { enclave: clean(NAMES.enclave, raw("enclave")), relayer: clean(NAMES.relayer, raw("relayer")), statements: clean(NAMES.statements, raw("statements")) };
}

/** One service, validated alone: a missing URL for a service the exit does not need must never break the exit. */
export function service(k: keyof Api): string {
  return clean(NAMES[k], raw(k));
}

export const rpcUrl = (): string => clean("VITE_RPC_URL", process.env.VITE_RPC_URL);
export const hlApi = (): string => (process.env.VITE_HL_API as string | undefined) || "https://api.hyperliquid.xyz";
export const hlMainnet = (): boolean => process.env.VITE_HL_NETWORK !== "testnet";

/** The Reown (WalletConnect) project id; empty when the build has none, and then only the browser wallet is offered. */
export const wcProjectId = (): string => String(process.env.VITE_WC_PROJECT_ID ?? "").trim();
/** Said when the build has no Reown project id: the installed wallets still connect. */
export const WC_UNAVAILABLE = "WalletConnect is unavailable in this build. Pick an installed wallet instead.";
