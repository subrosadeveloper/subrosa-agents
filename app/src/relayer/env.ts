// Relayer env: validated with zod; unknown keys in the relayer's namespaces are refused so a typo cannot silently
// fall back to a default. The factory address comes only from the generated contracts.json.
import { z } from "zod";
import { readFileSync } from "node:fs";
import { getAddress, parseGwei, type Address } from "viem";

export const KEYS = [
  "RELAYER_PORT", "RELAYER_HOST", "RELAYER_RPC_URL", "CHAIN_ID", "RELAYER_KEYSTORE", "RELAYER_PASSWORD_FILE",
  "MAX_FEE_GWEI", "RELAYER_OPEN_QUEUE_MAX", "RELAYER_GUIDE_URL", "OPS_ALERT_URL",
  "REGION_MODE", "REGION_TRUSTED_PROXIES", "REGION_COUNTRY_HEADER", "REGION_DBIP_CSV",
] as const;
const NAMESPACE = /^(RELAYER_|REGION_|OPS_|CHAIN_ID$|MAX_FEE_GWEI$)/;

const opt = z.string().optional().transform((s) => (s && s.trim() ? s.trim() : undefined));
export const EnvSchema = z.strictObject({
  RELAYER_PORT: z.string().regex(/^\d{1,5}$/).default("8788").transform(Number),
  RELAYER_HOST: z.string().default("127.0.0.1"),
  RELAYER_RPC_URL: z.string().url(),
  CHAIN_ID: z.string().regex(/^\d+$/).transform(Number),
  RELAYER_KEYSTORE: opt,
  RELAYER_PASSWORD_FILE: opt,
  MAX_FEE_GWEI: z.string().regex(/^\d+(\.\d+)?$/).transform((s) => parseGwei(s)),
  RELAYER_OPEN_QUEUE_MAX: z.string().regex(/^\d+$/).default("1000").transform(Number),
  RELAYER_GUIDE_URL: opt,
  OPS_ALERT_URL: opt,
  REGION_MODE: z.enum(["header", "db"]).default("header"),
  REGION_TRUSTED_PROXIES: z.string().default(""),
  REGION_COUNTRY_HEADER: opt,
  REGION_DBIP_CSV: opt,
});
export type Env = z.output<typeof EnvSchema>;

export function parseEnv(env: Record<string, string | undefined>): Env {
  const picked: Record<string, string> = {};
  const unknown: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (!NAMESPACE.test(k) || v === undefined) continue;
    if ((KEYS as readonly string[]).includes(k)) picked[k] = v;
    else unknown.push(k);
  }
  if (unknown.length) throw new Error(`relayer env: unknown keys refused: ${unknown.sort().join(", ")}`);
  const r = EnvSchema.safeParse(picked);
  if (!r.success) throw new Error(`relayer env: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  if (!!r.data.RELAYER_KEYSTORE !== !!r.data.RELAYER_PASSWORD_FILE) throw new Error("relayer env: RELAYER_KEYSTORE and RELAYER_PASSWORD_FILE go together");
  return r.data;
}

export const CONTRACTS_JSON = new URL("../generated/contracts.json", import.meta.url);

export function factoryFor(chainId: number, file: URL = CONTRACTS_JSON): Address {
  const j = JSON.parse(readFileSync(file, "utf8"));
  const a = j?.[String(chainId)]?.addresses?.AgentVaultFactory;
  if (!a) throw new Error(`contracts.json has no AgentVaultFactory for chain ${chainId}`);
  return getAddress(a);
}
