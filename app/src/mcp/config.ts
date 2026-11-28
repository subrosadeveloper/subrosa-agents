// One schema for every MCP variable. Errors name the variable, never its value. Only the hosted public keyless mode
// is built: the server refuses to start unless MCP_PUBLIC=1, and refuses to start when any key, keystore, password,
// mnemonic or secret variable is present (or any value looks like a raw private key).
import fs from "node:fs";
import { z } from "zod";
import { getAddress, type Address } from "viem";
import { PINNED, pinnedDeployment, type Deployment } from "./pin";

export class ConfigError extends Error {
  constructor(public variable: string, why: string) { super(`${variable}: ${why}`); this.name = "ConfigError"; }
}

/** Variable names that mean "a key is here". Matched on the name, so the value is never looked at for these. */
export const KEY_NAME = /(PRIVATE_?KEY|KEYSTORE|MNEMONIC|SEED|PASSWORD|PASSPHRASE|SECRET|SIGNER_KEY|_PK$|^PK_)/i;
const RAW_KEY = /^(0x)?[0-9a-fA-F]{64}$/;

export interface McpConfig {
  host: string;
  port: number;
  chainId: number;
  rpcUrl: string;
  publicUrl: string;
  ratePerMinute: number;
  ratePer48Minute: number;
  maxInFlight: number;
  rpcPerCall: number;
  trustedProxies: string[];
  statementsUrl: string | null;
  relayerUrl: string | null;
  sha: string;
  deployment: Deployment | null;
}

const url = z.string().regex(/^https?:\/\/[^\s]+$/);
const schema = z.object({
  MCP_PUBLIC: z.literal("1"),
  MCP_HTTP_HOST: z.string().regex(/^[0-9a-fA-F:.]+$|^localhost$/).default("127.0.0.1"),
  MCP_HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3102),
  MCP_CHAIN_ID: z.coerce.number().int().positive().default(99901),
  MCP_RPC_URL: url.default("https://rpc.elysium.kinetiq.xyz"),
  MCP_PUBLIC_URL: url.default("https://mcp.subrosa-agents.com/mcp"),
  MCP_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10000).default(60),
  // DR2-L1: every /64 of one IPv6 /48 together, tool calls in flight across the process, upstream RPC requests per call
  MCP_RATE_LIMIT_PER_48_MINUTE: z.coerce.number().int().min(1).max(100000).default(240),
  MCP_MAX_IN_FLIGHT: z.coerce.number().int().min(1).max(1024).default(32),
  MCP_RPC_PER_CALL: z.coerce.number().int().min(4).max(256).default(32),
  MCP_TRUSTED_PROXIES: z.string().default("127.0.0.1,::1"),
  MCP_STATEMENTS_URL: url.optional(),
  MCP_RELAYER_URL: url.optional(),
  MCP_DEPLOYED_SHA: z.string().regex(/^[0-9a-f]{7,40}$/).optional(),
  MCP_DEV_DEPLOYMENT_FILE: z.string().optional(),
});

/** Refuses any key material by variable name or by a raw-key-shaped value. Names the variable only. */
export function assertKeyless(env: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v === "") continue;
    if (KEY_NAME.test(k)) throw new ConfigError(k, "key material is refused: the hosted MCP server is keyless (unset it)");
    if (RAW_KEY.test(v.trim())) throw new ConfigError(k, "looks like a raw private key: the hosted MCP server is keyless (unset it)");
  }
}

export function loadConfig(env: Record<string, string | undefined>, opts: { pins?: typeof PINNED; sha?: () => string } = {}): McpConfig {
  assertKeyless(env);
  const picked: Record<string, string | undefined> = {};
  for (const k of Object.keys(schema.shape)) if (env[k] !== undefined && env[k] !== "") picked[k] = env[k];
  const r = schema.safeParse(picked);
  if (!r.success) {
    const v = String(r.error.issues[0]?.path[0] ?? "MCP");
    throw new ConfigError(v, v === "MCP_PUBLIC" ? "must be 1 (only the hosted public keyless mode is built)" : "invalid value");
  }
  const e = r.data;
  // DR2-L1: the MCP's RPC must not be the relayer's, so public MCP load can never throttle the relayer's endpoint.
  // MCP_RPC_URL defaults to the chain's public RPC; RELAYER_RPC_URL is read by its full name only when it shares this env.
  const relayerRpc = env.RELAYER_RPC_URL;
  if (relayerRpc && relayerRpc.trim().replace(/\/+$/, "") === e.MCP_RPC_URL.replace(/\/+$/, "")) throw new ConfigError("MCP_RPC_URL", "must differ from RELAYER_RPC_URL (give the MCP its own RPC endpoint)");
  const trustedProxies = e.MCP_TRUSTED_PROXIES.split(",").map((s) => s.trim()).filter(Boolean);
  if (trustedProxies.some((p) => !/^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(p))) throw new ConfigError("MCP_TRUSTED_PROXIES", "list IP addresses or CIDR ranges");

  let deployment: Deployment | null;
  if (e.MCP_DEV_DEPLOYMENT_FILE) {
    // a local anvil only: the hosted chain always uses the pin, so a file can never redirect it
    if (e.MCP_CHAIN_ID !== 31337) throw new ConfigError("MCP_DEV_DEPLOYMENT_FILE", "allowed on chain 31337 only");
    deployment = readDeploymentFile(e.MCP_DEV_DEPLOYMENT_FILE, 31337);
  } else deployment = pinnedDeployment(e.MCP_CHAIN_ID, opts.pins);

  return {
    host: e.MCP_HTTP_HOST, port: e.MCP_HTTP_PORT, chainId: e.MCP_CHAIN_ID, rpcUrl: e.MCP_RPC_URL, publicUrl: e.MCP_PUBLIC_URL,
    ratePerMinute: e.MCP_RATE_LIMIT_PER_MINUTE, ratePer48Minute: e.MCP_RATE_LIMIT_PER_48_MINUTE,
    maxInFlight: e.MCP_MAX_IN_FLIGHT, rpcPerCall: e.MCP_RPC_PER_CALL, trustedProxies,
    statementsUrl: e.MCP_STATEMENTS_URL ?? null, relayerUrl: e.MCP_RELAYER_URL ?? null,
    sha: e.MCP_DEPLOYED_SHA ?? (opts.sha ?? gitSha)(), deployment,
  };
}

export function readDeploymentFile(file: string, chainId: number): Deployment {
  let raw: any;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new ConfigError("MCP_DEV_DEPLOYMENT_FILE", "not a readable JSON file"); }
  if (raw?.chainId !== undefined && Number(raw.chainId) !== chainId) throw new ConfigError("MCP_DEV_DEPLOYMENT_FILE", `names another chain than ${chainId}`);
  const map = raw?.addresses ?? raw;
  const out: Record<string, Address> = {};
  for (const [k, v] of Object.entries(map ?? {})) {
    if (k === "chainId") continue;
    try { out[k] = getAddress(String(v)); } catch { throw new ConfigError("MCP_DEV_DEPLOYMENT_FILE", `${k} is not an address`); }
  }
  return out;
}

function gitSha(): string {
  try {
    const r = Bun.spawnSync(["git", "-C", import.meta.dir, "rev-parse", "--short=12", "HEAD"], { stdout: "pipe", stderr: "ignore" });
    const s = r.stdout.toString().trim();
    return /^[0-9a-f]{7,40}$/.test(s) ? s : "unknown";
  } catch { return "unknown"; }
}
