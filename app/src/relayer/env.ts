// Relayer env: validated with zod; unknown keys in the relayer's namespaces are refused so a typo cannot silently
// fall back to a default. The factory address comes only from the generated contracts.json.
import { z } from "zod";
import { parseCorsOrigins } from "../cors";
import { readFileSync } from "node:fs";
import { getAddress, parseGwei, type Address } from "viem";
import type { Limits } from "./ratelimit";

export const KEYS = [
  "RELAYER_PORT", "RELAYER_HOST", "RELAYER_RPC_URL", "CHAIN_ID", "RELAYER_KEYSTORE", "RELAYER_PASSWORD_FILE",
  "MAX_FEE_GWEI", "RELAYER_OPEN_QUEUE_MAX", "RELAYER_GUIDE_URL", "OPS_ALERT_URL",
  "RELAYER_TRUSTED_PROXIES",
  "RELAYER_EXIT_PER_IP_MIN", "RELAYER_EXIT_PER_VAULT_MIN", "RELAYER_OPEN_PER_IP_MIN", "RELAYER_OPEN_PER_OWNER_MIN",
  "RELAYER_EXIT_PENDING_MAX", "RELAYER_OPEN_PENDING_MAX", "RELAYER_BODY_MAX_BYTES",
  "RELAYER_GAS_PER_HOUR_M", "RELAYER_GAS_PER_DAY_M", "RELAYER_EXIT_PER_48_MIN", "RELAYER_EXIT_UNKNOWN_MIN",
  "RELAYER_ALLOWANCE_GAS_PER_DAY_M", "RELAYER_ALLOWANCE_MIN_PERMILLE", "RELAYER_ALLOWANCE_FRESH_PCT", "RELAYER_VALUE_TOKENS", "RELAYER_CORS_ORIGINS",
] as const;
// REGION_ stays in the namespace with no key in it: the region gate is gone (D67), and an old deploy file that still sets
// REGION_TRUSTED_PROXIES is refused rather than silently losing its proxy list (now RELAYER_TRUSTED_PROXIES).
const NAMESPACE = /^(RELAYER_|REGION_|OPS_|CHAIN_ID$|MAX_FEE_GWEI$)/;

const pos = (d: string) => z.string().regex(/^[1-9]\d{0,6}$/, "a whole number above 0").default(d).transform(Number);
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
  RELAYER_CORS_ORIGINS: z.string().optional().transform((s, ctx) => { try { return parseCorsOrigins(s); } catch (e) { ctx.addIssue({ code: "custom", message: (e as Error).message }); return z.NEVER; } }),
  OPS_ALERT_URL: opt,
  // proxies whose X-Forwarded-For names the client, for the request budgets only (comma list of IPs or IPv4 CIDRs)
  RELAYER_TRUSTED_PROXIES: z.string().default(""),
  // Request budgets (r1-relayer-01/03). Exits have their own, larger ones; 0 is refused so a limit cannot be switched off.
  RELAYER_EXIT_PER_IP_MIN: pos("60"),
  RELAYER_EXIT_PER_VAULT_MIN: pos("20"),
  RELAYER_OPEN_PER_IP_MIN: pos("6"),
  RELAYER_OPEN_PER_OWNER_MIN: pos("4"),
  RELAYER_EXIT_PENDING_MAX: pos("8"),
  RELAYER_OPEN_PENDING_MAX: pos("3"),
  RELAYER_BODY_MAX_BYTES: pos("8192"),
  // Shared relayed-gas pool in millions of gas (r3-relayer-01): pays only for exits past a vault's daily allowance and for opens (half).
  RELAYER_GAS_PER_HOUR_M: pos("60"),
  RELAYER_GAS_PER_DAY_M: pos("600"),
  // ER-2: global ceiling, in millions of gas per UTC day, on what per-vault exit allowances pay, all vaults together.
  RELAYER_ALLOWANCE_GAS_PER_DAY_M: pos("300"),
  // R2: least value of an allowance-paid withdraw, in thousandths of a whole token (100 = 0.1), and the share (%) of
  // the ceiling that vaults holding no value before today may use together. Opens are relayed only for a vault
  // address already holding at least that minimum of one RELAYER_VALUE_TOKENS token (comma list; empty = no opens).
  RELAYER_ALLOWANCE_MIN_PERMILLE: pos("100"),
  RELAYER_ALLOWANCE_FRESH_PCT: z.string().regex(/^([1-9]\d?|100)$/, "a whole percent from 1 to 100").default("50").transform(Number),
  RELAYER_VALUE_TOKENS: z.string().default("").transform((s, ctx) => {
    const out: Address[] = [];
    for (const t of s.split(",").map((x) => x.trim()).filter(Boolean)) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(t)) { ctx.addIssue({ code: "custom", message: `not an address: ${t}` }); return z.NEVER; }
      out.push(getAddress(t));
    }
    return out;
  }),
  // r2-relayer-03: exits per IPv6 /48 (all its /64s together) and the shared bucket for clients with no known address.
  RELAYER_EXIT_PER_48_MIN: pos("240"),
  RELAYER_EXIT_UNKNOWN_MIN: pos("60"),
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

/** The request budgets from env, in the shape createRelayer takes. */
export function limitsFrom(e: Env): Limits {
  const r = (perMin: number) => ({ perMin, burst: perMin });
  return {
    exitPerIp: r(e.RELAYER_EXIT_PER_IP_MIN), exitPerVault: r(e.RELAYER_EXIT_PER_VAULT_MIN),
    exitPer48: r(e.RELAYER_EXIT_PER_48_MIN), exitUnknown: r(e.RELAYER_EXIT_UNKNOWN_MIN),
    openPerIp: r(e.RELAYER_OPEN_PER_IP_MIN), openPerOwner: r(e.RELAYER_OPEN_PER_OWNER_MIN),
    exitPendingPerOwner: e.RELAYER_EXIT_PENDING_MAX, openPendingPerOwner: e.RELAYER_OPEN_PENDING_MAX,
    bodyMaxBytes: e.RELAYER_BODY_MAX_BYTES,
    gasPerHour: e.RELAYER_GAS_PER_HOUR_M * 1_000_000, gasPerDay: e.RELAYER_GAS_PER_DAY_M * 1_000_000,
    allowanceGasPerDay: e.RELAYER_ALLOWANCE_GAS_PER_DAY_M * 1_000_000,
    allowanceMinPermille: e.RELAYER_ALLOWANCE_MIN_PERMILLE, allowanceFreshPct: e.RELAYER_ALLOWANCE_FRESH_PCT,
  };
}

export const CONTRACTS_JSON = new URL("../generated/contracts.json", import.meta.url);

export function factoryFor(chainId: number, file: URL = CONTRACTS_JSON): Address {
  const j = JSON.parse(readFileSync(file, "utf8"));
  const a = j?.[String(chainId)]?.addresses?.AgentVaultFactory;
  if (!a) throw new Error(`contracts.json has no AgentVaultFactory for chain ${chainId}`);
  return getAddress(a);
}
